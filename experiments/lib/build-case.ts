import { MAX_ACCESS_M, parseRoadGraph, snap, type RoadGraph } from '../../src/domain/road-graph';
import type { CaseData, Place } from './case-data';
import type { Scenario } from '../../src/domain/model';

/** Deterministic jitter (mulberry32) so the generated scenario files never change between runs. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const PRIORITY = { clinic: 1, shelter: 2, distribution: 3 } as const;
const round5 = (x: number): number => Math.round(x * 1e5) / 1e5;
export const loadGraph = (text: string): RoadGraph => parseRoadGraph(JSON.parse(text));

export interface Built { scenario: Scenario; dropped: string[] }

/** Builds a full or introductory variant. Places farther than the planner's access limit from any road in the bundled graph are left out and reported. */
export function buildCase(c: CaseData, graph: RoadGraph, variant: 'full' | 'intro', uncertaintyRealizations: number): Built {
  const intro = variant === 'intro';
  const dropped: string[] = [];
  const places: Place[] = [];
  for (const pl of c.places) {
    const s = snap(graph, { lat: pl.lat, lon: pl.lon });
    if (!s || s.accessM > MAX_ACCESS_M) { dropped.push(`${pl.name} (no road within ${MAX_ACCESS_M / 1000} km)`); continue; }
    places.push(pl);
  }
  const chosen = intro ? [...places].sort((a, b) => b.pop - a.pop).slice(0, c.intro.sites) : places;
  const rand = rng(c.key.length * 7919 + 13);
  const sites = chosen.map((pl) => {
    const demand = Object.entries(c.rates[pl.kind]).map(([itemId, rate]) => ({ itemId, quantity: Math.max(1, Math.round(rate * (pl.pop / 1000) * c.demandScale * (0.8 + 0.4 * rand()))) }));
    return { id: pl.id, name: `${pl.name} | ${pl.kind === 'clinic' ? 'Temporary clinic' : pl.kind === 'shelter' ? 'Reception shelter' : 'Distribution point'}`, location: { lat: round5(pl.lat), lon: round5(pl.lon) }, demand, priority: PRIORITY[pl.kind] };
  });
  const pt = (x: { lat: number; lon: number }): { lat: number; lon: number } => { const s = snap(graph, x); return s ? { lat: round5(s.point.lat), lon: round5(s.point.lon) } : { lat: round5(x.lat), lon: round5(x.lon) }; };
  const usedItems = new Set(sites.flatMap((s) => s.demand.map((d) => d.itemId)));
  const catalogue = c.items.filter((i) => usedItems.has(i.id));
  const scale = intro ? c.intro.vehicleScale : 1;
  const fleet = c.fleet.map((v) => ({ ...v, count: Math.max(1, Math.round(v.count * scale)) }));
  const candidates = (intro ? c.candidates.slice(0, c.intro.candidates) : c.candidates).map((k) => ({ id: k.id, name: k.name, location: { lat: k.lat, lon: k.lon }, existing: false, suitable: true, cost: k.cost, storage: { massKg: k.massKg } }));
  const scenario: Scenario = {
    schemaVersion: 5, id: intro ? `${c.scenarioId}-intro` : c.scenarioId, name: intro ? `${c.title} | introductory variant` : c.title,
    depot: { id: c.depot.id, name: c.depot.name, location: { lat: c.depot.lat, lon: c.depot.lon } },
    catalogue, sites, fleet, roadNetwork: c.roadNetwork,
    settings: { routingMode: 'road', loadMinutes: c.loadMinutes, unloadMinutes: c.unloadMinutes },
    closures: c.closures.map((k) => ({ id: k.id, name: k.name, kind: 'road' as const, location: pt(k) })),
    conditions: c.damaged.map((k) => ({ id: k.id, name: k.name, kind: 'damaged' as const, location: pt(k), factor: k.factor, bearingDeg: null })),
    uncertainty: {
      scenarioSeed: 1, simulationSeed: 1, realizations: uncertaintyRealizations, links: c.links,
      critical: c.critical.map((k) => ({ id: k.id, name: k.name, location: pt(k), probability: k.probability })),
      zones: c.zones.map((z) => ({ id: z.id, name: z.name, centre: { lat: z.lat, lon: z.lon }, radiusKm: z.radiusKm, probability: z.probability, effect: z.effect, share: z.share, factor: z.factor })),
      regionalSpeed: c.regionalSpeed, travelTime: { sigma: 0.2 }, handling: { sigma: 0.15 }, demand: { sigma: 0.15 }, vehicles: { probability: 0.08 }, facilities: { siteProbability: 0.03, hubProbability: 0.05 },
    },
    design: {
      candidates, vehicleCosts: fleet.map((v) => { const k = c.vehicleCosts[v.id] ?? [10, 1, 20]; return { typeId: v.id, fixed: k[0], perKm: k[1], perHour: k[2] }; }),
      budgets: { facility: intro ? 60 : 150, inventory: 80 }, prepositionCostPerKg: 0.0008,
      service: { coverageHours: 3, maxHours: 6, requiredShare: 0.8 }, minHubs: 1, maxHubs: intro ? 2 : 4, note: c.note,
    },
  };
  return { scenario, dropped };
}
