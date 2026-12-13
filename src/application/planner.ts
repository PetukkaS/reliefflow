import { estimateLeg } from '../domain/geo';
import { unitMisfit } from '../domain/load-planner';
import { distinctSpeeds, legKey, legPairs, PlanningError, usesRounds, type LatLon, type LegMap, type Plan, type RouteLeg, type Scenario, type SiteLegs } from '../domain/model';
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

/**
 * Resolves directed legs once per site (and, on the built-in network, once per distinct vehicle maximum speed,
 * because the quickest route and its time depend on it): serial, throttled, cached, deduplicated, request-capped.
 * Other providers give the same route to every speed, so they are asked once.
 */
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
  const speeds = distinctSpeeds(scenario, opts.allSites === true);
  const solves = opts.provider?.local ? speeds.length : Math.min(1, speeds.length);
  const homes = opts.allSites ? (scenario.hubs ?? []).map((x) => x.id) : [...new Set(scenario.fleet.filter((v) => v.count > 0 && v.home !== undefined).map((v) => v.home as string))].sort();
  const transferred = opts.allSites ? (scenario.hubs ?? []).map((x) => x.id) : [...new Set((scenario.transfers ?? []).map((t) => t.hubId))].sort();
  const pairs = legPairs(scenario, ids, homes, transferred, usesRounds(scenario));
  const total = pairs.length * 2 * solves;
  let done = 0;
  let lastStart = -Infinity;
  let halted: string | null = null;
  let failures = 0;
  const inflight = new Map<string, Promise<RouteResult>>();

  // built-in network: one search per origin and speed answers every destination (sites need no geometry between each other)
  const many = new Map<string, RouteResult>();
  const manyKey = (from: LatLon, to: LatLon, speedKmh: number): string => `${speedKmh}|${from.lat},${from.lon}>${to.lat},${to.lon}`;
  if (opts.provider?.local && opts.provider.routeMany) {
    const siteIds = new Set(scenario.sites.map((x) => x.id));
    for (const speed of speeds) {
      const groups = new Map<string, { from: LatLon; plain: Map<string, LatLon>; full: Map<string, LatLon> }>();
      const want = (from: LatLon, to: LatLon, lazy: boolean): void => {
        const k = `${from.lat},${from.lon}`;
        const g = groups.get(k) ?? { from, plain: new Map(), full: new Map() };
        groups.set(k, g);
        const dk = `${to.lat},${to.lon}`;
        if (lazy) { if (!g.full.has(dk)) g.plain.set(dk, to); } else { g.full.set(dk, to); g.plain.delete(dk); }
      };
      for (const pr of pairs) {
        const lazy = siteIds.has(pr.originId) && siteIds.has(pr.destId);
        want(pr.from, pr.to, lazy); want(pr.to, pr.from, lazy);
      }
      for (const g of [...groups.values()].sort((a, b) => a.from.lat - b.from.lat || a.from.lon - b.from.lon)) {
        for (const [tos, geometry] of [[[...g.full.values()], true], [[...g.plain.values()], false]] as const) {
          if (tos.length === 0) continue;
          const results = await opts.provider.routeMany(g.from, tos, opts.signal, speed, geometry);
          tos.forEach((to, i) => many.set(manyKey(g.from, to, speed), results[i] as RouteResult));
          if (opts.signal.aborted) throw new DOMException('Planning cancelled', 'AbortError');
        }
      }
    }
  }

  const leg = async (from: LatLon, to: LatLon, speedKmh: number, count: boolean): Promise<RouteLeg> => {
    let result: RouteResult | null = null;
    const p = opts.provider;
    if (p?.local) {
      result = many.get(manyKey(from, to, speedKmh)) ?? await p.route(from, to, opts.signal, speedKmh);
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
      if (count) stats.roadLegs++;
      return { status: 'road', geometry: result.geometry, distanceKm: result.distanceKm, source, ...(result.accessKm === undefined ? {} : { accessKm: result.accessKm }), ...(result.hours === undefined ? {} : { hours: result.hours }) };
    }
    if (result?.kind === 'no-route' && !(opts.unavailableAsEstimate && p?.allowEstimate !== false)) { if (count) stats.unavailableLegs++; return { status: 'unavailable', source, reason: result.reason }; }
    if (count) stats.estimateLegs++;
    const reason = !p ? 'estimate-only mode'
      : result?.kind === 'no-route' ? 'no road route; hypothetical straight line chosen by user'
      : result?.kind === 'failure' ? `routing service failed (${result.reason}); straight line used`
      : `${halted ?? 'routing unavailable'}; straight line used`;
    const estimate = estimateLeg(from, to, reason);
    return result?.kind === 'no-route' && estimate.status === 'estimate' ? { ...estimate, noRoute: true } : estimate;
  };

  for (const pair of pairs) {
    let shared: SiteLegs | null = null;
    for (const [n, speed] of speeds.entries()) {
      // one answer serves every speed unless the network itself must be asked per speed
      if (!opts.provider?.local && shared) { legs.set(legKey(pair.originId, pair.destId, speed), shared); continue; }
      const outbound = await leg(pair.from, pair.to, speed, n === 0);
      const inbound = await leg(pair.to, pair.from, speed, n === 0);
      shared = { outbound, inbound };
      legs.set(legKey(pair.originId, pair.destId, speed), shared);
    }
  }
  if (halted) stats.notes.push(`Routing stopped early: ${halted}. Remaining legs are straight-line estimates.`);
  return { legs, stats };
}

/**
 * Legs between two sites are planned without geometry (SPEC 5.13); the legs a plan actually drives are drawn from the
 * same network afterwards. Distance and time stay those the planner used.
 */
export async function fillGeometry(scenario: Scenario, plan: Plan, opts: PlanOptions): Promise<void> {
  const provider = opts.provider;
  if (!provider?.local) return;
  const places = new Map<string, LatLon>([...(scenario.depot ? [[scenario.depot.id, scenario.depot.location] as const] : []), ...(scenario.hubs ?? []).map((x) => [x.id, x.location] as const), ...scenario.sites.map((x) => [x.id, x.location] as const)]);
  const speeds = new Map(scenario.fleet.map((v) => [v.id, v.maxSpeedKmh]));
  const found = new Map<string, Promise<RouteResult>>();
  for (const t of plan.trips) {
    const leg = t.outboundLeg;
    if (t.round === undefined || leg.status !== 'road' || leg.geometry.length > 0) continue;
    const from = places.get(t.round.fromId);
    const to = places.get(t.siteId);
    const speed = speeds.get(t.vehicleInstanceId.split('#')[0] as string);
    if (!from || !to || speed === undefined) continue;
    const k = `${speed}|${t.round.fromId}>${t.siteId}`;
    if (!found.has(k)) found.set(k, provider.route(from, to, opts.signal, speed));
    const r = await (found.get(k) as Promise<RouteResult>);
    if (r.kind === 'ok') t.outboundLeg = { ...leg, geometry: r.geometry };
  }
}

export async function runPlan(scenario: Scenario, revision: number, opts: PlanOptions): Promise<PlanOutcome> {
  const { legs, stats } = await resolveLegs(scenario, opts);
  const plan = planScenario(scenario, legs as LegMap, revision);
  await fillGeometry(scenario, plan, opts);
  return { plan, stats, legs };
}
