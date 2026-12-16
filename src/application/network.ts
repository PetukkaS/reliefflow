import type { LatLon, LegMap, Scenario } from '../domain/model';
import { inBbox, type ConditionPoint, type RoadGraphMeta } from '../domain/road-graph';
import { createRoadNetworkProvider, workerCall, type NetworkCall, type NetworkChanges } from '../infrastructure/road-network';
import { regionFor, ROAD_REGIONS, type RoadRegion } from './regions';
import { roadRoutingAllowed } from '../infrastructure/routing';
import { newRouteCache, resolveLegs, type RouteCache } from './planner';

/** Area of the built-in road data (south, west, north, east); a test checks it against the data file. */
export const ROAD_COVERAGE: RoadGraphMeta['bbox'] = (ROAD_REGIONS[0] as RoadRegion).bbox;

export const roadClosurePoints = (s: Scenario): LatLon[] => (s.closures ?? []).flatMap((c) => (c.kind === 'road' ? [c.location] : []));
export const roadConditionPoints = (s: Scenario): ConditionPoint[] => (s.conditions ?? []).map((c) => ({ location: c.location, factor: c.factor, bearingDeg: c.bearingDeg }));
/** Everything in a scenario that changes the road network from its open state. */
export const roadChanges = (s: Scenario): NetworkChanges => ({ closures: roadClosurePoints(s), conditions: roadConditionPoints(s) });
export const OPEN_NETWORK: NetworkChanges = { closures: [], conditions: [] };

/**
 * Road mode uses the built-in network. The only exception is a scenario that reaches outside its area,
 * without road closures or road conditions, on the user's own machine, where the external server may be used with consent.
 */
export function usesBuiltInNetwork(s: Scenario): boolean {
  if (s.settings.routingMode !== 'road') return false;
  const places = [...(s.depot ? [s.depot.location] : []), ...(s.hubs ?? []).map((x) => x.location), ...s.sites.map((x) => x.location)];
  return roadClosurePoints(s).length > 0 || (s.conditions?.length ?? 0) > 0 || !roadRoutingAllowed() || places.every((p) => inBbox(regionFor(s).bbox, p));
}

/** The road network worker; the graph file follows the region that `region()` names at the time of each request. */
export const browserRoadNetwork = (region: () => RoadRegion = () => regionFor({})): NetworkCall => workerCall(
  () => new Worker(new URL('../infrastructure/road-network.worker.ts', import.meta.url), { type: 'module' }),
  () => new URL(region().file, document.baseURI).href,
);

/** Built-in road legs for every site and vehicle speed of a scenario, with the given closures and conditions applied. */
export async function builtInLegs(call: NetworkCall, scenario: Scenario, changes: NetworkChanges = roadChanges(scenario), unavailableAsEstimate = false, cache: RouteCache = newRouteCache()): Promise<LegMap> {
  const { legs } = await resolveLegs(scenario, { provider: createRoadNetworkProvider(call, changes.closures, changes.conditions), cache, signal: new AbortController().signal, allSites: true, unavailableAsEstimate });
  return legs;
}
