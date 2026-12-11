import type { App } from '../application/app';
import { exampleScenario } from '../application/app';
import { runExperiment, type Arm, type ArmResult } from '../application/experiment';
import type { Summary } from '../domain/comparison';
import { PRIORITIES } from '../domain/measures';
import { h } from './dom';
import { fmtHours, fmtNum, fmtPct, POLICY_TEXT } from './format';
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

/** A persistent card: results survive the comparison view rebuilding around it. */
export function createExperimentCard(app: App): HTMLElement {
  const card = h('section', { class: 'card', id: 'hub-experiment' });
  let results: ArmResult[] | null = null;
  let running = false;
  let error: string | null = null;

  async function run(): Promise<void> {
    running = true; error = null; draw();
    try {
      results = await runExperiment(app.network, hubExperimentArms(), app.state.horizonHours);
    } catch (e) {
      results = null;
      error = e instanceof Error ? e.message : 'The experiment failed.';
    }
    running = false; draw();
  }

  function draw(): void {
    const horizon = app.state.horizonHours;
    const head = [h('h3', {}, 'Guided experiment: hubs and allocation policy'),
      h('p', { class: 'muted small' }, 'Plans the Southeast Finland exercise three ways on the road network with the same demand, the same 28 vehicles and the same roads: from the depot only, from two stocked hubs with the shortest-travel-time rule, and from the same hubs with the earliest-completion rule. Your current scenario is not changed.'),
      h('div', { class: 'btn-row' }, h('button', { type: 'button', class: 'btn primary', id: 'run-hub-experiment', disabled: running, onclick: () => { void run(); } }, running ? 'Planning three configurations…' : results ? 'Run again' : 'Run the experiment'))];
    const body: HTMLElement[] = [];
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
      body.push(table(['Measure', ...cols], rows), ...interpret(results).map((t) => h('p', {}, t)),
        h('p', { class: 'muted small' }, `Horizon ${fmtNum(horizon)} h (set in the results panel). Policies: ${[...new Set(results.map((r) => r.arm.policy).filter((p) => p !== undefined))].map((p) => POLICY_TEXT[p].name).join('; ')}. One scenario, one set of vehicles: not a general result. The waiting proxy is a simple indicator, not a deprivation cost or a measure of harm.`));
    }
    card.replaceChildren(...head, ...body);
  }
  app.subscribe((e) => { if (e === 'horizon' && results && !running) void run(); });
  draw();
  return card;
}
