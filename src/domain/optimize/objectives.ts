import type { CaseMetrics } from '../stochastic';

/**
 * Objectives for ranking configurations (SPEC 5.15). Every objective is turned into a value where LOWER is better, so
 * ranking and Pareto analysis treat them alike. They are computed over a finite sample of realizations (one for a
 * nominal evaluation): a ranking says which configuration did best on that sample, never that it is robustly optimal.
 * The waiting proxy is a simple indicator of delay, not a measure of harm.
 */
export const OBJECTIVE_IDS = ['expected-share', 'p-target', 't90', 'priority-share', 'worst-site', 'proxy', 'tail-time', 'cost', 'tail-unmet', 'cvar-unmet'] as const;
export type ObjectiveId = (typeof OBJECTIVE_IDS)[number];
export interface ObjectiveInfo { id: ObjectiveId; label: string; unit: string; /** Shown value is the negation of the minimised one. */ maximise: boolean; hint: string }
export const OBJECTIVES: Readonly<Record<ObjectiveId, ObjectiveInfo>> = {
  'expected-share': { id: 'expected-share', label: 'Expected delivered share', unit: '%', maximise: true, hint: 'Mean over realizations of the units delivered within the horizon divided by the units requested.' },
  'p-target': { id: 'p-target', label: 'Probability of meeting the service target', unit: '%', maximise: true, hint: 'Share of realizations in which at least the target share of units was delivered within the horizon. Failed plans count as missed.' },
  't90': { id: 't90', label: 'Mean time to 90 % delivered', unit: 'h', maximise: false, hint: 'A realization that never reaches 90 % within the horizon counts as the horizon, so this understates the delay; the count of such realizations is shown separately.' },
  'priority-share': { id: 'priority-share', label: 'Expected delivered share, priority 1', unit: '%', maximise: true, hint: 'The same share for high-priority items only.' },
  'worst-site': { id: 'worst-site', label: 'Expected share at the worst-served site', unit: '%', maximise: true, hint: 'Mean over realizations of the lowest delivered share among the sites in that realization.' },
  'proxy': { id: 'proxy', label: 'Mean waiting proxy', unit: 'unit-hours', maximise: false, hint: 'Requested units times hours waited, up to the horizon. A simple delay indicator; it is not a measure of deprivation or harm.' },
  'tail-time': { id: 'tail-time', label: '95th percentile of final delivery time', unit: 'h', maximise: false, hint: 'Nearest-rank 95th percentile of the last delivery time; if the worst 5 % of realizations deliver nothing the value is unbounded.' },
  'cost': { id: 'cost', label: 'Expected transport cost', unit: 'cost units', maximise: false, hint: 'Mean illustrative operating cost of the plans. Rates are assumptions of the exercise.' },
  'tail-unmet': { id: 'tail-unmet', label: '95th percentile of unmet units', unit: 'units', maximise: false, hint: 'Nearest-rank 95th percentile of units not delivered within the horizon.' },
  'cvar-unmet': { id: 'cvar-unmet', label: 'Conditional value-at-risk of unmet units (95 %)', unit: 'units', maximise: false, hint: 'Mean unmet units over the worst 5 % of realizations (at least one).' },
};
export const DEFAULT_TARGET_SHARE = 0.9;

const mean = (v: readonly number[]): number => (v.length === 0 ? 0 : v.reduce((a, b) => a + b, 0) / v.length);
const share = (delivered: number, requested: number): number => (requested > 0 ? delivered / requested : 1);
/** Nearest-rank quantile of a sample; `Infinity` entries rank last. */
export function quantile(values: readonly number[], q: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)] ?? 0;
}
/** Mean of the worst (largest) `1 - alpha` fraction of a sample, at least one value. */
export function cvar(values: readonly number[], alpha = 0.95): number {
  const sorted = [...values].sort((a, b) => a - b);
  const k = Math.max(1, Math.ceil(sorted.length * (1 - alpha)));
  return mean(sorted.slice(sorted.length - k));
}

export interface ObjectiveOptions { horizonHours: number; targetShare?: number }
/** The value to display (not negated) of an objective over a sample; failed realizations must already be replaced by `failedMetrics`. */
export function objectiveValue(id: ObjectiveId, sample: readonly CaseMetrics[], o: ObjectiveOptions): number {
  const target = o.targetShare ?? DEFAULT_TARGET_SHARE;
  switch (id) {
    case 'expected-share': return 100 * mean(sample.map((m) => share(m.delivered, m.requested)));
    case 'p-target': return 100 * mean(sample.map((m) => (share(m.delivered, m.requested) >= target - 1e-9 ? 1 : 0)));
    case 't90': return mean(sample.map((m) => m.t90 ?? o.horizonHours));
    case 'priority-share': return 100 * mean(sample.map((m) => share(m.priority[0]?.delivered ?? 0, m.priority[0]?.requested ?? 0)));
    case 'worst-site': return 100 * mean(sample.map((m) => m.worstShare));
    case 'proxy': return mean(sample.map((m) => m.proxy));
    case 'tail-time': return quantile(sample.map((m) => m.finalHours ?? Infinity), 0.95);
    case 'cost': return mean(sample.map((m) => m.cost));
    case 'tail-unmet': return quantile(sample.map((m) => m.unmet), 0.95);
    case 'cvar-unmet': return cvar(sample.map((m) => m.unmet));
  }
}
/** Minimised form of the value (negated for maximised objectives). */
export const minimised = (id: ObjectiveId, value: number): number => (OBJECTIVES[id].maximise ? -value : value);
/** Realizations in which 90 % was never reached within the horizon (reported beside the t90 mean). */
export const censoredT90 = (sample: readonly CaseMetrics[]): number => sample.filter((m) => m.t90 === null).length;
