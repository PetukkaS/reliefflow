import { haversineKm } from './geo';
import type { LatLon } from './model';
import { matchClosures, routesFrom, type RoadGraph, type RoadState } from './road-graph';

/** A road section or bridge a plan relies on, as a candidate for failure (SPEC 5.14). */
export interface Link { id: string; name: string; bridge: boolean; location: LatLon; /** Route geometries (distinct legs) that use it. */ uses: number; lengthKm: number }

const segKey = (a: LatLon, b: LatLon): string => `${a.lat},${a.lon}|${b.lat},${b.lon}`;
const MIN_SECTION_M = 30;
const BRIDGE_MERGE_KM = 0.3;

const pointAt = (line: readonly LatLon[], cum: readonly number[], metres: number): LatLon => {
  for (let i = 1; i < line.length; i++) {
    const end = cum[i] as number;
    if (end >= metres) {
      const start = cum[i - 1] as number;
      const t = end > start ? (metres - start) / (end - start) : 0;
      const a = line[i - 1] as LatLon;
      const b = line[i] as LatLon;
      return { lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t };
    }
  }
  return line[line.length - 1] as LatLon;
};

/**
 * Candidate links along route geometries: every bridge the routes cross (carriageways merged when they are close)
 * and road sections thinned to roughly one per `sectionKm`, most used first. Deterministic for the same inputs.
 */
export function exposureLinks(graph: RoadGraph, geometries: readonly (readonly LatLon[])[], sectionKm: number, max: number): Link[] {
  const wanted = new Map<string, number>();
  const seen = new Set<string>();
  for (const g of geometries) {
    if (g.length < 2) continue;
    const id = `${segKey(g[0] as LatLon, g[1] as LatLon)}~${g.length}~${segKey(g[g.length - 2] as LatLon, g[g.length - 1] as LatLon)}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const mine = new Set<string>();
    for (let i = 1; i < g.length; i++) mine.add(segKey(g[i - 1] as LatLon, g[i] as LatLon));
    for (const k of mine) wanted.set(k, (wanted.get(k) ?? 0) + 1);
  }
  const used = new Map<number, number>();
  graph.edges.forEach((e, i) => {
    let uses = 0;
    for (let j = 1; j < e.line.length; j++) uses = Math.max(uses, wanted.get(segKey(e.line[j - 1] as LatLon, e.line[j] as LatLon)) ?? 0, wanted.get(segKey(e.line[j] as LatLon, e.line[j - 1] as LatLon)) ?? 0);
    if (uses > 0) used.set(i, uses);
  });
  const order = [...used.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  const links: Link[] = [];
  const make = (index: number, uses: number): Link => {
    const e = graph.edges[index] as RoadGraph['edges'][number];
    return { id: `e${index}`, name: e.name, bridge: e.bridge, location: pointAt(e.line, e.cum, e.metres / 2), uses, lengthKm: e.metres / 1000 };
  };
  for (const [i, uses] of order) {
    if (!(graph.edges[i] as RoadGraph['edges'][number]).bridge) continue;
    const l = make(i, uses);
    if (!links.some((x) => x.bridge && haversineKm(x.location, l.location) < BRIDGE_MERGE_KM)) links.push(l);
  }
  const cell = Math.max(0.5, sectionKm * 0.5);
  const grid = new Map<string, LatLon[]>();
  const cellOf = (p: LatLon): [number, number] => [Math.floor((p.lat * 111) / cell), Math.floor((p.lon * 111 * Math.cos((p.lat * Math.PI) / 180)) / cell)];
  for (const [i, uses] of order) {
    const e = graph.edges[i] as RoadGraph['edges'][number];
    if (e.bridge || e.metres < MIN_SECTION_M) continue;
    const l = make(i, uses);
    const [cy, cx] = cellOf(l.location);
    let clash = false;
    for (let dy = -1; dy <= 1 && !clash; dy++) for (let dx = -1; dx <= 1 && !clash; dx++) clash = (grid.get(`${cy + dy},${cx + dx}`) ?? []).some((p) => haversineKm(p, l.location) < cell);
    if (clash) continue;
    grid.set(`${cy},${cx}`, [...(grid.get(`${cy},${cx}`) ?? []), l.location]);
    links.push(l);
  }
  // a closure point must really cut the section it stands for
  const checked = links.filter((l) => matchClosures(graph, [l.location]).matches[0]?.edges.includes(Number(l.id.slice(1))));
  return checked.sort((a, b) => b.uses - a.uses || (a.id < b.id ? -1 : 1)).slice(0, max).sort((a, b) => (a.id < b.id ? -1 : 1));
}

export interface ScreenInput { origins: LatLon[]; sites: { id: string; location: LatLon; units: number }[]; speedKmh: number }
export interface Screening { linkId: string; /** Unit-weighted increase of the best origin's driving time (hours). */ delayUnitHours: number; cutOff: string[]; cutOffUnits: number }

/** Cheap first look: close one link, search from the origins, compare each site's best driving time with the open network. */
export function screenLinks(graph: RoadGraph, input: ScreenInput, links: readonly Link[]): Screening[] {
  const best = (state: RoadState): (number | null)[] => {
    const tos = input.sites.map((s) => s.location);
    const per = input.origins.map((o) => routesFrom(graph, o, tos, input.speedKmh, state, false));
    return input.sites.map((_, i) => per.reduce<number | null>((m, r) => { const x = r[i]; return x && x.kind === 'ok' && (m === null || x.hours < m) ? x.hours : m; }, null));
  };
  const open = best({ blocked: new Map(), factors: new Map() });
  return links.map((l) => {
    const state: RoadState = { blocked: matchClosures(graph, [l.location]).blocked, factors: new Map() };
    const now = best(state);
    let delay = 0;
    const cut: string[] = [];
    let cutUnits = 0;
    input.sites.forEach((s, i) => {
      const a = open[i] ?? null;
      const b = now[i] ?? null;
      if (a === null) return;
      if (b === null) { cut.push(s.id); cutUnits += s.units; } else delay += Math.max(0, b - a) * s.units;
    });
    return { linkId: l.id, delayUnitHours: delay, cutOff: cut, cutOffUnits: cutUnits };
  });
}
