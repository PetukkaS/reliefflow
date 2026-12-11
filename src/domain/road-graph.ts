import { haversineKm } from './geo';
import type { LatLon } from './model';

/**
 * Pure routing over a compact passenger-car road graph (built by tools/build_road_graph.py).
 * Routes are the quickest by travel time: edge time = length / (min(road speed, vehicle maximum) x condition
 * factor). Closures remove roads and conditions only scale speeds down, so neither can make a route faster.
 * No turn restrictions and no vehicle size or weight limits: this is not truck routing.
 */

/** Largest gap between a site or depot and the nearest road in the graph before it counts as unreachable. */
export const MAX_ACCESS_M = 2000;
/** A closure point must be this close to a road to close it. */
export const CLOSURE_MATCH_M = 100;
/** Same-named carriageways within this distance of a closure point close together (dual carriageways). */
export const CLOSURE_PARALLEL_M = 60;

const LIMITS = { bytes: 14 * 1024 * 1024, nodes: 300_000, edges: 400_000, points: 2_000_000, names: 100_000 } as const;
/** Accepted road speeds in km/h. */
export const SPEED_RANGE = { min: 5, max: 140 } as const;
/** Allowed condition factors (a share of the normal speed). */
export const FACTOR_RANGE = { min: 0.05, max: 1 } as const;
export const GRAPH_MAX_BYTES = LIMITS.bytes;

export interface RoadGraphMeta {
  region: string; source: string; extractMd5: string; snapshot: string; attribution: string; licence: string; profile: string;
  /** south, west, north, east */
  bbox: [number, number, number, number];
}

export interface RoadEdge {
  from: number; to: number; metres: number; oneway: boolean; bridge: boolean; name: string;
  /** Speed on this road in km/h, from OSM maxspeed or a default for the road class (format 2). */
  speedKmh: number;
  /** Full polyline from `from` to `to`, with cumulative metres scaled to `metres`. */
  line: LatLon[]; cum: number[];
}

export interface RoadGraph {
  meta: RoadGraphMeta;
  nodes: LatLon[];
  edges: RoadEdge[];
  /** Edge indexes touching each node. */
  adjacent: number[][];
}

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const bad = (why: string): never => { throw new Error(`Invalid road graph: ${why}`); };
const int = (x: unknown): number => (typeof x === 'number' && Number.isInteger(x) ? x : bad('expected a whole number'));

/** Validates the downloaded file before anything uses it. */
export function parseRoadGraph(data: unknown): RoadGraph {
  if (!isRecord(data) || data.format !== 2) return bad('unknown format (expected format 2)');
  const { meta, names, nodes: flat, edges: raw } = data;
  if (!isRecord(meta) || !Array.isArray(names) || !Array.isArray(flat) || !Array.isArray(raw)) return bad('missing sections');
  for (const k of ['region', 'source', 'extractMd5', 'snapshot', 'attribution', 'licence', 'profile']) if (typeof meta[k] !== 'string') bad(`meta.${k}`);
  if (!Array.isArray(meta.bbox) || meta.bbox.length !== 4 || !meta.bbox.every((x) => typeof x === 'number')) bad('meta.bbox');
  if (names.length > LIMITS.names || !names.every((x) => typeof x === 'string')) bad('names');
  if (flat.length % 2 !== 0 || flat.length / 2 > LIMITS.nodes || raw.length > LIMITS.edges) bad('too large');

  const point = (lat: number, lon: number): LatLon => {
    if (Math.abs(lat) > 9_000_000 || Math.abs(lon) > 18_000_000) return bad('coordinate out of range');
    return { lat: lat / 1e5, lon: lon / 1e5 };
  };
  const nodes: LatLon[] = [];
  for (let i = 0; i < flat.length; i += 2) nodes.push(point(int(flat[i]), int(flat[i + 1])));
  const adjacent: number[][] = nodes.map(() => []);
  let points = 0;
  const edges = (raw as unknown[]).map((e, index): RoadEdge => {
    if (!Array.isArray(e) || e.length !== 7 || !Array.isArray(e[5]) || e[5].length % 2 !== 0) return bad('edge shape');
    const [from, to, metres, flags, nameIndex] = [0, 1, 2, 3, 4].map((i) => int(e[i])) as [number, number, number, number, number];
    const a = nodes[from];
    const b = nodes[to];
    const name = names[nameIndex] as string | undefined;
    const speedKmh = int(e[6]);
    if (!a || !b || name === undefined || metres <= 0 || speedKmh < SPEED_RANGE.min || speedKmh > SPEED_RANGE.max) return bad('edge values');
    const deltas = e[5] as unknown[];
    points += deltas.length / 2 + 2;
    if (points > LIMITS.points) return bad('too many points');
    const line = [a];
    let lat = Math.round(a.lat * 1e5);
    let lon = Math.round(a.lon * 1e5);
    for (let i = 0; i < deltas.length; i += 2) {
      lat += int(deltas[i]);
      lon += int(deltas[i + 1]);
      line.push(point(lat, lon));
    }
    line.push(b);
    // cumulative length of the (simplified) shape, scaled so the end equals the recorded road length
    const cum = [0];
    for (let i = 1; i < line.length; i++) cum.push((cum[i - 1] as number) + haversineKm(line[i - 1] as LatLon, line[i] as LatLon) * 1000);
    const shape = cum[cum.length - 1] as number;
    for (let i = 1; i < cum.length; i++) cum[i] = shape > 0 ? ((cum[i] as number) / shape) * metres : metres;
    adjacent[from]?.push(index);
    if (to !== from) adjacent[to]?.push(index);
    return { from, to, metres, oneway: (flags & 1) !== 0, bridge: (flags & 2) !== 0, name, speedKmh, line, cum };
  });
  return { meta: meta as unknown as RoadGraphMeta, nodes, edges, adjacent };
}

export const inBbox = (bbox: RoadGraphMeta['bbox'], p: LatLon): boolean => p.lat >= bbox[0] && p.lat <= bbox[2] && p.lon >= bbox[1] && p.lon <= bbox[3];

/** A position on one edge: `at` metres from its start; `bearing` = compass heading (degrees) of the edge's own direction there. */
export interface Snap { edge: number; at: number; point: LatLon; accessM: number; bearing: number }

function project(edge: RoadEdge, p: LatLon): Omit<Snap, 'edge'> {
  const kx = 111_320 * Math.cos((p.lat * Math.PI) / 180);
  const ky = 110_574;
  let best = { accessM: Infinity, at: 0, point: edge.line[0] as LatLon, bearing: 0 };
  for (let i = 1; i < edge.line.length; i++) {
    const a = edge.line[i - 1] as LatLon;
    const b = edge.line[i] as LatLon;
    const ax = (a.lon - p.lon) * kx;
    const ay = (a.lat - p.lat) * ky;
    const dx = (b.lon - a.lon) * kx;
    const dy = (b.lat - a.lat) * ky;
    const length2 = dx * dx + dy * dy;
    const t = length2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / length2)) : 0;
    const d = Math.hypot(ax + t * dx, ay + t * dy);
    if (d < best.accessM) {
      const start = edge.cum[i - 1] as number;
      best = {
        accessM: d, at: start + t * ((edge.cum[i] as number) - start), point: { lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t },
        bearing: (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360,
      };
    }
  }
  return best;
}

/** Projections onto every edge that could be within `limit` metres of p. */
function near(graph: RoadGraph, p: LatLon, limit: number): Snap[] {
  const dLat = limit / 110_000;
  const dLon = dLat / Math.max(0.01, Math.cos((p.lat * Math.PI) / 180));
  const found: Snap[] = [];
  for (let i = 0; i < graph.edges.length; i++) {
    const e = graph.edges[i] as RoadEdge;
    // cheap reject: no part of the edge can be farther from an end node than its length
    const a = graph.nodes[e.from] as LatLon;
    const reach = e.metres / 110_000;
    if (Math.abs(a.lat - p.lat) > dLat + reach || Math.abs(a.lon - p.lon) > dLon + reach / Math.cos((p.lat * Math.PI) / 180)) continue;
    const s = project(e, p);
    if (s.accessM <= limit) found.push({ edge: i, ...s });
  }
  return found;
}

const nearest = (list: readonly Snap[]): Snap | null => list.reduce<Snap | null>((best, s) => (!best || s.accessM < best.accessM ? s : best), null);

/** Nearest road position, or null when the closest road is farther than MAX_ACCESS_M. */
export const snap = (graph: RoadGraph, p: LatLon): Snap | null => nearest(near(graph, p, MAX_ACCESS_M));

/** Closed positions per edge (metres from its start). A route may not pass any of them. */
export type Blocked = ReadonlyMap<number, readonly number[]>;
export interface ClosureMatch {
  /** Edges cut by this closure point; empty when no road is close enough. */
  edges: number[];
  name: string;
  bridge: boolean;
}

export function matchClosures(graph: RoadGraph, points: readonly LatLon[]): { blocked: Blocked; matches: ClosureMatch[] } {
  const blocked = new Map<number, number[]>();
  const matches = points.map((p): ClosureMatch => {
    const candidates = near(graph, p, CLOSURE_MATCH_M);
    const first = nearest(candidates);
    if (!first) return { edges: [], name: '', bridge: false };
    const name = (graph.edges[first.edge] as RoadEdge).name;
    const hit = candidates.filter((s) => s.edge === first.edge || (name !== '' && s.accessM <= CLOSURE_PARALLEL_M && (graph.edges[s.edge] as RoadEdge).name === name));
    for (const s of hit) blocked.set(s.edge, [...(blocked.get(s.edge) ?? []), s.at]);
    return { edges: hit.map((s) => s.edge), name, bridge: hit.some((s) => (graph.edges[s.edge] as RoadEdge).bridge) };
  });
  return { blocked, matches };
}

/** Speed factors per edge and direction (1 = normal). `forward` runs from the edge's `from` node to its `to` node. */
export interface EdgeFactors { forward: number; backward: number }
export type Factors = ReadonlyMap<number, EdgeFactors>;

/** A road condition as the routing sees it. `bearingDeg` = compass heading of the affected direction; null = both. */
export interface ConditionPoint { location: LatLon; factor: number; bearingDeg: number | null }
export interface ConditionMatch {
  /** Edges the condition slows, with the directions it affects; empty when no road is close enough. */
  edges: { edge: number; forward: boolean; backward: boolean }[];
  name: string;
  bridge: boolean;
}

/** Smallest angle between two compass headings, 0 to 180. */
export const bearingGap = (a: number, b: number): number => {
  const d = Math.abs((((a - b) % 360) + 360) % 360);
  return d > 180 ? 360 - d : d;
};

/**
 * Matches conditions to roads like closures (nearest road section plus same-named carriageways beside it).
 * A one-direction condition affects, on each matched edge, the direction whose heading is within 90 degrees of its
 * own, so on a dual carriageway only the carriageway going that way. A one-way road offers only its own direction.
 * Where several conditions reach the same direction the lowest factor applies.
 */
export function matchConditions(graph: RoadGraph, items: readonly ConditionPoint[]): { factors: Factors; matches: ConditionMatch[] } {
  const factors = new Map<number, EdgeFactors>();
  const matches = items.map((item): ConditionMatch => {
    const candidates = near(graph, item.location, CLOSURE_MATCH_M);
    const first = nearest(candidates);
    if (!first) return { edges: [], name: '', bridge: false };
    const name = (graph.edges[first.edge] as RoadEdge).name;
    const hit = candidates.filter((s) => s.edge === first.edge || (name !== '' && s.accessM <= CLOSURE_PARALLEL_M && (graph.edges[s.edge] as RoadEdge).name === name));
    const edges: ConditionMatch['edges'] = [];
    for (const s of hit) {
      const e = graph.edges[s.edge] as RoadEdge;
      const aligned = item.bearingDeg === null || bearingGap(item.bearingDeg, s.bearing) <= 90;
      const forward = item.bearingDeg === null || aligned;
      const backward = !e.oneway && (item.bearingDeg === null || !aligned);
      if (!forward && !backward) continue;
      edges.push({ edge: s.edge, forward, backward });
      const f = factors.get(s.edge) ?? { forward: 1, backward: 1 };
      factors.set(s.edge, { forward: forward ? Math.min(f.forward, item.factor) : f.forward, backward: backward ? Math.min(f.backward, item.factor) : f.backward });
    }
    return { edges, name, bridge: hit.some((s) => (graph.edges[s.edge] as RoadEdge).bridge) };
  });
  return { factors, matches };
}

/** What changes the network from its open state: closed positions and slowed directions. */
export interface RoadState { blocked: Blocked; factors: Factors }
export const OPEN_ROADS: RoadState = { blocked: new Map(), factors: new Map() };

/** Hours to drive `metres` of an edge in one direction at a vehicle maximum of `vmax` km/h. */
function hoursOf(e: RoadEdge, index: number, forward: boolean, metres: number, vmax: number, state: RoadState): number {
  const f = state.factors.get(index);
  const factor = f ? (forward ? f.forward : f.backward) : 1;
  return metres / 1000 / (Math.min(e.speedKmh, vmax) * factor);
}

/** Binary min-heap of (cost, node) with node order as tie-break, so results are deterministic. */
class Heap {
  private readonly items: [number, number][] = [];
  private less(i: number, j: number): boolean {
    const a = this.items[i] as [number, number];
    const b = this.items[j] as [number, number];
    return a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);
  }
  private swap(i: number, j: number): void {
    const t = this.items[i] as [number, number];
    this.items[i] = this.items[j] as [number, number];
    this.items[j] = t;
  }
  push(cost: number, node: number): void {
    this.items.push([cost, node]);
    for (let i = this.items.length - 1; i > 0;) {
      const up = (i - 1) >> 1;
      if (!this.less(i, up)) break;
      this.swap(i, up);
      i = up;
    }
  }
  pop(): [number, number] | null {
    const top = this.items[0];
    if (!top) return null;
    const last = this.items.pop() as [number, number];
    if (this.items.length > 0) {
      this.items[0] = last;
      for (let i = 0; ;) {
        let next = i;
        for (const c of [2 * i + 1, 2 * i + 2]) if (c < this.items.length && this.less(c, next)) next = c;
        if (next === i) break;
        this.swap(i, next);
        i = next;
      }
    }
    return top;
  }
}

interface End { node: number; /** Position of that node on the edge, in metres from its start. */ pos: number; metres: number; hours: number }

/** Which ends of its edge a position can leave to (departing) or be reached from (arriving). */
function ends(edge: RoadEdge, index: number, s: Snap, state: RoadState, departing: boolean, vmax: number): End[] {
  const cuts = state.blocked.get(s.edge) ?? [];
  const out: End[] = [];
  const towardsStart = departing ? !edge.oneway : true;
  const towardsEnd = departing ? true : !edge.oneway;
  // the part of the edge between the position and `from`, then between the position and `to`;
  // leaving towards `from` or arriving from `to` is travel against the edge's own direction
  if (towardsStart && !cuts.some((c) => c <= s.at)) out.push({ node: edge.from, pos: 0, metres: s.at, hours: hoursOf(edge, index, !departing, s.at, vmax, state) });
  if (towardsEnd && !cuts.some((c) => c >= s.at)) out.push({ node: edge.to, pos: edge.metres, metres: edge.metres - s.at, hours: hoursOf(edge, index, departing, edge.metres - s.at, vmax, state) });
  return out;
}

interface Tree { hours: Float64Array; metres: Float64Array; via: Int32Array }

/** Quickest travel times from the seeds; `metres` is the length of the chosen route. */
function dijkstra(graph: RoadGraph, seeds: readonly End[], state: RoadState, vmax: number): Tree {
  const n = graph.nodes.length;
  const hours = new Float64Array(n).fill(Infinity);
  const metres = new Float64Array(n).fill(Infinity);
  const via = new Int32Array(n).fill(-1);
  const heap = new Heap();
  for (const s of seeds) {
    if (s.hours < (hours[s.node] as number)) { hours[s.node] = s.hours; metres[s.node] = s.metres; heap.push(s.hours, s.node); }
  }
  for (let item = heap.pop(); item; item = heap.pop()) {
    const [cost, node] = item;
    if (cost > (hours[node] as number)) continue;
    for (const i of graph.adjacent[node] as number[]) {
      const e = graph.edges[i] as RoadEdge;
      if (state.blocked.has(i) || (e.oneway && e.from !== node)) continue;
      const forward = e.from === node;
      const next = forward ? e.to : e.from;
      const total = cost + hoursOf(e, i, forward, e.metres, vmax, state);
      if (total < (hours[next] as number)) {
        hours[next] = total;
        metres[next] = (metres[node] as number) + e.metres;
        via[next] = i;
        heap.push(total, next);
      }
    }
  }
  return { hours, metres, via };
}

/** The part of an edge's polyline from `a` to `b` metres (reversed when a > b). */
function slice(edge: RoadEdge, a: number, b: number): LatLon[] {
  if (a > b) return slice(edge, b, a).reverse();
  const at = (m: number): LatLon => {
    let i = 1;
    while (i < edge.cum.length - 1 && (edge.cum[i] as number) < m) i++;
    const start = edge.cum[i - 1] as number;
    const span = (edge.cum[i] as number) - start;
    const t = span > 0 ? Math.max(0, Math.min(1, (m - start) / span)) : 0;
    const p = edge.line[i - 1] as LatLon;
    const q = edge.line[i] as LatLon;
    return { lat: p.lat + (q.lat - p.lat) * t, lon: p.lon + (q.lon - p.lon) * t };
  };
  return [at(a), ...edge.line.filter((_, i) => (edge.cum[i] as number) > a && (edge.cum[i] as number) < b), at(b)];
}

export type GraphRoute =
  | { kind: 'ok'; geometry: LatLon[]; distanceKm: number; /** Driving time at the vehicle maximum on the current road state. */ hours: number; accessKm: number }
  | { kind: 'no-route'; reason: string };

/**
 * Quickest route for a vehicle that drives at most `vmaxKmh`. Ties in time are broken by node order, so results
 * are deterministic. Unreachable places and closed-off roads give 'no-route'.
 */
export function route(graph: RoadGraph, from: LatLon, to: LatLon, vmaxKmh: number, state: RoadState = OPEN_ROADS): GraphRoute {
  return routesFrom(graph, from, [to], vmaxKmh, state, true)[0] as GraphRoute;
}

/**
 * Routes from one origin to many destinations with a single search (the search tree does not depend on the destination).
 * `geometry` false leaves the geometry empty: planning needs only distance and time, and playback fetches the few legs it uses.
 */
export function routesFrom(graph: RoadGraph, from: LatLon, tos: readonly LatLon[], vmaxKmh: number, state: RoadState = OPEN_ROADS, geometry = true): GraphRoute[] {
  const a = snap(graph, from);
  const seeds = a ? ends(graph.edges[a.edge] as RoadEdge, a.edge, a, state, true, vmaxKmh) : [];
  const tree = a ? dijkstra(graph, seeds, state, vmaxKmh) : null;
  return tos.map((to) => {
    if (!a || !tree) return { kind: 'no-route', reason: `no road in the dataset within ${MAX_ACCESS_M / 1000} km of the start` } as GraphRoute;
    return routeTo(graph, a, seeds, tree, to, vmaxKmh, state, geometry);
  });
}

function routeTo(graph: RoadGraph, a: Snap, seeds: readonly End[], tree: Tree, to: LatLon, vmaxKmh: number, state: RoadState, withGeometry: boolean): GraphRoute {
  const b = snap(graph, to);
  if (!b) return { kind: 'no-route', reason: `no road in the dataset within ${MAX_ACCESS_M / 1000} km of the destination` };
  const accessKm = (a.accessM + b.accessM) / 1000;
  const startEdge = graph.edges[a.edge] as RoadEdge;
  const endEdge = graph.edges[b.edge] as RoadEdge;

  let best: { hours: number; metres: number; end: End | null } | null = null;
  if (a.edge === b.edge && (!startEdge.oneway || b.at >= a.at)) {
    const lo = Math.min(a.at, b.at);
    const hi = Math.max(a.at, b.at);
    if (!(state.blocked.get(a.edge) ?? []).some((c) => c >= lo && c <= hi)) best = { hours: hoursOf(startEdge, a.edge, b.at >= a.at, hi - lo, vmaxKmh, state), metres: hi - lo, end: null };
  }
  for (const end of ends(endEdge, b.edge, b, state, false, vmaxKmh)) {
    const hours = (tree.hours[end.node] as number) + end.hours;
    if (Number.isFinite(hours) && (!best || hours < best.hours)) best = { hours, metres: (tree.metres[end.node] as number) + end.metres, end };
  }
  if (!best) return { kind: 'no-route', reason: state.blocked.size > 0 ? 'no car route avoiding the closed roads' : 'no car route in the road dataset' };

  if (!withGeometry) return { kind: 'ok', geometry: [], distanceKm: best.metres / 1000, hours: best.hours, accessKm };
  let geometry: LatLon[];
  if (best.end === null) geometry = slice(startEdge, a.at, b.at);
  else {
    // built backwards: destination part, then each tree edge, then the part leaving the start
    const path: LatLon[][] = [slice(endEdge, best.end.pos, b.at)];
    let node = best.end.node;
    for (let i = tree.via[node] as number; i >= 0; i = tree.via[node] as number) {
      const e = graph.edges[i] as RoadEdge;
      const forward = e.to === node;
      path.push(forward ? e.line : [...e.line].reverse());
      node = forward ? e.from : e.to;
    }
    const left = seeds.filter((x) => x.node === node).reduce((p, c) => (c.hours < p.hours ? c : p));
    path.push(slice(startEdge, a.at, left.pos));
    geometry = path.reverse().flat().filter((p, i, all) => i === 0 || p.lat !== (all[i - 1] as LatLon).lat || p.lon !== (all[i - 1] as LatLon).lon);
  }
  if (geometry.length < 2) geometry = [a.point, b.point];
  return { kind: 'ok', geometry, distanceKm: best.metres / 1000, hours: best.hours, accessKm };
}

/**
 * One-way driving time (hours, along the quickest routes) from `from` to the far end of every road at the vehicle
 * maximum `vmaxKmh`; Infinity where a road cannot be reached or is closed. Null when `from` is not near a road.
 */
export function accessHours(graph: RoadGraph, from: LatLon, vmaxKmh: number, state: RoadState = OPEN_ROADS): number[] | null {
  const a = snap(graph, from);
  if (!a) return null;
  const tree = dijkstra(graph, ends(graph.edges[a.edge] as RoadEdge, a.edge, a, state, true, vmaxKmh), state, vmaxKmh);
  return graph.edges.map((e, i) => {
    if (state.blocked.has(i)) return Infinity;
    const viaFrom = (tree.hours[e.from] as number) + hoursOf(e, i, true, e.metres, vmaxKmh, state);
    const viaTo = e.oneway ? Infinity : (tree.hours[e.to] as number) + hoursOf(e, i, false, e.metres, vmaxKmh, state);
    return Math.min(viaFrom, viaTo);
  });
}
