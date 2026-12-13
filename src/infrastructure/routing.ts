import type { LatLon, RouteSource } from '../domain/model';

/** Outcome of one directed route request. 'no-route' is an authoritative answer; 'failure' is a service problem. */
export type RouteResult =
  | { kind: 'ok'; geometry: LatLon[]; distanceKm: number; accessKm?: number; hours?: number }
  | { kind: 'no-route'; reason: string }
  | { kind: 'failure'; reason: string; rateLimited?: boolean };

export interface RoutingProvider {
  readonly id: string;
  readonly source?: RouteSource;
  /** Calculated in this browser: no request throttle or budget, and a failure stops planning. */
  readonly local?: boolean;
  /** False when a user-chosen straight line must not replace a "no route" answer. */
  readonly allowEstimate?: boolean;
  /** `speedKmh` is the vehicle's maximum speed; only the built-in network uses it. */
  route(from: LatLon, to: LatLon, signal: AbortSignal, speedKmh?: number): Promise<RouteResult>;
  /** One search from `from` to every destination (built-in network only); `geometry` false returns distance and time only. */
  routeMany?(from: LatLon, tos: readonly LatLon[], signal: AbortSignal, speedKmh: number, geometry: boolean): Promise<RouteResult[]>;
}

/** Public OSRM demo server: car profile, light non-commercial use only. See docs/REFERENCES.md. */
export const DEFAULT_OSRM_URL = 'https://router.project-osrm.org';
export const OSRM_TIMEOUT_MS = 8000;
const providerId = (base: string): string => `osrm:${base}:driving`;
/** Server and profile that answers come from; stored routes from any other are discarded. */
export const OSRM_PROVIDER_ID = providerId(DEFAULT_OSRM_URL);

/**
 * Permission to call the demo server from a public website is unresolved (docs/REFERENCES.md),
 * so live road routing runs only when the app is served from the user's own machine.
 */
export function roadRoutingAllowed(hostname: string | undefined = globalThis.location?.hostname): boolean {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
}
const MAX_GEOMETRY_POINTS = 20000;

type FetchFn = (url: string, init: { signal: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

function parseGeometry(coords: unknown): LatLon[] | null {
  if (!Array.isArray(coords) || coords.length < 2 || coords.length > MAX_GEOMETRY_POINTS) return null;
  const out: LatLon[] = [];
  for (const c of coords) {
    if (!Array.isArray(c) || typeof c[0] !== 'number' || typeof c[1] !== 'number') return null;
    const [lon, lat] = c as [number, number];
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
    out.push({ lat, lon });
  }
  return out;
}

/** Interprets an OSRM route response body. Exported for testing without network. */
export function parseOsrmBody(body: unknown): RouteResult {
  if (typeof body !== 'object' || body === null) return { kind: 'failure', reason: 'malformed response' };
  const b = body as { code?: unknown; routes?: unknown };
  if (b.code === 'NoRoute' || b.code === 'NoSegment') return { kind: 'no-route', reason: `service answered ${b.code}` };
  if (b.code !== 'Ok' || !Array.isArray(b.routes) || b.routes.length === 0) return { kind: 'failure', reason: 'malformed response' };
  const r = b.routes[0] as { distance?: unknown; geometry?: { coordinates?: unknown } };
  const geometry = parseGeometry(r.geometry?.coordinates);
  if (typeof r.distance !== 'number' || !Number.isFinite(r.distance) || r.distance < 0 || !geometry) {
    return { kind: 'failure', reason: 'malformed response' };
  }
  return { kind: 'ok', geometry, distanceKm: r.distance / 1000 };
}

export function createOsrmProvider(baseUrl: string = DEFAULT_OSRM_URL, fetchFn: FetchFn = (u, i) => fetch(u, i), timeoutMs = OSRM_TIMEOUT_MS): RoutingProvider {
  const base = baseUrl.replace(/\/+$/, '');
  return {
    id: providerId(base),
    source: 'osrm',
    async route(from, to, signal) {
      const url = `${base}/route/v1/driving/${from.lon},${from.lat};${to.lon},${to.lat}?overview=full&geometries=geojson&steps=false`;
      const ctl = new AbortController();
      const onAbort = (): void => ctl.abort();
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) ctl.abort();
      const timer = setTimeout(() => ctl.abort(), timeoutMs);
      try {
        const res = await fetchFn(url, { signal: ctl.signal });
        if (res.status === 429) return { kind: 'failure', reason: 'service rate limit (HTTP 429)', rateLimited: true };
        // OSRM reports NoRoute with HTTP 200 or 400 and a JSON body; try to read it for both.
        if (!res.ok && res.status !== 400) return { kind: 'failure', reason: `HTTP ${res.status}` };
        let body: unknown;
        try {
          body = await res.json();
        } catch {
          return { kind: 'failure', reason: res.ok ? 'malformed response' : `HTTP ${res.status}` };
        }
        return parseOsrmBody(body);
      } catch {
        if (signal.aborted) throw new DOMException('Planning cancelled', 'AbortError');
        return { kind: 'failure', reason: ctl.signal.aborted ? 'timeout' : 'network error' };
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
      }
    },
  };
}
