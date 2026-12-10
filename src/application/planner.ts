import { estimateLeg } from '../domain/geo';
import { unitMisfit } from '../domain/load-planner';
import { PlanningError, type LatLon, type LegMap, type Plan, type RouteLeg, type Scenario, type SiteLegs } from '../domain/model';
import { planScenario } from '../domain/scheduler';
import type { RouteResult, RoutingProvider } from '../infrastructure/routing';

export const MAX_ROUTE_REQUESTS = 20;
export const MIN_REQUEST_INTERVAL_MS = 1000;
const CACHE_LIMIT = 200;

export interface RouteCache { entries: Map<string, RouteResult> }
export const newRouteCache = (): RouteCache => ({ entries: new Map() });

export interface PlanOptions {
  provider: RoutingProvider | null; // null = estimate-only, no requests
  cache: RouteCache;
  signal: AbortSignal;
  unavailableAsEstimate?: boolean;
  maxRequests?: number;
  minIntervalMs?: number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  now?: () => number;
  onProgress?: (done: number, total: number) => void;
  /** Resolve every site, not only those a current vehicle can serve (comparison and sensitivity). */
  allSites?: boolean;
}
export interface RoutingStats { requests: number; cacheHits: number; roadLegs: number; estimateLegs: number; unavailableLegs: number; notes: string[] }
export interface PlanOutcome { plan: Plan; stats: RoutingStats; legs: LegMap }

const key = (p: RoutingProvider, a: LatLon, b: LatLon): string => `${p.id}|${a.lat.toFixed(6)},${a.lon.toFixed(6)}>${b.lat.toFixed(6)},${b.lon.toFixed(6)}`;

export function defaultSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new DOMException('Planning cancelled', 'AbortError'));
    const t = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = (): void => { clearTimeout(t); reject(new DOMException('Planning cancelled', 'AbortError')); };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

/** Sites with at least one demand unit that some active vehicle type can physically carry. */
export function sitesNeedingRoutes(s: Scenario): string[] {
  const active = s.fleet.filter((v) => v.count > 0);
  const items = new Map(s.catalogue.map((i) => [i.id, i]));
  return s.sites
    .filter((site) => site.demand.some((d) => {
      const item = items.get(d.itemId);
      return d.quantity > 0 && item !== undefined && active.some((v) => unitMisfit(item, v) === null);
    }))
    .map((x) => x.id)
    .sort();
}

/** Resolves directed legs once per site: serial, throttled, cached, deduplicated, request-capped. */
export async function resolveLegs(scenario: Scenario, opts: PlanOptions): Promise<{ legs: Map<string, SiteLegs>; stats: RoutingStats }> {
  const depot = scenario.depot;
  const stats: RoutingStats = { requests: 0, cacheHits: 0, roadLegs: 0, estimateLegs: 0, unavailableLegs: 0, notes: [] };
  const legs = new Map<string, SiteLegs>();
  if (!depot) return { legs, stats };
  const sleep = opts.sleep ?? defaultSleep;
  const now = opts.now ?? ((): number => Date.now());
  const max = opts.maxRequests ?? MAX_ROUTE_REQUESTS;
  const interval = opts.minIntervalMs ?? MIN_REQUEST_INTERVAL_MS;
  const ids = opts.allSites ? scenario.sites.map((x) => x.id).sort() : sitesNeedingRoutes(scenario);
  const total = ids.length * 2;
  let done = 0;
  let lastStart = -Infinity;
  let halted: string | null = null;
  let failures = 0;
  const inflight = new Map<string, Promise<RouteResult>>();

  const leg = async (from: LatLon, to: LatLon): Promise<RouteLeg> => {
    let result: RouteResult | null = null;
    const p = opts.provider;
    if (p?.local) {
      result = await p.route(from, to, opts.signal);
      // never plan a road scenario on straight lines because the road data failed to load
      if (result.kind === 'failure') throw new PlanningError(`The road network could not be used (${result.reason}). Try again, or choose estimate-only.`);
    } else if (p) {
      const k = key(p, from, to);
      const cached = opts.cache.entries.get(k);
      if (cached) { result = cached; stats.cacheHits++; }
      else if (halted) { /* routing stopped: fall back to estimate below */ }
      else if (inflight.has(k)) result = await (inflight.get(k) as Promise<RouteResult>);
      else if (stats.requests >= max) halted = 'request budget exhausted';
      else {
        const wait = lastStart + interval - now();
        if (wait > 0) await sleep(wait, opts.signal);
        if (opts.signal.aborted) throw new DOMException('Planning cancelled', 'AbortError');
        lastStart = now();
        stats.requests++;
        const pending = p.route(from, to, opts.signal);
        inflight.set(k, pending);
        try { result = await pending; } finally { inflight.delete(k); }
        if (result.kind === 'failure') {
          failures++;
          if (result.rateLimited || failures >= 3) halted = result.rateLimited ? 'service rate limit' : 'repeated service failures';
        } else {
          failures = 0;
          if (opts.cache.entries.size >= CACHE_LIMIT) opts.cache.entries.clear();
          opts.cache.entries.set(k, result);
        }
      }
    }
    done++;
    opts.onProgress?.(done, total);
    if (opts.signal.aborted) throw new DOMException('Planning cancelled', 'AbortError');
    const source = p?.source ?? 'osrm';
    if (result?.kind === 'ok') {
      stats.roadLegs++;
      return { status: 'road', geometry: result.geometry, distanceKm: result.distanceKm, source, ...(result.accessKm === undefined ? {} : { accessKm: result.accessKm }) };
    }
    if (result?.kind === 'no-route' && !(opts.unavailableAsEstimate && p?.allowEstimate !== false)) { stats.unavailableLegs++; return { status: 'unavailable', source, reason: result.reason }; }
    stats.estimateLegs++;
    const reason = !p ? 'estimate-only mode'
      : result?.kind === 'no-route' ? 'no road route; hypothetical straight line chosen by user'
      : result?.kind === 'failure' ? `routing service failed (${result.reason}); straight line used`
      : `${halted ?? 'routing unavailable'}; straight line used`;
    const estimate = estimateLeg(from, to, reason);
    return result?.kind === 'no-route' && estimate.status === 'estimate' ? { ...estimate, noRoute: true } : estimate;
  };

  for (const id of ids) {
    const site = scenario.sites.find((x) => x.id === id) as Scenario['sites'][number];
    const outbound = await leg(depot.location, site.location);
    const inbound = await leg(site.location, depot.location);
    legs.set(id, { outbound, inbound });
  }
  if (halted) stats.notes.push(`Routing stopped early: ${halted}. Remaining legs are straight-line estimates.`);
  return { legs, stats };
}

export async function runPlan(scenario: Scenario, revision: number, opts: PlanOptions): Promise<PlanOutcome> {
  const { legs, stats } = await resolveLegs(scenario, opts);
  const plan = planScenario(scenario, legs as LegMap, revision);
  return { plan, stats, legs };
}
