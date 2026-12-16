import { emptySnapshot, evaluateScenario } from '../domain/comparison';
import { DEFAULT_HORIZON_HOURS } from '../domain/measures';
import { distinctSpeeds, type Scenario } from '../domain/model';
import { applyConfiguration, baselineConfiguration, configurationErrors, type Configuration } from '../domain/optimize/configuration';
import { costOf, prepositionedShare, requirementViolations, unallocatedSummary, type ConfigEvaluation } from '../domain/optimize/evaluation';
import { generateProposals, type DesignOptions, type Stage1Result, type TravelData } from '../domain/optimize/stage1';
import { caseMetrics } from '../domain/stochastic';
import type { NetworkCall } from '../infrastructure/road-network';
import { builtInLegs, roadChanges } from './network';
import type { RouteCache } from './planner';
import { newRouteCache } from './planner';

/** Road travel times and distances from the depot and every suitable candidate to every site, per vehicle speed. No straight-line substitute is ever used: a missing route is null. */
export async function travelData(call: NetworkCall, s: Scenario, signal: AbortSignal, onProgress?: (done: number, total: number) => void): Promise<TravelData> {
  if (!s.depot) throw new Error('A depot is required.');
  const cands = (s.design?.candidates ?? []).filter((c) => c.suitable);
  const origins = [{ id: s.depot.id, at: s.depot.location }, ...cands.map((c) => ({ id: c.id, at: c.location }))];
  const siteIds = s.sites.filter((x) => x.demand.some((d) => d.quantity > 0)).map((x) => x.id).sort();
  const sites = siteIds.map((id) => s.sites.find((x) => x.id === id) as Scenario['sites'][number]);
  const speeds = distinctSpeeds(s, false);
  const changes = roadChanges(s);
  const hours: TravelData['hours'] = {}; const km: TravelData['km'] = {};
  let done = 0;
  for (const speed of speeds) {
    const h: (number | null)[][] = []; const d: (number | null)[][] = [];
    for (const o of origins) {
      if (signal.aborted) throw new DOMException('Optimization cancelled', 'AbortError');
      const rs = await call({ op: 'routes', from: o.at, tos: sites.map((x) => x.location), speedKmh: speed, geometry: false, ...changes });
      h.push(rs.map((r) => (r.kind === 'ok' ? r.hours : null)));
      d.push(rs.map((r) => (r.kind === 'ok' ? r.distanceKm : null)));
      onProgress?.(++done, speeds.length * origins.length);
    }
    hours[speed] = h; km[speed] = d;
  }
  return { siteIds, originIds: origins.map((o) => o.id), hours, km };
}

/** Stage 1 on the road network. */
export async function designStage1(call: NetworkCall, s: Scenario, o: DesignOptions, signal: AbortSignal, onProgress?: (done: number, total: number) => void): Promise<Stage1Result> {
  return generateProposals(s, await travelData(call, s, signal, onProgress), o);
}

/** Plans one configuration on the road network and measures it. A configuration that cannot be planned is a result with an error, never an exception. */
export async function evaluateNominal(call: NetworkCall, base: Scenario, c: Configuration, horizon: number = DEFAULT_HORIZON_HOURS, cache: RouteCache = newRouteCache()): Promise<ConfigEvaluation> {
  const violations = configurationErrors(base, c);
  const shell = { id: c.id, label: c.label, provenance: c.provenance, hubs: c.hubs, vehicles: c.fleet.reduce((n, a) => n + a.count, 0) };
  const failed = (error: string, cost = { facility: 0, transport: null, inventory: 0, total: 0 } as ConfigEvaluation['cost']): ConfigEvaluation => ({ ...shell, vehiclesUsed: 0, prepositioned: null, nominal: null, error, cost, violations, feasible: false, unallocated: [] });
  if (violations.length > 0) return failed(violations.join(' '));
  try {
    const scenario = applyConfiguration({ ...base, settings: { ...base.settings, routingMode: 'road' } }, c);
    const legs = await builtInLegs(call, scenario, roadChanges(scenario), false, cache);
    const ev = evaluateScenario(scenario, emptySnapshot(), legs, horizon);
    if (!ev.ok) return failed(ev.error);
    const metrics = caseMetrics(scenario, ev.value.plan, horizon);
    const cost = costOf(scenario, c, ev.value.plan);
    const more = requirementViolations(base, metrics, cost);
    return { ...shell, vehiclesUsed: cost.transport?.vehiclesUsed ?? new Set(ev.value.plan.trips.map((t) => t.vehicleInstanceId)).size, prepositioned: prepositionedShare(scenario, c), nominal: metrics, cost, violations: more, feasible: more.length === 0, unallocated: unallocatedSummary(ev.value.plan) };
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    return failed(e instanceof Error ? e.message : 'planning failed');
  }
}

/** The scenario as it is, as a configuration, evaluated like any other. */
export const baselineOf = (base: Scenario): Configuration => baselineConfiguration(base);
