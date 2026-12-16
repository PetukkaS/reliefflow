import type { Link, Screening } from '../domain/links';
import { SIMULATION_LIMITS, type Scenario, type Uncertainty } from '../domain/model';
import { drawRealization, summariseRuns, type CaseResult, type Realization, type Resilience } from '../domain/stochastic';
import type { Item, Task } from './simulation-task';

/** Runs tasks, possibly in several workers. A task's items arrive as they are ready; cancelling rejects with AbortError. */
export interface Pool { readonly size: number; run(task: Task, signal: AbortSignal, onItem: (item: Item) => void): Promise<void> }

const cancelled = (): DOMException => new DOMException('Simulation cancelled', 'AbortError');
export const CHUNK = 2;

/** Runs `tasks` over the pool: each worker takes the next task when it is free, so the work balances itself. */
export async function runAll(pool: Pool, tasks: readonly Task[], signal: AbortSignal, onItem: (item: Item) => void): Promise<void> {
  let next = 0;
  const lane = async (): Promise<void> => {
    for (let i = next++; i < tasks.length; i = next++) {
      if (signal.aborted) throw cancelled();
      await pool.run(tasks[i] as Task, signal, onItem);
    }
  };
  await Promise.all(Array.from({ length: Math.min(pool.size, tasks.length) }, lane));
}

export interface SimulationInput { scenario: Scenario; model: Uncertainty; links: readonly Link[]; horizonHours: number }
export interface Progress { done: number; total: number }

/** Candidate links along the routes the scenarios use. One task, because it must see the whole graph once. */
export async function findLinks(pool: Pool, scenarios: Scenario[], sectionKm: number, signal: AbortSignal): Promise<Link[]> {
  let found: Link[] = [];
  await pool.run({ kind: 'exposure', scenarios, sectionKm, max: SIMULATION_LIMITS.links }, signal, (item) => { if (item.kind === 'links') found = item.links; });
  return found;
}

export interface Run { baseline: CaseResult | null; results: CaseResult[]; resilience: Resilience; realizations: Realization[] }

/**
 * Realizations 0..N-1 of one scenario plus the undisturbed baseline. Draws are made here and evaluated in the pool;
 * results are ordered by index, so the output does not depend on the number of workers.
 */
export async function simulate(pool: Pool, input: SimulationInput, signal: AbortSignal, onProgress?: (p: Progress) => void): Promise<Run> {
  const { scenario, model, links, horizonHours } = input;
  const n = Math.max(1, Math.min(model.realizations, SIMULATION_LIMITS.realizations));
  const realizations = Array.from({ length: n }, (_, i) => drawRealization(scenario, model, links, i));
  const baselineCase: Realization = { ...drawRealization(scenario, {} as Uncertainty, links, -1), index: -1 };
  const all = [baselineCase, ...realizations];
  const tasks: Task[] = [];
  for (let i = 0; i < all.length; i += CHUNK) tasks.push({ kind: 'cases', scenario, horizon: horizonHours, cases: all.slice(i, i + CHUNK) });
  const got = new Map<number, CaseResult>();
  await runAll(pool, tasks, signal, (item) => {
    if (item.kind === 'case') { got.set(item.result.index, item.result); onProgress?.({ done: got.size, total: all.length }); }
  });
  const results = realizations.map((r) => got.get(r.index) ?? { index: r.index, ok: false as const, error: 'no result returned', fired: r.fired });
  const baseline = got.get(-1) ?? null;
  return { baseline, results, resilience: summariseRuns(results, scenario, horizonHours), realizations };
}

export interface MatchedArm { id: string; label: string; scenario: Scenario }
export interface MatchedRun { arms: { arm: MatchedArm; run: Run }[] }

/** The same realization indices and the same links for every arm, so differences are paired. */
export async function simulateMatched(pool: Pool, arms: readonly MatchedArm[], model: Uncertainty, links: readonly Link[], horizonHours: number, signal: AbortSignal, onProgress?: (p: Progress) => void): Promise<MatchedRun> {
  const out: MatchedRun['arms'] = [];
  const total = (Math.min(model.realizations, SIMULATION_LIMITS.realizations) + 1) * arms.length;
  let before = 0;
  for (const arm of arms) {
    const run = await simulate(pool, { scenario: arm.scenario, model, links, horizonHours }, signal, (p) => onProgress?.({ done: before + p.done, total }));
    before += run.results.length + 1;
    out.push({ arm, run });
  }
  return { arms: out };
}

// ---- critical links ----
export interface CriticalRow {
  link: Link; screening: Screening;
  /** Full plan with only this link closed; null where it was not evaluated or failed. */
  result: CaseResult | null;
}
export interface CriticalAnalysis { baseline: CaseResult | null; rows: CriticalRow[]; evaluated: number; screened: number }

/** Screens every link by its effect on the best driving times, then plans the `top` worst ones in full, one closure each. */
export async function criticalLinks(pool: Pool, scenario: Scenario, links: readonly Link[], horizonHours: number, top: number, signal: AbortSignal, onProgress?: (p: Progress) => void): Promise<CriticalAnalysis> {
  const screens = new Map<string, Screening>();
  const per = Math.max(1, Math.ceil(links.length / (pool.size * 3)));
  const jobs: Task[] = [];
  for (let i = 0; i < links.length; i += per) jobs.push({ kind: 'screen', scenario, links: links.slice(i, i + per) as Link[] });
  const planned = Math.min(top, links.length) + 1;
  await runAll(pool, jobs, signal, (item) => { if (item.kind === 'screens') for (const s of item.screens) screens.set(s.linkId, s); onProgress?.({ done: screens.size, total: links.length + planned }); });
  const ranked = links.map((l) => ({ link: l, screening: screens.get(l.id) as Screening })).filter((r) => r.screening)
    .sort((a, b) => b.screening.cutOffUnits - a.screening.cutOffUnits || b.screening.delayUnitHours - a.screening.delayUnitHours || (a.link.id < b.link.id ? -1 : 1));
  const chosen = ranked.slice(0, top);
  const cases: Realization[] = [
    { ...drawRealization(scenario, {} as Uncertainty, [], -1), index: -1 },
    ...chosen.map((r, i): Realization => ({ ...drawRealization(scenario, {} as Uncertainty, [], i), index: i, closures: [r.link.location], fired: [`link:${r.link.name || r.link.id}`] })),
  ];
  const got = new Map<number, CaseResult>();
  const tasks: Task[] = cases.map((c) => ({ kind: 'cases', scenario, horizon: horizonHours, cases: [c] }));
  await runAll(pool, tasks, signal, (item) => { if (item.kind === 'case') { got.set(item.result.index, item.result); onProgress?.({ done: links.length + got.size, total: links.length + planned }); } });
  return { baseline: got.get(-1) ?? null, rows: ranked.map((r, i) => ({ ...r, result: i < top ? got.get(i) ?? null : null })), evaluated: chosen.length, screened: ranked.length };
}
