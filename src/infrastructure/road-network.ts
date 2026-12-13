import { accessHours, SPEED_RANGE, GRAPH_MAX_BYTES, matchClosures, matchConditions, parseRoadGraph, route, routesFrom, snap, type ConditionPoint, type GraphRoute, type RoadGraph, type RoadGraphMeta, type RoadState } from '../domain/road-graph';
import type { LatLon } from '../domain/model';
import type { RouteResult, RoutingProvider } from './routing';

/**
 * The built-in road network: a static OpenStreetMap-derived file from the same origin, searched in a
 * Web Worker. Nothing is sent to any service.
 */
export const GRAPH_FILE = 'data/road-graph-southeast-finland.json';
const LOAD_TIMEOUT_MS = 30000;
const CALL_TIMEOUT_MS = 45000;

export interface ClosureShape { lines: LatLon[][]; name: string; bridge: boolean }
/** Road sections a condition slows, each with the directions affected (forward = along the drawn line). */
export interface ConditionShape { name: string; bridge: boolean; parts: { line: LatLon[]; forward: boolean; backward: boolean }[] }
export interface AccessField { /** Driving hours to each road, in the order of `shapes`; null = unreachable or closed. */ hours: (number | null)[] }

/** What changes the network: closure points and conditions. Both are matched to roads inside the worker. */
export interface NetworkChanges { closures: LatLon[]; conditions: ConditionPoint[] }

export type NetworkRequest =
  | { op: 'meta' }
  | ({ op: 'route'; from: LatLon; to: LatLon; speedKmh: number } & NetworkChanges)
  | ({ op: 'routes'; from: LatLon; tos: LatLon[]; speedKmh: number; geometry: boolean } & NetworkChanges)
  | { op: 'closures'; closures: LatLon[] }
  | { op: 'conditions'; conditions: ConditionPoint[] }
  | { op: 'locate'; point: LatLon; withinM: number }
  | { op: 'shapes' }
  | ({ op: 'access'; from: LatLon; speedKmh: number } & NetworkChanges);

/** `bearingDeg` = heading of the road's own direction at the point; `oneway` roads offer only that direction. */
export interface Located { point: LatLon; name: string; bridge: boolean; offM: number; oneway: boolean; bearingDeg: number; speedKmh: number }

interface Answers {
  meta: RoadGraphMeta; route: GraphRoute; routes: GraphRoute[]; closures: ClosureShape[]; conditions: ConditionShape[]; locate: Located | null; shapes: LatLon[][]; access: AccessField | null;
}

/** Closures and conditions as the routing sees them. */
export function roadState(graph: RoadGraph, changes: NetworkChanges): RoadState {
  // one plan sends many requests with the same changes: matching them scans every edge, so keep the last result
  const key = JSON.stringify([changes.closures, changes.conditions]);
  if (lastState && lastState.graph === graph && lastState.key === key) return lastState.state;
  const state = { blocked: matchClosures(graph, changes.closures).blocked, factors: matchConditions(graph, changes.conditions).factors };
  lastState = { graph, key, state };
  return state;
}
let lastState: { graph: RoadGraph; key: string; state: RoadState } | null = null;

/** Upper bound for one-to-many requests (sites plus hubs, with room to spare). */
const MAX_DESTINATIONS = 200;
const validSpeed = (v: number): number => {
  if (!(v >= SPEED_RANGE.min && v <= SPEED_RANGE.max)) throw new Error(`Vehicle speed must be ${SPEED_RANGE.min} to ${SPEED_RANGE.max} km/h.`);
  return v;
};

/** Pure request handling, shared by the worker and the tests. */
export function answer(graph: RoadGraph, req: NetworkRequest): Answers[NetworkRequest['op']] {
  switch (req.op) {
    case 'meta': return graph.meta;
    case 'route': return route(graph, req.from, req.to, validSpeed(req.speedKmh), roadState(graph, req));
    case 'routes': {
      if (req.tos.length > MAX_DESTINATIONS) throw new Error('Too many destinations in one request');
      return routesFrom(graph, req.from, req.tos, validSpeed(req.speedKmh), roadState(graph, req), req.geometry);
    }
    case 'closures': return matchClosures(graph, req.closures).matches.map((m) => ({ name: m.name, bridge: m.bridge, lines: m.edges.map((i) => graph.edges[i]?.line ?? []) }));
    case 'conditions': return matchConditions(graph, req.conditions).matches.map((m) => ({
      name: m.name, bridge: m.bridge, parts: m.edges.map((x) => ({ line: graph.edges[x.edge]?.line ?? [], forward: x.forward, backward: x.backward })),
    }));
    case 'locate': {
      const s = snap(graph, req.point);
      const edge = s && s.accessM <= req.withinM ? graph.edges[s.edge] : undefined;
      return s && edge ? { point: s.point, name: edge.name, bridge: edge.bridge, offM: s.accessM, oneway: edge.oneway, bearingDeg: s.bearing, speedKmh: edge.speedKmh } : null;
    }
    case 'shapes': return graph.edges.map((e) => e.line);
    case 'access': {
      const hours = accessHours(graph, req.from, validSpeed(req.speedKmh), roadState(graph, req));
      return hours && { hours: hours.map((x) => (Number.isFinite(x) ? x : null)) };
    }
  }
}

export async function loadGraph(url: string): Promise<RoadGraph> {
  const res = await fetch(url, { signal: AbortSignal.timeout(LOAD_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`road data HTTP ${res.status}`);
  const text = await res.text();
  if (text.length > GRAPH_MAX_BYTES) throw new Error('road data file is too large');
  return parseRoadGraph(JSON.parse(text));
}

export type NetworkCall = <T extends NetworkRequest>(req: T) => Promise<Answers[T['op']]>;

export interface WorkerMessage { id: number; url: string; req: NetworkRequest }
export type WorkerReply = { id: number; ok: true; value: unknown } | { id: number; ok: false; error: string };

/** Starts the worker on first use. A crashed or silent worker fails the waiting calls and is replaced. */
export function workerCall(start: () => Worker, url: () => string): NetworkCall {
  let worker: Worker | null = null;
  let next = 0;
  const waiting = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  const drop = (reason: string): void => {
    worker?.terminate();
    worker = null;
    for (const w of waiting.values()) { clearTimeout(w.timer); w.reject(new Error(reason)); }
    waiting.clear();
  };
  return <T extends NetworkRequest>(req: T) => new Promise<Answers[T['op']]>((resolve, reject) => {
    if (!worker) {
      worker = start();
      worker.onmessage = (e: MessageEvent<WorkerReply>) => {
        const w = waiting.get(e.data.id);
        if (!w) return;
        waiting.delete(e.data.id);
        clearTimeout(w.timer);
        if (e.data.ok) w.resolve(e.data.value);
        else w.reject(new Error(e.data.error));
      };
      worker.onerror = () => drop('road network worker failed');
    }
    const id = ++next;
    const timer = setTimeout(() => drop('road network did not answer in time'), CALL_TIMEOUT_MS);
    waiting.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
    worker.postMessage({ id, url: url(), req } satisfies WorkerMessage);
  });
}

const at = (p: LatLon): string => `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`;
const hash = (closures: readonly LatLon[], conditions: readonly ConditionPoint[]): string =>
  [...closures.map(at).sort(), '|', ...conditions.map((c) => `${at(c.location)}x${c.factor}@${c.bearingDeg ?? 'both'}`).sort()].join(';');

/** The road network as a routing provider, with the given road closure points and conditions applied. */
export function createRoadNetworkProvider(call: NetworkCall, closures: readonly LatLon[], conditions: readonly ConditionPoint[] = []): RoutingProvider {
  return {
    id: `graph:${hash(closures, conditions)}`,
    source: 'graph',
    local: true,
    // a straight line must never stand in for a detour around a closure
    allowEstimate: closures.length === 0,
    async route(from, to, signal, speedKmh): Promise<RouteResult> {
      if (signal.aborted) throw new DOMException('Planning cancelled', 'AbortError');
      if (speedKmh === undefined) return { kind: 'failure', reason: 'no vehicle speed given for the road network' };
      try {
        const r = await call({ op: 'route', from, to, speedKmh, closures: [...closures], conditions: [...conditions] });
        return r.kind === 'ok' ? { kind: 'ok', geometry: r.geometry, distanceKm: r.distanceKm, accessKm: r.accessKm, hours: r.hours } : r;
      } catch (e) {
        return { kind: 'failure', reason: e instanceof Error ? e.message : 'road network error' };
      }
    },
    async routeMany(from, tos, signal, speedKmh, geometry): Promise<RouteResult[]> {
      if (signal.aborted) throw new DOMException('Planning cancelled', 'AbortError');
      if (speedKmh === undefined) return tos.map(() => ({ kind: 'failure', reason: 'no vehicle speed given for the road network' }) as RouteResult);
      try {
        const rs = await call({ op: 'routes', from, tos: [...tos], speedKmh, geometry, closures: [...closures], conditions: [...conditions] });
        return rs.map((r) => (r.kind === 'ok' ? { kind: 'ok', geometry: r.geometry, distanceKm: r.distanceKm, accessKm: r.accessKm, hours: r.hours } : r) as RouteResult);
      } catch (e) {
        return tos.map(() => ({ kind: 'failure', reason: e instanceof Error ? e.message : 'road network error' }) as RouteResult);
      }
    },
  };
}
