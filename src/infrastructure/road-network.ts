import { accessDistances, GRAPH_MAX_BYTES, matchClosures, parseRoadGraph, route, snap, type GraphRoute, type RoadGraph, type RoadGraphMeta } from '../domain/road-graph';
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
export interface AccessField { /** Driving km to each road, in the order of `shapes`; null = unreachable or closed. */ km: (number | null)[] }

export type NetworkRequest =
  | { op: 'meta' }
  | { op: 'route'; from: LatLon; to: LatLon; closures: LatLon[] }
  | { op: 'closures'; closures: LatLon[] }
  | { op: 'locate'; point: LatLon; withinM: number }
  | { op: 'shapes' }
  | { op: 'access'; from: LatLon; closures: LatLon[] };

export interface Located { point: LatLon; name: string; bridge: boolean; offM: number }

interface Answers {
  meta: RoadGraphMeta; route: GraphRoute; closures: ClosureShape[]; locate: Located | null; shapes: LatLon[][]; access: AccessField | null;
}

/** Pure request handling, shared by the worker and the tests. */
export function answer(graph: RoadGraph, req: NetworkRequest): Answers[NetworkRequest['op']] {
  switch (req.op) {
    case 'meta': return graph.meta;
    case 'route': return route(graph, req.from, req.to, matchClosures(graph, req.closures).blocked);
    case 'closures': return matchClosures(graph, req.closures).matches.map((m) => ({ name: m.name, bridge: m.bridge, lines: m.edges.map((i) => graph.edges[i]?.line ?? []) }));
    case 'locate': {
      const s = snap(graph, req.point);
      const edge = s && s.accessM <= req.withinM ? graph.edges[s.edge] : undefined;
      return s && edge ? { point: s.point, name: edge.name, bridge: edge.bridge, offM: s.accessM } : null;
    }
    case 'shapes': return graph.edges.map((e) => e.line);
    case 'access': {
      const km = accessDistances(graph, req.from, matchClosures(graph, req.closures).blocked);
      return km && { km: km.map((x) => (Number.isFinite(x) ? x : null)) };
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

const hash = (points: readonly LatLon[]): string => points.map((p) => `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`).sort().join(';');

/** The road network as a routing provider, with the given road closure points applied. */
export function createRoadNetworkProvider(call: NetworkCall, closures: readonly LatLon[]): RoutingProvider {
  return {
    id: `graph:${hash(closures)}`,
    source: 'graph',
    local: true,
    // a straight line must never stand in for a detour around a closure
    allowEstimate: closures.length === 0,
    async route(from, to, signal): Promise<RouteResult> {
      if (signal.aborted) throw new DOMException('Planning cancelled', 'AbortError');
      try {
        const r = await call({ op: 'route', from, to, closures: [...closures] });
        return r.kind === 'ok' ? { kind: 'ok', geometry: r.geometry, distanceKm: r.distanceKm, accessKm: r.accessKm } : r;
      } catch (e) {
        return { kind: 'failure', reason: e instanceof Error ? e.message : 'road network error' };
      }
    },
  };
}
