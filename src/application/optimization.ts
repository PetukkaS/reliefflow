import { DEFAULT_HORIZON_HOURS } from '../domain/measures';
import type { Scenario, Uncertainty } from '../domain/model';
import { applyConfiguration, baselineConfiguration, type Configuration } from '../domain/optimize/configuration';
import { sampleFrom, type ConfigEvaluation } from '../domain/optimize/evaluation';
import type { DesignOptions, Stage1Result } from '../domain/optimize/stage1';
import { findLinks, runAll, simulateMatched, type Pool, type Progress } from './simulation';
import type { Task } from './simulation-task';

/** Stage 1 and 2 of the network optimizer (SPEC 5.15), orchestrated over a pool of workers. Cancellation rejects with AbortError. */
export interface DesignRun { baseline: ConfigEvaluation; evaluations: ConfigEvaluation[]; /** The configurations that were planned, in the order of `evaluations`. */ configs: Configuration[]; stage1: Stage1Result; shortlisted: number; options: DesignOptions; horizonHours: number }
export interface DesignProgress { phase: string; done: number; total: number }

/** Planner runs a design run will need, to show before it starts. */
export const workloadOf = (o: DesignOptions): { evaluations: number; note: string } => {
  const evaluations = 1 + Math.min(o.shortlist, Math.max(1, Math.floor(o.maxEvaluations / Math.max(1, o.policies.length * o.routings.length)))) * o.policies.length * o.routings.length + 1;
  return { evaluations, note: `about ${evaluations} detailed plans, each on the road network` };
};

/** Expands shortlisted proposals over the allocation policies and routing settings under comparison, within `maxEvaluations`. */
export function shortlist(stage1: Stage1Result, o: DesignOptions): Configuration[] {
  const variants = Math.max(1, o.policies.length * o.routings.length);
  const k = Math.max(1, Math.min(o.shortlist, Math.floor(o.maxEvaluations / variants)));
  const picked = stage1.proposals.slice(0, k);
  const centralized = stage1.proposals.find((p) => p.config.hubs.length === 0 || p.config.id.startsWith('depot/'));
  if (centralized && !picked.includes(centralized)) picked.push(centralized);
  const out: Configuration[] = [];
  for (const p of picked) for (const policy of o.policies) for (const routing of o.routings) {
    const multi = o.policies.length > 1 || o.routings.length > 1;
    out.push({ ...p.config, id: multi ? `${p.config.id}|${policy}|${routing.strategy}${routing.maxStops}` : p.config.id, label: multi ? `${p.config.label} · ${policy} · ${routing.strategy === 'single' ? 'single stop' : `${routing.strategy} ${routing.maxStops} stops`}` : p.config.label, policy, routing });
  }
  return out;
}

export async function runDesign(pool: Pool, scenario: Scenario, options: DesignOptions, horizonHours: number = DEFAULT_HORIZON_HOURS, signal: AbortSignal, onProgress?: (p: DesignProgress) => void): Promise<DesignRun> {
  let stage1: Stage1Result | null = null;
  await pool.run({ kind: 'design', scenario, options }, signal, (item) => {
    if (item.kind === 'design') stage1 = item.result;
    else if (item.kind === 'progress') onProgress?.({ phase: item.phase, done: item.done, total: item.total });
  });
  if (!stage1) throw new Error('Stage 1 returned nothing.');
  const s1: Stage1Result = stage1;
  const configs = [baselineConfiguration(scenario), ...shortlist(s1, options)];
  const chunks: Task[] = [];
  for (let i = 0; i < configs.length; i += 2) chunks.push({ kind: 'nominal', scenario, configs: configs.slice(i, i + 2), horizon: horizonHours });
  const got = new Map<string, ConfigEvaluation>();
  await runAll(pool, chunks, signal, (item) => {
    if (item.kind === 'evaluation') { got.set(item.evaluation.id, item.evaluation); onProgress?.({ phase: 'Planning configurations in detail', done: got.size, total: configs.length }); }
  });
  const evaluations = configs.map((c) => got.get(c.id)).filter((e): e is ConfigEvaluation => e !== undefined);
  const baseline = evaluations[0];
  if (!baseline) throw new Error('The baseline could not be evaluated.');
  return { baseline, evaluations, configs: configs.filter((c) => got.has(c.id)), stage1: s1, shortlisted: configs.length - 1, options, horizonHours };
}

/**
 * Matched Monte Carlo evaluation of configurations: every configuration meets the same realization indices and the same
 * candidate links. Failed plans stay in the sample as total failures. Returns evaluations with `sample` attached; the
 * ranking is on that finite sample and proves nothing about robust optimality.
 */
export async function evaluateRobust(pool: Pool, scenario: Scenario, configs: readonly Configuration[], evals: readonly ConfigEvaluation[], model: Uncertainty, horizonHours: number, signal: AbortSignal, onProgress?: (p: Progress) => void): Promise<ConfigEvaluation[]> {
  const usable = configs.filter((c) => evals.find((e) => e.id === c.id)?.nominal);
  const applied = usable.map((c) => ({ id: c.id, label: c.label, scenario: applyConfiguration({ ...scenario, settings: { ...scenario.settings, routingMode: 'road' } }, c) }));
  if (applied.length === 0) return [...evals];
  const links = await findLinks(pool, applied.map((a) => a.scenario), model.links?.sectionKm ?? 10, signal);
  const run = await simulateMatched(pool, applied, model, links, horizonHours, signal, onProgress);
  return evals.map((e) => {
    const arm = run.arms.find((a) => a.arm.id === e.id);
    if (!arm) return e;
    const failed = arm.run.results.filter((r) => !r.ok).length;
    return { ...e, sample: sampleFrom(arm.run.results, arm.arm.scenario, horizonHours), failedRealizations: failed };
  });
}
