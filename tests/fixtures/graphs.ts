import { haversineKm } from '../../src/domain/geo';
import type { LatLon } from '../../src/domain/model';
import { parseRoadGraph, type RoadGraph } from '../../src/domain/road-graph';

export type Places = Record<string, LatLon>;
export interface Road { from: string; to: string; speed: number; flags?: number; name?: number }
/** A graph in format 2 over named places; edge lengths are the great-circle distances. */
export function graphOf(places: Places, roads: Road[], names: string[] = ['']): RoadGraph {
  const ids = Object.keys(places);
  const at = (k: string): LatLon => places[k] as LatLon;
  return parseRoadGraph({
    format: 2,
    meta: { region: 'test', source: 'synthetic', extractMd5: '', snapshot: '2026-01-01', attribution: '', licence: '', profile: 'car', bbox: [59, 24, 61, 26] },
    names,
    nodes: ids.flatMap((k) => [Math.round(at(k).lat * 1e5), Math.round(at(k).lon * 1e5)]),
    edges: roads.map((r) => [ids.indexOf(r.from), ids.indexOf(r.to), Math.round(haversineKm(at(r.from), at(r.to)) * 1000), r.flags ?? 0, r.name ?? 0, [], r.speed]),
  });
}
export const mid = (a: LatLon, b: LatLon): LatLon => ({ lat: (a.lat + b.lat) / 2, lon: (a.lon + b.lon) / 2 });

/**
 * A (60, 25) - B - C in a straight line (the B-C road is a bridge), a longer way B - D - C,
 * and a one-way road C -> E -> A. Every road is 50 km/h.
 */
export const P: Places = { A: { lat: 60, lon: 25 }, B: { lat: 60, lon: 25.02 }, C: { lat: 60, lon: 25.04 }, D: { lat: 60.01, lon: 25.03 }, E: { lat: 59.98, lon: 25.02 } };
export const [A, B, C, D, E] = [P.A, P.B, P.C, P.D, P.E] as [LatLon, LatLon, LatLon, LatLon, LatLon];
export const small = graphOf(P, [
  { from: 'A', to: 'B', speed: 50 }, { from: 'B', to: 'C', speed: 50, flags: 2, name: 1 }, { from: 'B', to: 'D', speed: 50 },
  { from: 'D', to: 'C', speed: 50 }, { from: 'C', to: 'E', speed: 50, flags: 1 }, { from: 'E', to: 'A', speed: 50, flags: 1 },
], ['', 'Bridge road']);
