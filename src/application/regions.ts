import type { Scenario } from '../domain/model';
import type { RoadGraphMeta } from '../domain/road-graph';

/**
 * Regional road network packages (SPEC 5.16). Each is an independent static graph under public/data/, built offline by
 * tools/build_road_graph.py and loaded on demand by the first request that needs it. A scenario names its package in
 * `roadNetwork`; without it the Southeast Finland package is used, as in every earlier version. docs/ROAD_DATA.md
 * documents provenance, speeds, limits and licences of each package; a test checks the coverage here against the files.
 */
export interface RoadRegion {
  id: string; name: string; /** File below the application base path. */ file: string;
  bbox: RoadGraphMeta['bbox']; /** Short statement of known geographical limits, shown beside the map. */ limits: string;
}
export const ROAD_REGIONS: readonly RoadRegion[] = [
  { id: 'southeast-finland', name: 'Southeast Finland', file: 'data/road-graph-southeast-finland.json', bbox: [60.1, 24.6, 61.8, 29.2], limits: 'Passenger-car roads from motorway to unclassified; residential streets, tracks and ferries are not included.' },
  { id: 'central-nepal', name: 'Central Nepal (Kathmandu valley and northern hills)', file: 'data/road-graph-central-nepal.json', bbox: [27.55, 84.75, 28.3, 86.05], limits: 'Roads mapped as tertiary or better, plus unclassified roads; village tracks are missing, and mapping of remote hill roads is incomplete.' },
  { id: 'beira-corridor', name: 'Beira corridor, Mozambique', file: 'data/road-graph-beira-corridor.json', bbox: [-20.6, 33.3, -18.4, 35.3], limits: 'Roads mapped as tertiary or better, plus unclassified roads; seasonal flooding and unsealed surfaces are not in the data.' },
];
export const DEFAULT_REGION_ID = 'southeast-finland';
export const regionById = (id: string | undefined): RoadRegion => ROAD_REGIONS.find((r) => r.id === id) ?? (ROAD_REGIONS[0] as RoadRegion);
export const regionFor = (s: Pick<Scenario, 'roadNetwork'>): RoadRegion => regionById(s.roadNetwork);
/** Package that covers every given place, for scenarios that do not name one (first match in the list). */
export const regionCovering = (places: readonly { lat: number; lon: number }[]): RoadRegion | null =>
  ROAD_REGIONS.find((r) => places.length > 0 && places.every((p) => p.lat >= r.bbox[0] && p.lat <= r.bbox[2] && p.lon >= r.bbox[1] && p.lon <= r.bbox[3])) ?? null;
