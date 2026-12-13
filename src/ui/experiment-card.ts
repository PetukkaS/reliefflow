import type { App } from '../application/app';
import { exampleScenario } from '../application/app';
import { runExperiment, type Arm, type ArmResult } from '../application/experiment';
import type { Summary } from '../domain/comparison';
import { PRIORITIES } from '../domain/measures';
import { h } from './dom';
import { fmtHours, fmtNum, fmtPct, POLICY_TEXT, ROUTING_TEXT } from './format';
import { PROXY_UNIT, timeText } from './measures-view';
import { table } from './widgets';

/** The three configurations of the hub experiment: same demand, same 28 vehicles, same road conditions. */
export const hubExperimentArms = (): Arm[] => [
  { id: 'central', label: 'Centralized: depot only', scenario: exampleScenario('southeast') },
  { id: 'hubs-shortest', label: 'Hubs, shortest travel time', scenario: exampleScenario('southeast-hubs'), policy: 'shortest-time' },
  { id: 'hubs-earliest', label: 'Hubs, earliest completion', scenario: exampleScenario('southeast-hubs'), policy: 'earliest-completion' },
];

/** What the numbers show, derived from the results: nothing is hard-coded. Returns paragraphs. */
export function interpret(results: readonly ArmResult[]): string[] {
  const ok = results.flatMap((r) => (r.evaluation.ok ? [{ label: r.arm.label, s: r.evaluation.value.summary }] : []));
  if (ok.length < 2) return ['Not enough valid results to compare.'];
  const best = ok.reduce((a, b) => ((b.s.finalDeliveryHours ?? Infinity) < (a.s.finalDeliveryHours ?? Infinity) ? b : a));
  const worst = ok.reduce((a, b) => ((b.s.finalDeliveryHours ?? -Infinity) > (a.s.finalDeliveryHours ?? -Infinity) ? b : a));
  const hours = (x: number | null): string => (x === null ? 'never' : fmtHours(x));
  return [
    `Fastest final delivery: ${best.label} (${hours(best.s.finalDeliveryHours)}). Slowest: ${worst.label} (${hours(worst.s.finalDeliveryHours)}).`,
    'The two hub arms have the same stock, vehicles and roads; only the source allocation policy differs. If their results differ, the policy, not the network, caused it.',
    'Hubs shorten the distance to many sites, but the vehicles based there are small. A rule that only minimises drive time sends most trips to them and the fleet queues. Evaluate the network configuration and the allocation policy together.',
  ];
}

export interface ExperimentSpec { cardId: string; buttonId: string; title: string; intro: string; arms(): Arm[]; interpret(results: readonly ArmResult[]): string[]; note: string }

/** Single-stop against round strategies on the Southeast Finland exercise, with the full fleet and with a quarter of it. */
export const roundsExperimentArms = (): Arm[] => {
  const base = exampleScenario('southeast');
  const quarter = { ...base, fleet: base.fleet.map((v) => ({ ...v, count: Math.ceil(v.count / 4) })) };
  const out: Arm[] = [];
  for (const [tag, scenario, fleet] of [['full', base, '28 vehicles'], ['quarter', quarter, `${quarter.fleet.reduce((n, v) => n + v.count, 0)} vehicles`]] as const) {
    out.push({ id: `${tag}-single`, label: `${fleet}: single stop`, scenario });
    for (const strategy of ['nearest-neighbour', 'savings', 'cheapest-insertion', 'priority-insertion'] as const) {
      out.push({ id: `${tag}-${strategy}`, label: `${fleet}: ${ROUTING_TEXT[strategy].name}`, scenario: { ...scenario, settings: { ...scenario.settings, routing: { strategy, maxStops: 4, improve: true } } } });
    }
  }
  return out;
};

/** Compares each round strategy with single-stop in the same fleet group; reports where rounds are worse. */
export function interpretRounds(results: readonly ArmResult[]): string[] {
  const ok = results.flatMap((r) => (r.evaluation.ok ? [{ id: r.arm.id, label: r.arm.label, s: r.evaluation.value.summary }] : []));
  const lines: string[] = [];
  for (const tag of ['full', 'quarter']) {
    const base = ok.find((x) => x.id === `${tag}-single`);
    if (!base) continue;
    const others = ok.filter((x) => x.id.startsWith(`${tag}-`) && x.id !== base.id);
    const better = others.filter((x) => (x.s.finalDeliveryHours ?? Infinity) < (base.s.finalDeliveryHours ?? Infinity) - 1e-9);
    const worse = others.filter((x) => (x.s.finalDeliveryHours ?? Infinity) > (base.s.finalDeliveryHours ?? Infinity) + 1e-9);
    const saved = others.filter((x) => x.s.distanceKm < base.s.distanceKm - 1e-9).length;
    lines.push(`${tag === 'full' ? 'Full fleet' : 'Reduced fleet'}: ${better.length} of ${others.length} round strategies finish delivery earlier than single-stop, ${worse.length} later; ${saved} drive a shorter total distance.`);
  }
  lines.push('Rounds shorten driving but serve stops one after another instead of in parallel, so they are not always faster. With many vehicles and large demands the parallel single-stop trips tend to finish first; when vehicles are the bottleneck, saved driving can pay off. Priority and dispersed demand change the picture: compare the priority 1 rows as well.');
  return lines;
}

/** A persistent card: results survive the comparison view rebuilding around it. */
export function createExperimentCard(app: App, spec: ExperimentSpec = HUB_SPEC): HTMLElement {
  const card = h('section', { class: 'card', id: spec.cardId });
  let results: ArmResult[] | null = null;
  let running = false;
  let error: string | null = null;
  let stale = false; // the horizon changed since the results were calculated

  async function run(): Promise<void> {
    running = true; error = null; stale = false; draw();
    try {
      results = await runExperiment(app.network, spec.arms(), app.state.horizonHours);
    } catch (e) {
      results = null;
      error = e instanceof Error ? e.message : 'The experiment failed.';
    }
    running = false; draw();
  }

  function draw(): void {
    const horizon = app.state.horizonHours;
    const head = [h('h3', {}, spec.title), h('p', { class: 'muted small' }, spec.intro),
      h('div', { class: 'btn-row' }, h('button', { type: 'button', class: 'btn primary', id: spec.buttonId, disabled: running, onclick: () => { void run(); } }, running ? 'Planning the configurations…' : results ? 'Run again' : 'Run the experiment'))];
    const body: HTMLElement[] = [];
    if (stale) body.push(h('p', { class: 'muted small', role: 'status' }, 'The horizon changed after these results were calculated. Run again to update them.'));
    if (error) body.push(h('p', { class: 'error', role: 'alert' }, error));
    if (results) {
      const cols = results.map((r) => r.arm.label);
      const rows: string[][] = [];
      const add = (label: string, get: (s: Summary, r: ArmResult) => string): void => {
        rows.push([label, ...results!.map((r) => (r.evaluation.ok ? get(r.evaluation.value.summary, r) : r.evaluation.error))]);
      };
      const f = (get: (s: Summary) => string) => (s: Summary): string => get(s);
      add('Final delivery', f((s) => (s.finalDeliveryHours === null ? 'nothing delivered' : fmtHours(s.finalDeliveryHours))));
      add('Fleet completion (all vehicles back)', f((s) => (s.fleetCompletionHours === null ? 'N/A' : fmtHours(s.fleetCompletionHours))));
      add('Time to 90 % delivered', f((s) => timeText(s.measures.time90.all, horizon)));
      add('Time to 90 %, priority 1', f((s) => timeText(s.measures.time90.priority1, horizon)));
      for (const p of PRIORITIES) add(`Priority ${p} delivered within ${fmtNum(horizon)} h`, f((s) => { const b = s.measures.proxy.byPriority[p]; return b.requested === 0 ? 'no demand' : `${fmtNum(b.delivered)} of ${fmtNum(b.requested)} units (${fmtPct(b.delivered / b.requested)})`; }));
      add(`Waiting proxy (${PROXY_UNIT})`, f((s) => fmtNum(s.measures.proxy.total.unitHours)));
      add('Vehicle time utilisation', f((s) => fmtPct(s.vehicleUtilisation)));
      add('Total distance', f((s) => `${fmtNum(s.distanceKm)} km`));
      add('Total driving time', f((s) => fmtHours(s.driveHours)));
      add('Trips', f((s) => fmtNum(s.trips)));
      add('Unmet demand (units)', (_s, r) => (r.evaluation.ok ? fmtNum(r.evaluation.value.plan.metrics.unallocatedUnits) : ''));
      body.push(table(['Measure', ...cols], rows), ...spec.interpret(results).map((t) => h('p', {}, t)),
        h('p', { class: 'muted small' }, `Horizon ${fmtNum(horizon)} h (set in the results panel). ${[...new Set(results.map((r) => r.arm.policy).filter((p) => p !== undefined))].map((p) => POLICY_TEXT[p].name).join('; ')} ${spec.note} One scenario: not a general result. The waiting proxy is a simple indicator, not a deprivation cost or a measure of harm.`));
    }
    card.replaceChildren(...head, ...body);
  }
  app.subscribe((e) => { if (e === 'horizon' && results && !running) { stale = true; draw(); } });
  draw();
  return card;
}

const HUB_SPEC: ExperimentSpec = {
  cardId: 'hub-experiment', buttonId: 'run-hub-experiment', title: 'Guided experiment: hubs and allocation policy',
  intro: 'Plans the Southeast Finland exercise three ways on the road network with the same demand, the same 28 vehicles and the same roads: from the depot only, from two stocked hubs with the shortest-travel-time rule, and from the same hubs with the earliest-completion rule. Your current scenario is not changed.',
  arms: hubExperimentArms, interpret, note: 'Same stock, vehicles and roads in every arm.',
};
export const ROUNDS_SPEC: ExperimentSpec = {
  cardId: 'rounds-experiment', buttonId: 'run-rounds-experiment', title: 'Guided experiment: single-stop and multi-stop distribution',
  intro: 'Plans the Southeast Finland exercise on the road network with one stop per trip and with four routing strategies (at most 4 stops per round, local search on), once with the full fleet of 28 vehicles and once with a quarter of it. Same demand and roads. Your current scenario is not changed.',
  arms: roundsExperimentArms, interpret: interpretRounds, note: 'Heuristics, no optimality guarantee.',
};
