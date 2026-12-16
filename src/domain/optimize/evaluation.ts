import type { Configuration } from './configuration';
import type { Scenario } from '../model';
import { facilityCost, type TransportCost } from './costs';
import { minimised, objectiveValue, OBJECTIVES, type ObjectiveId } from './objectives';
import { fronts, nonDominated } from './pareto';
import { failedMetrics, type CaseMetrics, type CaseResult } from '../stochastic';
import type { Plan } from '../model';
import { transportCost } from './costs';

/** One evaluated configuration: nominal plan metrics and, when run, the metrics over matched realizations (SPEC 5.15). */
export interface ConfigEvaluation {
  id: string; label: string; provenance: string; hubs: string[]; vehicles: number; vehiclesUsed: number;
  /** Share of stock mass positioned outside the central depot; null = unlimited central stock. */
  prepositioned: number | null;
  nominal: CaseMetrics | null; error?: string;
  /** Realizations matched across configurations; failed plans are included as total failures. */
  sample?: CaseMetrics[]; failedRealizations?: number;
  cost: { facility: number; transport: TransportCost | null; inventory: number; total: number };
  violations: string[]; feasible: boolean;
  unallocated: { reason: string; units: number }[];
  stage1?: { rank: number; proxyHours: number; proxyShare: number };
}

/** Failed or missing realizations become total failures, never gaps. */
export const sampleFrom = (results: readonly CaseResult[], base: Scenario, horizon: number): CaseMetrics[] => results.map((r) => (r.ok ? r.metrics : failedMetrics(base, horizon)));

export function unallocatedSummary(plan: Plan): { reason: string; units: number }[] {
  const by = new Map<string, number>();
  for (const u of plan.unallocated) by.set(u.reason, (by.get(u.reason) ?? 0) + u.quantity);
  return [...by.entries()].map(([reason, units]) => ({ reason, units })).sort((a, b) => b.units - a.units || (a.reason < b.reason ? -1 : 1)).slice(0, 3);
}

/** Facility, inventory and transport cost of an evaluated plan; transport is the nominal plan's cost. */
export function costOf(applied: Scenario, c: Configuration, plan: Plan | null): ConfigEvaluation['cost'] {
  const facility = facilityCost(applied, c.hubs);
  const per = applied.design?.prepositionCostPerKg ?? 0;
  const outside = c.stock ? applied.catalogue.reduce((n, it) => n + Object.entries(c.stock ?? {}).filter(([h]) => h !== applied.depot?.id).reduce((m, [, row]) => m + (row[it.id] ?? 0) * it.massKg, 0), 0) : 0;
  const inventory = per * outside;
  const transport = plan ? transportCost(applied, plan) : null;
  return { facility, transport, inventory, total: facility + inventory + (transport?.total ?? 0) };
}

export function prepositionedShare(applied: Scenario, c: Configuration): number | null {
  if (!c.stock) return null;
  let outside = 0, all = 0;
  for (const [home, row] of Object.entries(c.stock)) for (const it of applied.catalogue) { const m = (row[it.id] ?? 0) * it.massKg; all += m; if (home !== applied.depot?.id) outside += m; }
  return all > 0 ? outside / all : 0;
}

/** Post-plan requirements: transport budget and regional minimum service on the nominal plan. */
export function requirementViolations(base: Scenario, m: CaseMetrics | null, cost: ConfigEvaluation['cost']): string[] {
  const v: string[] = [];
  const budget = base.design?.budgets?.transport;
  if (budget !== undefined && cost.transport && cost.transport.total > budget + 1e-9) v.push(`Transport cost ${cost.transport.total.toFixed(0)} exceeds the budget ${budget}.`);
  if (m) for (const r of base.design?.regions ?? []) {
    const rows = m.sites.filter((x) => r.siteIds.includes(x.siteId));
    const req = rows.reduce((n, x) => n + x.requested, 0);
    const got = rows.reduce((n, x) => n + x.delivered, 0);
    if (req > 0 && got / req < r.minShare - 1e-9) v.push(`Region ${r.name}: ${(100 * got / req).toFixed(0)} % delivered, ${(100 * r.minShare).toFixed(0)} % required.`);
  }
  return v;
}

export interface Ranked { evaluation: ConfigEvaluation; value: number; rank: number }
/** Ranks by an objective over the matched sample when present, else the nominal run. Infeasible configurations come last. */
export function rankBy(evals: readonly ConfigEvaluation[], id: ObjectiveId, horizon: number, targetShare?: number): Ranked[] {
  const valueOf = (e: ConfigEvaluation): number => {
    const s = e.sample ?? (e.nominal ? [e.nominal] : []);
    return s.length === 0 ? (OBJECTIVES[id].maximise ? -Infinity : Infinity) : objectiveValue(id, s, { horizonHours: horizon, ...(targetShare !== undefined ? { targetShare } : {}) });
  };
  const rows = evals.map((e) => ({ evaluation: e, value: valueOf(e) }));
  rows.sort((a, b) => Number(!a.evaluation.feasible) - Number(!b.evaluation.feasible)
    || minimised(id, a.value) - minimised(id, b.value) || (a.evaluation.id < b.evaluation.id ? -1 : 1));
  return rows.map((r, i) => ({ ...r, rank: i + 1 }));
}

/** Pareto views offered by the comparison (SPEC 5.15). Both axes are minimised after `minimised` is applied. */
export const PARETO_VIEWS = [
  { id: 'cost-service', title: 'Cost versus service', x: 'Total cost (illustrative units)', y: 'Expected unmet share (%)', point: (e: ConfigEvaluation, h: number): [number, number] => [e.cost.total, 100 - objectiveValue('expected-share', e.sample ?? (e.nominal ? [e.nominal] : []), { horizonHours: h })] },
  { id: 'hubs-resilience', title: 'Number of hubs versus resilience', x: 'Open hubs', y: '95th percentile of unmet units', point: (e: ConfigEvaluation, h: number): [number, number] => [e.hubs.length, objectiveValue('tail-unmet', e.sample ?? (e.nominal ? [e.nominal] : []), { horizonHours: h })] },
  { id: 'fleet-duration', title: 'Vehicles used versus delivery duration', x: 'Vehicles used (nominal plan)', y: 'Mean time to 90 % (h)', point: (e: ConfigEvaluation, h: number): [number, number] => [e.vehiclesUsed, objectiveValue('t90', e.sample ?? (e.nominal ? [e.nominal] : []), { horizonHours: h })] },
  { id: 'stock-unmet', title: 'Pre-positioned stock versus unmet demand', x: 'Stock outside the central depot (%)', y: 'Expected unmet units', point: (e: ConfigEvaluation): [number, number] => { const s = e.sample ?? (e.nominal ? [e.nominal] : []); return [100 * (e.prepositioned ?? 0), s.length ? s.reduce((n, m) => n + m.unmet, 0) / s.length : Infinity]; } },
  { id: 'nominal-robust', title: 'Nominal efficiency versus disruption resilience', x: 'Nominal time to 90 % (h)', y: '95th percentile of unmet units under disruption', point: (e: ConfigEvaluation, h: number): [number, number] => [e.nominal?.t90 ?? h, e.sample ? objectiveValue('tail-unmet', e.sample, { horizonHours: h }) : Infinity] },
] as const;
export type ParetoViewId = (typeof PARETO_VIEWS)[number]['id'];

export function paretoOf(evals: readonly ConfigEvaluation[], viewId: ParetoViewId, horizon: number): { points: { id: string; x: number; y: number }[]; nonDominated: string[]; fronts: Map<string, number> } {
  const view = PARETO_VIEWS.find((v) => v.id === viewId) ?? PARETO_VIEWS[0];
  const pts = evals.filter((e) => e.feasible && (e.nominal || e.sample)).map((e) => { const [x, y] = view.point(e, horizon); return { id: e.id, x, y }; }).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y));
  const input = pts.map((p) => ({ id: p.id, values: [p.x, p.y] }));
  return { points: pts, nonDominated: nonDominated(input), fronts: fronts(input) };
}

/** Plain-language account of how a configuration differs from the baseline and what that did to service. */
export function explain(base: ConfigEvaluation, cand: ConfigEvaluation, horizon: number): string[] {
  const out: string[] = [];
  const names = (ids: string[]): string => (ids.length ? ids.join(', ') : 'none');
  const added = cand.hubs.filter((h) => !base.hubs.includes(h));
  const dropped = base.hubs.filter((h) => !cand.hubs.includes(h));
  out.push(`Hubs: ${cand.hubs.length} open (${added.length ? `added ${names(added)}` : 'none added'}; ${dropped.length ? `closed ${names(dropped)}` : 'none closed'}).`);
  const bs = base.sample ?? (base.nominal ? [base.nominal] : []);
  const cs = cand.sample ?? (cand.nominal ? [cand.nominal] : []);
  if (bs.length === 0 || cs.length === 0) return [...out, cand.error ? `The configuration could not be planned: ${cand.error}` : 'No evaluation to compare.'];
  const basis = cand.sample ? `over ${cs.length} matched realizations` : 'in the nominal plan';
  const sh = (s: CaseMetrics[]): number => objectiveValue('expected-share', s, { horizonHours: horizon });
  const t = (s: CaseMetrics[]): number => objectiveValue('t90', s, { horizonHours: horizon });
  const dShare = sh(cs) - sh(bs);
  const dT = t(cs) - t(bs);
  out.push(`Delivered share ${basis}: ${sh(cs).toFixed(1)} % against ${sh(bs).toFixed(1)} % (${dShare >= 0 ? '+' : ''}${dShare.toFixed(1)} points).`);
  out.push(`Time to 90 %: ${t(cs).toFixed(1)} h against ${t(bs).toFixed(1)} h (${dT >= 0 ? '+' : ''}${dT.toFixed(1)} h; realizations that never reach 90 % count as the ${horizon} h horizon).`);
  const dCost = cand.cost.total - base.cost.total;
  if (base.cost.total > 0 || cand.cost.total > 0) out.push(`Illustrative cost ${cand.cost.total.toFixed(0)} against ${base.cost.total.toFixed(0)} (${dCost >= 0 ? '+' : ''}${dCost.toFixed(0)}).`);
  if (cand.prepositioned !== null && base.prepositioned !== null) out.push(`Stock outside the central depot: ${(100 * cand.prepositioned).toFixed(0)} % against ${(100 * base.prepositioned).toFixed(0)} %.`);
  const verdict = dShare > 0.5 ? 'It delivers more than the baseline' : dShare < -0.5 ? 'It delivers less than the baseline' : Math.abs(dT) > 0.25 ? (dT < 0 ? 'It delivers about as much, faster' : 'It delivers about as much, slower') : 'It performs about as well as the baseline';
  const why = cand.unallocated[0] ? ` The largest cause of undelivered units is: ${cand.unallocated[0].reason} (${cand.unallocated[0].units} units).` : '';
  out.push(`${verdict}.${why}${cand.sample ? ` The comparison uses the same realizations for both configurations; it ranks them on that sample and does not prove robust optimality.` : ''}`);
  return out;
}
