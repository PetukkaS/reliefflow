import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { it } from 'vitest';
import { evaluateRobust, runDesign } from '../src/application/optimization';
import { criticalLinks, findLinks, simulateMatched, type MatchedArm } from '../src/application/simulation';
import { inlinePool } from '../src/application/simulation-pool';
import { ALLOCATION_POLICIES, type Scenario, type Uncertainty } from '../src/domain/model';
import { applyConfiguration } from '../src/domain/optimize/configuration';
import { OBJECTIVE_IDS, OBJECTIVES, objectiveValue } from '../src/domain/optimize/objectives';
import { sampleFrom } from '../src/domain/optimize/evaluation';
import { DEFAULT_DESIGN_OPTIONS, type DesignOptions } from '../src/domain/optimize/stage1';
import { parseRoadGraph } from '../src/domain/road-graph';
import { pairedDifference } from '../src/domain/stochastic';

/**
 * Reproducible case-study experiments (docs/case-studies). One case per run:
 *   CASE=finland|nepal|mozambique [REALIZATIONS=60] [SEED=1] npm run experiment
 * Writes docs/case-studies/results/<case>.json with the seeds, the engine version and every number the documents quote.
 * Plans are computed in this process (no worker threads); results do not depend on the pool size.
 */
const CASE = process.env.CASE ?? 'nepal';
const HORIZON = 24;
const SEED = Number(process.env.SEED ?? '1');
const FILES = {
  finland: { graph: 'southeast-finland', scenario: 'southeast-finland', realizations: 100 },
  nepal: { graph: 'central-nepal', scenario: 'nepal-earthquake', realizations: 60 },
  mozambique: { graph: 'beira-corridor', scenario: 'mozambique-cyclone', realizations: 60 },
} as const;
type Case = keyof typeof FILES;

/** The disruption model of the Finland case: the v0.8 measurement model (SPEC 5.14). Nepal and Mozambique carry theirs in the scenario file. */
const FINLAND_MODEL: Uncertainty = {
  scenarioSeed: 1, simulationSeed: 1, realizations: 100, links: { sectionKm: 10, probability: 0.01, bridgeProbability: 0.03 },
  regionalSpeed: { probability: 0.2, factorMin: 0.6, factorMax: 0.9 }, travelTime: { sigma: 0.15 }, vehicles: { probability: 0.1 }, hubStock: { probability: 0, loss: 0 }, facilities: { siteProbability: 0, hubProbability: 0.1 },
};

const read = <T>(file: string): T => JSON.parse(readFileSync(file, 'utf8')) as T;
const round = (x: number | null | undefined, d = 3): number | null => (x === null || x === undefined || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);

it(`case study experiments: ${CASE}`, async () => {
  const c = CASE as Case;
  const spec = FILES[c];
  if (!spec) throw new Error(`Unknown CASE ${CASE}`);
  const realizations = Number(process.env.REALIZATIONS ?? spec.realizations);
  const graph = parseRoadGraph(read(`public/data/road-graph-${spec.graph}.json`));
  const pool = inlinePool(graph);
  const signal = new AbortController().signal;
  const started = Date.now();
  const base = read<Scenario>(`public/examples/${spec.scenario}.json`);
  const model: Uncertainty = { ...(base.uncertainty ?? FINLAND_MODEL), simulationSeed: SEED, realizations, ...(c === 'finland' ? { links: FINLAND_MODEL.links } : {}) };
  const finiteCover = 1.1;
  const opts: DesignOptions = { ...DEFAULT_DESIGN_OPTIONS, policies: ['shortest-time', 'earliest-completion'], shortlist: 8, maxEvaluations: 40, seed: SEED, ...(c === 'finland' ? { counts: [2] } : {}) };

  // 1. Two-stage design run with unlimited central stock (the legacy mode), then a second with finite stock (inventory experiment).
  const unlimited = await runDesign(pool, base, opts, HORIZON, signal);
  const finite = await runDesign(pool, base, { ...opts, policies: ['earliest-completion'], shortlist: 5, finite: { cover: finiteCover, strategies: ['central', 'proportional', 'priority-first', 'central-reserve'] } }, HORIZON, signal);
  const nominal = (run: typeof unlimited, kind: string) => run.evaluations.map((e) => ({
    kind, id: e.id, label: e.label, hubs: e.hubs, vehicles: e.vehicles, feasible: e.feasible, violations: e.violations, prepositioned: e.prepositioned,
    delivered: e.nominal?.delivered ?? null, requested: e.nominal?.requested ?? null, finalHours: round(e.nominal?.finalHours, 2), t90: round(e.nominal?.t90, 2), worstShare: round(e.nominal?.worstShare, 3),
    proxy: round(e.nominal?.proxy, 0), cost: round(e.cost.total, 0), provenance: e.provenance,
  }));

  // 2. Arms for the matched Monte Carlo comparison.
  const used = new Set<string>(['baseline']);
  /** Best feasible configuration by delivered units, then final delivery, that no earlier arm already uses. */
  const pickBest = (run: typeof unlimited, pred: (id: string) => boolean) => run.evaluations.filter((e) => e.id !== 'baseline' && e.nominal && e.feasible && pred(e.id) && !used.has(`${run === unlimited ? 'u' : 'f'}:${e.id}`)).sort((a, b) => (b.nominal?.delivered ?? 0) - (a.nominal?.delivered ?? 0) || (a.nominal?.finalHours ?? 1e9) - (b.nominal?.finalHours ?? 1e9))[0];
  const arms: MatchedArm[] = [{ id: 'baseline', label: 'Centralized: depot only (baseline)', scenario: applyConfiguration(base, run0(unlimited, 'baseline')) }];
  function run0(run: typeof unlimited, id: string) { const cfg = run.configs.find((k) => k.id === id); if (!cfg) throw new Error(`no configuration ${id}`); return cfg; }
  const add = (id: string, label: string, run: typeof unlimited, e: { id: string; label: string } | undefined): void => { if (e) used.add(`${run === unlimited ? 'u' : 'f'}:${e.id}`); if (e) arms.push({ id, label: `${label} [${e.label.split(' · ')[0]}]`, scenario: applyConfiguration(base, run0(run, e.id)) }); };
  const labelOf = (run: typeof unlimited, id: string): string => run.evaluations.find((e) => e.id === id)?.label ?? '';
  const hubbed = (run: typeof unlimited, id: string): boolean => (run.evaluations.find((e) => e.id === id)?.hubs.length ?? 0) > 0;
  const plain = (run: typeof unlimited, id: string): boolean => hubbed(run, id) && !/resupply/.test(labelOf(run, id));
  // Arms (each is the best feasible configuration of its kind by units delivered within the horizon, then final delivery time):
  add('hubs-shortest', 'Hubs, fleet allocated to hubs, shortest travel time', unlimited, pickBest(unlimited, (id) => plain(unlimited, id) && /fleet allocated to hubs/.test(labelOf(unlimited, id)) && /shortest-time/.test(labelOf(unlimited, id))));
  add('hubs-earliest', 'Hubs, fleet allocated to hubs, earliest completion', unlimited, pickBest(unlimited, (id) => plain(unlimited, id) && /fleet allocated to hubs/.test(labelOf(unlimited, id)) && /earliest-completion/.test(labelOf(unlimited, id))));
  add('hubs-central-fleet', 'Hubs, vehicles stay at the depot, earliest completion', unlimited, pickBest(unlimited, (id) => plain(unlimited, id) && /centralized fleet/.test(labelOf(unlimited, id)) && /earliest-completion/.test(labelOf(unlimited, id))));
  add('inventory-optimised', 'Finite stock pre-positioned at hubs (optimised strategy)', finite, pickBest(finite, (id) => hubbed(finite, id)));
  if (c === 'finland') {
    // The v0.6.1 hub experiment exactly as bundled (hubs at Kouvola and Lappeenranta, 40 % stock, same 28 vehicles).
    const hubsExample = read<Scenario>('public/examples/southeast-finland-hubs.json');
    arms.splice(1, 0,
      { id: 'example-hubs-shortest', label: 'Bundled hub example, shortest travel time', scenario: { ...hubsExample, settings: { ...hubsExample.settings, allocationPolicy: 'shortest-time' } } },
      { id: 'example-hubs-earliest', label: 'Bundled hub example, earliest completion', scenario: { ...hubsExample, settings: { ...hubsExample.settings, allocationPolicy: 'earliest-completion' } } });
  }
  const links = await findLinks(pool, arms.map((a) => a.scenario), model.links?.sectionKm ?? 10, signal);
  const matched = await simulateMatched(pool, arms, model, links, HORIZON, signal);
  const samples = matched.arms.map(({ arm, run }) => ({ arm, sample: sampleFrom(run.results, arm.scenario, HORIZON), failed: run.results.filter((r) => !r.ok).length }));
  type Row = { id: string; label: string; realizations: number; failedPlans: number } & Record<(typeof OBJECTIVE_IDS)[number], number | null>;
  const robustTable: Row[] = samples.map(({ arm, sample, failed }) => ({
    id: arm.id, label: arm.label, realizations: sample.length, failedPlans: failed,
    ...(Object.fromEntries(OBJECTIVE_IDS.map((o) => [o, round(objectiveValue(o, sample, { horizonHours: HORIZON }), 3)])) as Record<(typeof OBJECTIVE_IDS)[number], number | null>),
  }));
  // The robust choice: lowest conditional value-at-risk of unmet units among the arms, ties broken by expected share.
  for (const r of robustTable) if (r.id.startsWith('example-')) r.cost = null; // bundled examples carry no cost model
  const robustPick = [...robustTable].sort((a, b) => (a['cvar-unmet'] ?? 0) - (b['cvar-unmet'] ?? 0) || (b['expected-share'] ?? 0) - (a['expected-share'] ?? 0))[0];
  const baseSample = samples[0]?.sample ?? [];
  const paired = samples.slice(1).map(({ arm, sample }) => {
    const d = pairedDifference(baseSample, sample, (m) => m.finalHours);
    const u = pairedDifference(baseSample, sample, (m) => m.requested - m.delivered);
    return { arm: arm.id, finalHoursDifference: { mean: round(d.meanDifference, 2), ci95: d.ci95 ? [round(d.ci95[0], 2), round(d.ci95[1], 2)] : null, better: d.bBetter, tie: d.tie, worse: d.bWorse, n: d.n }, unmetUnitsDifference: { mean: round(u.meanDifference, 1), ci95: u.ci95 ? [round(u.ci95[0], 1), round(u.ci95[1], 1)] : null, better: u.bBetter, tie: u.tie, worse: u.bWorse, n: u.n } };
  });

  // 3. Critical links of the baseline plan.
  const critical = await criticalLinks(pool, arms[0]?.scenario as Scenario, links, HORIZON, 5, signal);
  const criticalRows = critical.rows.slice(0, 5).map((r) => ({ name: r.link.id, screening: r.screening, finalHours: round(r.result && r.result.ok ? r.result.metrics.finalHours : null, 2), delivered: r.result && r.result.ok ? r.result.metrics.delivered : null }));

  // 4. Robust-evaluated design run (the same shortlist as the app's "Evaluate robustness"), for the record.
  const robustApp = await evaluateRobust(pool, base, unlimited.configs.slice(0, 6), unlimited.evaluations.slice(0, 6), { ...model, realizations: Math.min(realizations, 30) }, HORIZON, signal);

  const sha = (() => { try { return execSync('git rev-parse HEAD', { encoding: 'utf8' }).trim(); } catch { return 'unknown'; } })();
  const out = {
    case: c, scenario: spec.scenario, engine: { package: (read<{ version: string }>('package.json')).version, commit: sha, node: process.version },
    seeds: { scenarioSeed: model.scenarioSeed, simulationSeed: model.simulationSeed, designSeed: SEED }, realizations, horizonHours: HORIZON, model,
    allocationPoliciesAvailable: ALLOCATION_POLICIES.length, finiteStockCover: finiteCover,
    scenarioSize: { sites: base.sites.length, vehicles: base.fleet.reduce((n, v) => n + v.count, 0), items: base.catalogue.length, candidates: base.design?.candidates.length ?? 0, units: base.sites.reduce((n, s) => n + s.demand.reduce((m, d) => m + d.quantity, 0), 0) },
    stage1: { proposals: unlimited.stage1.proposals.length, notes: unlimited.stage1.notes, facility: unlimited.stage1.facility.map((f) => ({ objective: f.objective, count: f.count, hubs: f.solution.selected, method: f.solution.method, exact: f.solution.exact })) },
    nominal: [...nominal(unlimited, 'unlimited-depot'), ...nominal(finite, 'finite-stock')],
    arms: arms.map((a) => ({ id: a.id, label: a.label, hubs: (a.scenario.hubs ?? []).map((h) => h.id) })),
    robust: robustTable, robustPick: robustPick?.id, paired, criticalLinks: { screened: critical.screened, evaluated: critical.evaluated, rows: criticalRows, linksCandidates: links.length },
    appRobustCheck: robustApp.filter((e) => e.sample).map((e) => ({ id: e.id, expectedShare: round(objectiveValue('expected-share', e.sample ?? [], { horizonHours: HORIZON }), 3), failed: e.failedRealizations })),
    objectiveLabels: Object.fromEntries(OBJECTIVE_IDS.map((o) => [o, OBJECTIVES[o].label])),
    runtimeSeconds: Math.round((Date.now() - started) / 1000), memoryRssMb: Math.round(process.memoryUsage().rss / 1048576),
  };
  mkdirSync('docs/case-studies/results', { recursive: true });
  writeFileSync(`docs/case-studies/results/${c}.json`, `${JSON.stringify(out, null, 2)}\n`);
});
