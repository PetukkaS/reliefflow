import type { App } from '../application/app';
import { runDesign, evaluateRobust, workloadOf, type DesignRun } from '../application/optimization';
import { regionFor } from '../application/regions';
import { browserPool, defaultWorkers } from '../application/simulation-pool';
import type { Pool } from '../application/simulation';
import { DEFAULT_ROUTING, DEFAULT_UNCERTAINTY, type AllocationPolicy, type CandidateFacility, type NetworkDesign, type RoutingSettings, type Scenario } from '../domain/model';
import { applyConfiguration, type Configuration } from '../domain/optimize/configuration';
import { explain, PARETO_VIEWS, paretoOf, rankBy, type ConfigEvaluation, type ParetoViewId } from '../domain/optimize/evaluation';
import { FACILITY_OBJECTIVES, type FacilityObjective } from '../domain/optimize/facility';
import { INVENTORY_STRATEGIES, type InventoryStrategy } from '../domain/optimize/inventory';
import { objectiveValue, OBJECTIVE_IDS, OBJECTIVES, censoredT90, type ObjectiveId } from '../domain/optimize/objectives';
import type { DesignOptions } from '../domain/optimize/stage1';
import { inBbox } from '../domain/road-graph';
import { validateScenario } from '../domain/validation';
import { exportJson } from '../infrastructure/persistence';
import { scatter } from './charts';
import { dialog, h, keepFocus } from './dom';
import { fmtNum, POLICY_TEXT } from './format';
import type { MapView } from './map';
import { kpi, select, table } from './widgets';

const OBJ_TEXT: Record<FacilityObjective, string> = {
  'weighted-time': 'Demand-weighted travel time (p-median)', 'priority-weighted': 'Priority-weighted travel time', 'max-time': 'Longest travel time (p-center)',
  coverage: 'Demand covered within the coverage time (maximal covering)', distance: 'Demand-weighted distance', cost: 'Lowest establishment cost that meets the service requirement',
};
const STRATEGY_TEXT: Record<InventoryStrategy, string> = { central: 'All stock at the central depot', proportional: 'In proportion to the demand each hub serves', 'priority-first': 'Proportional, high-priority items first', 'central-reserve': 'Proportional with 30 % kept at the depot' };
const MULTI: RoutingSettings = { strategy: 'savings', maxStops: 4, improve: true };

interface Prefs {
  objectives: FacilityObjective[]; finite: boolean; cover: number; strategies: InventoryStrategy[]; hubShare: number; resupply: boolean;
  policies: AllocationPolicy[]; multistop: boolean; shortlist: number; seed: number; realizations: number;
}
const DEFAULTS: Prefs = { objectives: ['weighted-time', 'max-time', 'coverage'], finite: false, cover: 1.2, strategies: ['proportional', 'priority-first'], hubShare: 0.4, resupply: true, policies: ['shortest-time', 'earliest-completion'], multistop: false, shortlist: 4, seed: 1, realizations: 20 };

export function createOptimizeView(root: HTMLElement, app: App, map: MapView): { setActive(on: boolean): void } {
  let active = false;
  let pool: Pool | null = null;
  let controller: AbortController | null = null;
  let progress: { phase: string; done: number; total: number } | null = null;
  let error: string | null = null;
  let note: string | null = null;
  let run: { scenario: Scenario; value: DesignRun; horizon: number } | null = null;
  let evals: ConfigEvaluation[] = [];
  let selected: string | null = null;
  let objective: ObjectiveId = 'expected-share';
  let view: ParetoViewId = 'cost-service';
  let prefs: Prefs = { ...DEFAULTS };
  let robustModel: { realizations: number } | null = null;

  const poolOf = (): Pool => (pool ??= browserPool(defaultWorkers(), () => app.state.scenario.roadNetwork));
  const render = (): void => { if (active) keepFocus(root, build); };
  const design = (): NetworkDesign => app.state.scenario.design ?? { candidates: [] };
  const setDesign = (d: NetworkDesign): void => { app.setDesign(d); render(); };
  const nameOf = (id: string): string => design().candidates.find((c) => c.id === id)?.name ?? app.state.scenario.hubs?.find((x) => x.id === id)?.name ?? id;

  /** A scenario with a finite central stock can only be optimised in finite mode: legacy hub stock would create stock from nothing. */
  const finiteOn = (): boolean => prefs.finite || app.state.scenario.depotStock !== undefined;
  const options = (): DesignOptions => ({
    objectives: prefs.objectives, ...(finiteOn() ? { finite: { cover: prefs.cover, strategies: prefs.strategies } } : { legacyHubStockShare: prefs.hubShare, resupply: prefs.resupply ? [false, true] : [false] }),
    policies: prefs.policies, routings: prefs.multistop ? [DEFAULT_ROUTING, MULTI] : [DEFAULT_ROUTING], shortlist: prefs.shortlist, seed: prefs.seed, maxEvaluations: 24,
  });
  const blocker = (): string | null => {
    const s = app.state.scenario;
    if (!s.depot || s.sites.length === 0) return 'Add a depot and at least one delivery site.';
    const d = design();
    if (!d.candidates.some((c) => c.suitable)) return 'Add at least one suitable candidate facility.';
    if (prefs.objectives.length === 0) return 'Choose at least one facility objective.';
    if (prefs.policies.length === 0) return 'Choose at least one allocation policy.';
    const places = [s.depot.location, ...d.candidates.map((c) => c.location), ...s.sites.map((x) => x.location)];
    if (!places.every((p) => inBbox(regionFor(s).bbox, p))) return `A place lies outside the road data of ${regionFor(s).name}. Road travel times are needed; no straight-line substitute is used.`;
    return null;
  };

  async function go(what: string, work: (signal: AbortSignal) => Promise<void>): Promise<void> {
    if (controller) return;
    controller = new AbortController();
    error = null; note = null;
    progress = { phase: what, done: 0, total: 1 };
    render();
    try { await work(controller.signal); } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') note = 'Cancelled. Results of earlier runs, if any, are unchanged.';
      else error = e instanceof Error ? e.message : 'The optimization failed.';
    } finally { controller = null; progress = null; render(); showOnMap(); }
  }
  const tick = (p: { phase?: string; done: number; total: number }): void => {
    progress = { phase: p.phase ?? progress?.phase ?? '', done: p.done, total: p.total };
    const el = root.querySelector('progress');
    if (el) { el.max = p.total; el.value = p.done; const t = root.querySelector('.progress-text'); if (t) t.textContent = `${progress.phase}: ${p.done} of ${p.total}`; }
  };

  const optimizeNow = (): Promise<void> => go('Starting', async (signal) => {
    const bad = blocker();
    if (bad) throw new Error(bad);
    const scenario = structuredClone(app.state.scenario);
    const horizon = app.state.horizonHours;
    const value = await runDesign(poolOf(), scenario, options(), horizon, signal, tick);
    run = { scenario, value, horizon };
    evals = value.evaluations;
    selected = rankBy(evals, objective, horizon)[0]?.evaluation.id ?? null;
    robustModel = null;
  });
  const robustNow = (): Promise<void> => go('Matched realizations', async (signal) => {
    if (!run) return;
    const model = { ...(run.scenario.uncertainty ?? DEFAULT_UNCERTAINTY), realizations: prefs.realizations };
    evals = await evaluateRobust(poolOf(), run.scenario, run.value.configs, evals, model, run.horizon, signal, (p) => tick({ ...p, phase: 'Matched realizations' }));
    robustModel = { realizations: prefs.realizations };
  });

  function openInPlanner(c: Configuration): void {
    if (!run) return;
    const applied = applyConfiguration({ ...run.scenario }, c);
    const slug = c.id.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+/, '').slice(0, 30);
    const next: Scenario = { ...applied, id: `${run.scenario.id}-${slug}`.slice(0, 64), name: `${run.scenario.name} · ${c.label}`.slice(0, 120) };
    const checked = validateScenario(JSON.parse(JSON.stringify(next)));
    if (!checked.ok) { error = `The configuration is not a valid scenario: ${checked.errors.slice(0, 2).join('; ')}`; render(); return; }
    void dialog('Open this configuration in the planning workspace?', [h('p', {}, 'The current scenario is replaced by this configuration (hubs, vehicle homes, stock and policy applied). You can then plan, edit, compare, save and export it as usual. Save the current scenario first if you want to keep it.')],
      [{ label: 'Cancel', value: 'cancel' }, { label: 'Open', value: 'ok', primary: true }]).then((v) => { if (v === 'ok') { app.replaceScenario(checked.scenario); app.say('info', 'Configuration opened. Press Plan to see its routes.'); } });
  }
  function download(c: Configuration): void {
    if (!run) return;
    const applied = applyConfiguration({ ...run.scenario }, c);
    const slug = c.id.replace(/[^A-Za-z0-9_-]+/g, '-').slice(0, 30);
    const url = URL.createObjectURL(new Blob([exportJson({ ...applied, id: `${run.scenario.id}-${slug}`.slice(0, 64), name: `${run.scenario.name} · ${c.label}`.slice(0, 120) })], { type: 'application/json' }));
    const a = h('a', { href: url, download: `${run.scenario.id}-${slug}.json` });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function showOnMap(): void {
    if (!active) { map.setDesignMarks(null); return; }
    const cs = design().candidates;
    const sel = run?.value.configs.find((c) => c.id === selected);
    const base = new Set(run?.value.configs[0]?.hubs ?? app.state.scenario.hubs?.map((x) => x.id) ?? []);
    map.setDesignMarks(cs.map((c, i) => ({ location: c.location, label: String(i + 1), title: `${c.name}${c.existing ? ' (existing)' : ''}${sel?.hubs.includes(c.id) ? ': open in the selected configuration' : ''}`, kind: sel?.hubs.includes(c.id) ? 'selected' as const : base.has(c.id) ? 'baseline' as const : 'candidate' as const })));
  }

  // ---- building blocks ----
  const num = (label: string, value: number | undefined, on: (v: number | undefined) => void, min = 0, step = 1): HTMLElement => {
    const input = h('input', { type: 'number', min, step, value: value ?? '', 'aria-label': label });
    input.addEventListener('change', () => on(input.value === '' ? undefined : Math.max(min, Number(input.value))));
    return h('label', { class: 'field' }, h('span', {}, label), input);
  };
  const check = (label: string, on: boolean, change: (v: boolean) => void, help = ''): HTMLElement => {
    const input = h('input', { type: 'checkbox', checked: on });
    input.addEventListener('change', () => change(input.checked));
    return h('label', { class: 'check small', title: help }, input, label);
  };
  const list = <T extends string>(all: readonly T[], on: readonly T[], text: (v: T) => string, change: (next: T[]) => void): HTMLElement =>
    h('div', {}, ...all.map((v) => check(text(v), on.includes(v), (b) => change(b ? [...on, v] : on.filter((x) => x !== v)))));

  function candidatesCard(): HTMLElement {
    const d = design();
    const patch = (i: number, p: Partial<CandidateFacility>): void => setDesign({ ...d, candidates: d.candidates.map((c, k) => (k === i ? { ...c, ...p } : c)) });
    const rows = d.candidates.map((c, i) => [
      `${i + 1}`, h('span', { title: c.name }, c.name.split(' | ')[0] ?? c.name),
      check('Existing', c.existing, (v) => patch(i, { existing: v }), 'An existing facility is always kept open.'),
      check('Suitable', c.suitable, (v) => patch(i, { suitable: v }), 'Unsuitable candidates are never chosen.'),
      num(`Cost of ${c.name}`, c.cost, (v) => patch(i, { cost: v ?? 0 })),
      num(`Storage of ${c.name} (kg)`, c.storage?.massKg, (v) => { const { storage: _s, ...rest } = c; void _s; setDesign({ ...d, candidates: d.candidates.map((x, k) => (k === i ? (v === undefined ? rest : { ...rest, storage: { ...(c.storage ?? {}), massKg: v } }) : x)) }); }),
      h('button', { type: 'button', class: 'btn small', onclick: () => setDesign({ ...d, candidates: d.candidates.filter((_, k) => k !== i) }) }, 'Remove'),
    ]);
    const addHere = (): void => {
      const c = map.center();
      const n = d.candidates.length + 1;
      setDesign({ ...d, candidates: [...d.candidates, { id: `cand-${n}-${Math.round(Math.abs(c.lat * 1000))}`.slice(0, 40), name: `Candidate ${n}`, location: { lat: Math.round(c.lat * 1e5) / 1e5, lon: Math.round(c.lon * 1e5) / 1e5 }, existing: false, suitable: true, cost: 50 }] });
    };
    const fromHubs = (): void => setDesign({ ...d, candidates: [...d.candidates, ...(app.state.scenario.hubs ?? []).filter((x) => !d.candidates.some((c) => c.id === x.id)).map((x) => ({ id: x.id, name: x.name, location: x.location, existing: false, suitable: true, cost: 0 }))] });
    return h('div', { class: 'opt-card' }, h('h4', {}, 'Candidate facilities'),
      h('p', { class: 'opt-note' }, 'Locations are real map positions. Costs and storage limits are illustrative assumptions of the exercise, not data.'),
      d.candidates.length ? table(['#', 'Name', 'Existing', 'Suitable', 'Cost', 'Storage kg', ''], rows) : h('p', { class: 'muted' }, 'No candidates yet.'),
      h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn small', onclick: addHere }, 'Add candidate at the map centre'), (app.state.scenario.hubs ?? []).length ? h('button', { type: 'button', class: 'btn small', onclick: fromHubs }, 'Add the scenario hubs') : null));
  }
  function limitsCard(): HTMLElement {
    const d = design();
    const set = (p: Partial<NetworkDesign>): void => setDesign({ ...d, ...p });
    const svc = d.service;
    return h('div', { class: 'opt-card' }, h('h4', {}, 'Constraints and requirements'),
      num('Fewest hubs', d.minHubs, (v) => set(v === undefined ? omit(d, 'minHubs') : { minHubs: Math.round(v) })),
      num('Most hubs', d.maxHubs, (v) => set(v === undefined ? omit(d, 'maxHubs') : { maxHubs: Math.round(v) })),
      num('Facility budget (cost units)', d.budgets?.facility, (v) => set({ budgets: { ...d.budgets, ...(v === undefined ? {} : { facility: v }) } })),
      num('Coverage time (h, for covering objectives)', svc?.coverageHours, (v) => set(v === undefined ? omit(d, 'service') : { service: { ...svc, coverageHours: Math.max(0.1, v) } }), 0.1, 0.5),
      num('Longest allowed drive to a site (h)', svc?.maxHours, (v) => set(svc ? { service: v === undefined ? { coverageHours: svc.coverageHours } : { ...svc, maxHours: v } } : {}), 0.1, 0.5),
      h('h4', {}, 'Vehicle operating costs (illustrative)'),
      h('p', { class: 'opt-note' }, 'Fixed cost per vehicle used, cost per km and per operating hour. They affect cost comparisons only.'),
      table(['Vehicle type', 'Fixed', 'per km', 'per hour'], app.state.scenario.fleet.map((v) => {
        const cur = d.vehicleCosts?.find((x) => x.typeId === v.id) ?? { typeId: v.id, fixed: 0, perKm: 0, perHour: 0 };
        const put = (p: Partial<typeof cur>): void => set({ vehicleCosts: [...(d.vehicleCosts ?? []).filter((x) => x.typeId !== v.id), { ...cur, ...p }] });
        return [v.name, num(`Fixed cost, ${v.name}`, cur.fixed, (x) => put({ fixed: x ?? 0 })), num(`Cost per km, ${v.name}`, cur.perKm, (x) => put({ perKm: x ?? 0 }), 0, 0.1), num(`Cost per hour, ${v.name}`, cur.perHour, (x) => put({ perHour: x ?? 0 }))];
      })));
  }
  function methodCard(): HTMLElement {
    const w = workloadOf(options());
    const bad = blocker();
    const set = (p: Partial<Prefs>): void => { prefs = { ...prefs, ...p }; render(); };
    return h('div', { class: 'opt-card' }, h('h4', {}, 'Method'),
      h('p', { class: 'opt-note' }, 'Stage 1 proposes configurations with fast approximations (road travel times, facility location, fleet and stock rules). Stage 2 plans the shortlist with the full planner and ranks it by the service it delivers.'),
      h('strong', {}, 'Facility objectives (stage 1)'), list(FACILITY_OBJECTIVES.filter((o) => o !== 'priority-weighted' && o !== 'distance' && o !== 'cost'), prefs.objectives, (o) => OBJ_TEXT[o], (objectives) => set({ objectives })),
      check('Also try priority-weighted time', prefs.objectives.includes('priority-weighted'), (b) => set({ objectives: b ? [...prefs.objectives, 'priority-weighted'] : prefs.objectives.filter((x) => x !== 'priority-weighted') })),
      check('Also try the cheapest set that meets the service requirement', prefs.objectives.includes('cost'), (b) => set({ objectives: b ? [...prefs.objectives, 'cost'] : prefs.objectives.filter((x) => x !== 'cost') })),
      h('strong', {}, 'Stock'),
      check('Finite central stock (an inventory experiment)', finiteOn(), (finite) => set({ finite }), 'The depot then holds a fixed total of every item that is split between the depot and the hubs. Without it the depot never runs out and hub stock is only a scenario choice.'),
      finiteOn() ? h('div', {}, num('Fixed total as a multiple of the demand', prefs.cover, (v) => set({ cover: v ?? 1.2 }), 0.1, 0.1), list(INVENTORY_STRATEGIES, prefs.strategies, (x) => STRATEGY_TEXT[x], (strategies) => set({ strategies })))
        : h('div', {}, h('p', { class: 'opt-note' }, 'The central depot is unlimited, so initial hub stock is a scenario choice, not an optimization result.'), num('Initial hub stock as a share of the demand it serves', prefs.hubShare, (v) => set({ hubShare: Math.min(1, v ?? 0.4) }), 0, 0.1), check('Also try resupplying hubs from the depot', prefs.resupply, (resupply) => set({ resupply }))),
      h('strong', {}, 'Compared in stage 2'), list(['shortest-time', 'earliest-completion', 'capacity-aware', 'priority-weighted'] as const, prefs.policies, (p) => POLICY_TEXT[p].name, (policies) => set({ policies })),
      check('Compare single-stop with multi-stop rounds (savings, up to 4 stops)', prefs.multistop, (multistop) => set({ multistop })),
      num('Configurations to shortlist', prefs.shortlist, (v) => set({ shortlist: Math.max(1, Math.min(12, Math.round(v ?? 4))) }), 1),
      num('Random seed of the restarts', prefs.seed, (v) => set({ seed: Math.round(v ?? 1) }), 0),
      h('p', { class: 'opt-note' }, `Workload: ${w.note}.`),
      bad ? h('p', { class: 'opt-warn', role: 'alert' }, bad) : null,
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn primary', id: 'opt-run', disabled: controller !== null || bad !== null, onclick: () => void optimizeNow() }, 'Optimize'),
        controller ? h('button', { type: 'button', class: 'btn', onclick: () => controller?.abort() }, 'Cancel') : null));
  }

  const fmt = (id: ObjectiveId, v: number): string => (!Number.isFinite(v) ? (v > 0 ? 'unbounded' : 'n/a') : `${fmtNum(v, id === 'cost' || id === 'proxy' || id === 'tail-unmet' || id === 'cvar-unmet' ? 0 : 1)}${OBJECTIVES[id].unit === '%' ? ' %' : OBJECTIVES[id].unit === 'h' ? ' h' : ''}`);
  const valueOf = (e: ConfigEvaluation, id: ObjectiveId): string => {
    const s = e.sample ?? (e.nominal ? [e.nominal] : []);
    return s.length === 0 ? 'n/a' : fmt(id, objectiveValue(id, s, { horizonHours: run?.horizon ?? 24 }));
  };

  function results(): HTMLElement | null {
    if (!run) return null;
    const horizon = run.horizon;
    const ranked = rankBy(evals, objective, horizon);
    const robust = evals.some((e) => e.sample);
    const pick = (id: string): void => { selected = id; render(); showOnMap(); };
    const base = evals.find((e) => e.id === 'baseline') ?? run.value.baseline;
    const sel = evals.find((e) => e.id === selected);
    const cfg = run.value.configs.find((c) => c.id === selected);
    const pareto = paretoOf(evals, view, horizon);
    const pv = PARETO_VIEWS.find((v) => v.id === view) ?? PARETO_VIEWS[0];
    const head = ['Rank', 'Configuration', 'Hubs', OBJECTIVES[objective].label, 'Delivered', 'Time to 90 %', 'Cost', 'Status'];
    const rows = ranked.map((r) => {
      const e = r.evaluation;
      return [String(r.rank), e.label + (e.id === 'baseline' ? ' (baseline)' : ''), String(e.hubs.length), fmt(objective, r.value), valueOf(e, 'expected-share'), valueOf(e, 't90'), fmtNum(e.cost.total, 0),
        h('span', { class: 'tag' }, e.error ? 'could not plan' : e.feasible ? (pareto.nonDominated.includes(e.id) ? 'non-dominated' : 'feasible') : 'violates a requirement')];
    });
    const s1 = run.value.stage1;
    return h('div', { class: 'opt-results' },
      h('h3', {}, 'Results'),
      h('div', { class: 'kpis' }, kpi('Configurations planned', String(evals.length), `${run.value.shortlisted} shortlisted from ${s1.proposals.length} proposed`),
        kpi('Basis', robust ? `${robustModel?.realizations ?? '?'} matched realizations` : 'Nominal plan', robust ? 'same realizations for every configuration' : 'one undisturbed plan per configuration')),
      h('p', { class: 'opt-note' }, robust ? 'Ranking is over a finite sample of realizations. It shows which configuration did best on that sample; it does not prove robust optimality.' : 'Nominal ranking: one undisturbed plan each. Evaluate robustness below to rank under disruption.'),
      select('Rank by', OBJECTIVE_IDS.map((o) => [o, OBJECTIVES[o].label] as const), objective, (v) => { objective = OBJECTIVE_IDS.find((o) => o === v) ?? objective; render(); }),
      h('p', { class: 'opt-note' }, OBJECTIVES[objective].hint),
      table(head, rows, (i) => pick(ranked[i]?.evaluation.id ?? ''), ranked.findIndex((r) => r.evaluation.id === selected)),
      h('h3', {}, 'Trade-offs'),
      select('Chart', PARETO_VIEWS.map((v) => [v.id, v.title] as const), view, (v) => { view = PARETO_VIEWS.find((x) => x.id === v)?.id ?? view; render(); }),
      scatter(pareto.points.map((p) => ({ ...p, label: evals.find((e) => e.id === p.id)?.label ?? p.id, front: pareto.nonDominated.includes(p.id) })), pv.x, pv.y, selected, pick),
      h('p', { class: 'opt-note' }, `Non-dominated among the ${pareto.points.length} feasible configurations that were evaluated. This is an empirical comparison of a sampled set, not a complete Pareto frontier.`),
      sel && cfg ? detail(sel, cfg, base) : null,
      h('h3', {}, 'Robustness'),
      h('p', { class: 'opt-note' }, 'Plans every configuration under the same random disruptions (road and bridge failures, correlated zones, speed reductions, vehicle and hub outages, inventory loss, demand and handling variation) defined in the Resilience tab. Failed plans count as total failures.'),
      num('Realizations (the Resilience tab holds the disruption model)', prefs.realizations, (v) => { prefs = { ...prefs, realizations: Math.max(2, Math.min(200, Math.round(v ?? 20))) }; render(); }, 2),
      h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn', id: 'opt-robust', disabled: controller !== null, onclick: () => void robustNow() }, 'Evaluate robustness'), controller ? h('button', { type: 'button', class: 'btn', onclick: () => controller?.abort() }, 'Cancel') : null),
      robust ? h('p', { class: 'opt-note' }, `Realizations that never reached 90 %: ${evals.filter((e) => e.sample).map((e) => `${e.label}: ${censoredT90(e.sample ?? [])}`).slice(0, 4).join('; ')}${evals.filter((e) => e.sample).length > 4 ? '; …' : ''}. Failed plans: ${evals.reduce((n, e) => n + (e.failedRealizations ?? 0), 0)}.`) : null,
      s1.notes.length ? h('details', {}, h('summary', {}, `Stage 1 notes (${s1.notes.length})`), h('ul', {}, ...s1.notes.slice(0, 20).map((n) => h('li', {}, n)))) : null,
      h('details', {}, h('summary', {}, 'How each facility selection was found'), table(['Objective', 'Hubs', 'Method', 'Result'], s1.facility.map((f) => [OBJ_TEXT[f.objective], String(f.count), f.solution.method, f.solution.exact ? 'exact' : 'heuristic']))));
  }

  function detail(e: ConfigEvaluation, c: Configuration, base: ConfigEvaluation): HTMLElement {
    const scenario = run?.scenario as Scenario;
    const homes = new Map<string, { n: number; types: string[] }>();
    for (const a of c.fleet) { const k = a.home ?? scenario.depot?.id ?? 'depot'; const cur = homes.get(k) ?? { n: 0, types: [] }; cur.n += a.count; cur.types.push(`${a.count} × ${scenario.fleet.find((v) => v.id === a.typeId)?.name ?? a.typeId}`); homes.set(k, cur); }
    const stockMass = (home: string): number => scenario.catalogue.reduce((n, it) => n + ((c.stock ?? c.hubStock)?.[home]?.[it.id] ?? 0) * it.massKg, 0);
    const totalMass = [...Object.keys(c.stock ?? c.hubStock ?? {})].reduce((n, k) => n + stockMass(k), 0);
    return h('div', { class: 'opt-card' }, h('h4', {}, e.label),
      h('p', { class: 'opt-note' }, c.provenance),
      h('ul', {}, ...(e.id === 'baseline' ? [] : explain(base, e, run?.horizon ?? 24)).map((t) => h('li', {}, t))),
      e.violations.length ? h('p', { class: 'opt-warn', role: 'alert' }, e.violations.join(' ')) : null,
      e.error ? h('p', { class: 'opt-warn', role: 'alert' }, e.error) : null,
      h('strong', {}, 'Vehicles by home'),
      table(['Home', 'Vehicles', 'Types'], [...homes.entries()].map(([k, v]) => [k === (scenario.depot?.id ?? '') ? `${scenario.depot?.name ?? 'Depot'} (depot)` : nameOf(k), String(v.n), v.types.join(', ')])),
      c.stock || c.hubStock ? h('div', {}, h('strong', {}, c.stock ? 'Stock by home (fixed total)' : 'Initial hub stock (the depot is unlimited)'),
        table(['Home', 'Mass kg', 'Share'], Object.keys(c.stock ?? c.hubStock ?? {}).map((k) => [k === scenario.depot?.id ? 'Depot' : nameOf(k), fmtNum(stockMass(k)), totalMass > 0 ? `${fmtNum((100 * stockMass(k)) / totalMass, 0)} %` : '-']))) : null,
      c.transfers?.length ? h('p', { class: 'opt-note' }, `Resupply: ${c.transfers.length} transfer(s) of ${fmtNum(c.transfers.reduce((n, t) => n + t.quantity, 0))} units from the depot.`) : null,
      h('p', { class: 'opt-note' }, `Illustrative cost: facilities ${fmtNum(e.cost.facility)}, stock positioning ${fmtNum(e.cost.inventory)}, transport ${fmtNum(e.cost.transport?.total ?? 0)}.`),
      h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn primary small', onclick: () => openInPlanner(c) }, 'Open in the planning workspace'), h('button', { type: 'button', class: 'btn small', onclick: () => download(c) }, 'Download scenario file')),
      e.unallocated.length ? h('p', { class: 'opt-note' }, `Undelivered: ${e.unallocated.map((u) => `${u.reason} (${u.units})`).join('; ')}`) : null);
  }

  function build(): void {
    root.replaceChildren(
      h('div', { class: 'opt' },
        h('h2', {}, 'Network optimization'),
        h('p', { class: 'opt-note' }, 'Experimental. Chooses hubs, vehicle homes and stock for the scenario and ranks them with the full planner. Methods are heuristics unless a result says exact; costs and storage limits are illustrative; the waiting proxy is a delay indicator, not a measure of harm. Not validated for operational use.'),
        progress ? h('div', { class: 'progress-row', role: 'status' }, h('progress', { max: progress.total, value: progress.done }), h('span', { class: 'progress-text' }, `${progress.phase}: ${progress.done} of ${progress.total}`)) : null,
        error ? h('p', { class: 'opt-warn', role: 'alert' }, error) : null, note ? h('p', { class: 'opt-note', role: 'status' }, note) : null,
        h('div', { class: 'opt-grid' }, candidatesCard(), limitsCard(), methodCard()),
        results()));
    showOnMap();
  }
  const omit = <T extends object, K extends keyof T>(o: T, k: K): Omit<T, K> => { const c = { ...o }; delete c[k]; return c; };

  app.subscribe((e) => { if (active && (e === 'structure' || e === 'values')) { run = run && run.scenario.id === app.state.scenario.id ? run : null; if (!run) { evals = []; selected = null; } showOnMap(); } });
  return { setActive(on) { active = on; if (on) { build(); } else { map.setDesignMarks(null); } } };
}
