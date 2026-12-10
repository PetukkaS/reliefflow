import type { LatLon, LegMap, Scenario } from '../domain/model';
import { inBbox, type RoadGraphMeta } from '../domain/road-graph';
import { createRoadNetworkProvider, GRAPH_FILE, workerCall, type NetworkCall } from '../infrastructure/road-network';
import { roadRoutingAllowed } from '../infrastructure/routing';
import { newRouteCache, resolveLegs } from './planner';

/** Area of the built-in road data (south, west, north, east); a test checks it against the data file. */
export const ROAD_COVERAGE: RoadGraphMeta['bbox'] = [60.1, 24.6, 61.8, 29.2];

export const roadClosurePoints = (s: Scenario): LatLon[] => (s.closures ?? []).flatMap((c) => (c.kind === 'road' ? [c.location] : []));

/**
 * Road mode uses the built-in network. The only exception is a scenario that reaches outside its area,
 * without road closures, on the user's own machine, where the external server may be used with consent.
 */
export function usesBuiltInNetwork(s: Scenario): boolean {
  if (s.settings.routingMode !== 'road') return false;
  const places = [...(s.depot ? [s.depot.location] : []), ...s.sites.map((x) => x.location)];
  return roadClosurePoints(s).length > 0 || !roadRoutingAllowed() || places.every((p) => inBbox(ROAD_COVERAGE, p));
}

export const browserRoadNetwork = (): NetworkCall => workerCall(
  () => new Worker(new URL('../infrastructure/road-network.worker.ts', import.meta.url), { type: 'module' }),
  () => new URL(GRAPH_FILE, document.baseURI).href,
);

/** Built-in road legs for every site of a scenario, with the given closure points applied. */
export async function builtInLegs(call: NetworkCall, scenario: Scenario, closures: readonly LatLon[] = roadClosurePoints(scenario), unavailableAsEstimate = false): Promise<LegMap> {
  const { legs } = await resolveLegs(scenario, { provider: createRoadNetworkProvider(call, closures), cache: newRouteCache(), signal: new AbortController().signal, allSites: true, unavailableAsEstimate });
  return legs;
}
