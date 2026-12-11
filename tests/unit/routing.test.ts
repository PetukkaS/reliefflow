import { describe, expect, it } from 'vitest';
import { newRouteCache, resolveLegs, runPlan, sitesNeedingRoutes, type PlanOptions } from '../../src/application/planner';
import { createOsrmProvider, parseOsrmBody, type RouteResult, type RoutingProvider } from '../../src/infrastructure/routing';
import { scenario, truck } from '../fixtures/helpers';
import { legKey, type LatLon, type Scenario } from '../../src/domain/model';

const ok = (km: number): RouteResult => ({ kind: 'ok', geometry: [{ lat: 0, lon: 0 }, { lat: 1, lon: 1 }], distanceKm: km });
const manySites = (n: number): Scenario => scenario({ sites: Array.from({ length: n }, (_, i) => ({ id: `s${String(i).padStart(2, '0')}`, name: 'x', location: { lat: 60 + (i + 1) / 100, lon: 25 + (i + 1) / 100 }, demand: [{ itemId: 'a', quantity: 1 }], priority: 2 })) });

function fake(results: (call: number, from: LatLon, to: LatLon) => RouteResult) {
  const calls: { from: LatLon; to: LatLon; at: number }[] = [];
  let clock = 0;
  const provider: RoutingProvider = { id: 'fake', route: async (from, to) => { calls.push({ from, to, at: clock }); return results(calls.length, from, to); } };
  const opts = (extra: Partial<PlanOptions> = {}): PlanOptions => ({
    provider, cache: newRouteCache(), signal: new AbortController().signal, now: () => clock, sleep: async (ms) => { clock += ms; }, ...extra });
  return { provider, calls, opts };
}

describe('OSRM response parsing', () => {
  it('parses a valid body into lon/lat-correct geometry and km', () => {
    const r = parseOsrmBody({ code: 'Ok', routes: [{ distance: 12345, geometry: { coordinates: [[25.1, 60.1], [25.2, 60.2]] } }] });
    expect(r).toEqual({ kind: 'ok', distanceKm: 12.345, geometry: [{ lat: 60.1, lon: 25.1 }, { lat: 60.2, lon: 25.2 }] });
  });
  it('distinguishes NoRoute from malformed', () => {
    expect(parseOsrmBody({ code: 'NoRoute' }).kind).toBe('no-route');
    expect(parseOsrmBody({ code: 'Ok', routes: [] }).kind).toBe('failure');
    expect(parseOsrmBody({ code: 'Ok', routes: [{ distance: 'x', geometry: { coordinates: [] } }] }).kind).toBe('failure');
    expect(parseOsrmBody({ code: 'Ok', routes: [{ distance: 1, geometry: { coordinates: [[999, 0], [1, 1]] } }] }).kind).toBe('failure');
    expect(parseOsrmBody(null).kind).toBe('failure');
  });
});

describe('OSRM provider (mocked fetch)', () => {
  const a = { lat: 60, lon: 25 };
  const b = { lat: 61, lon: 26 };
  it('requests longitude-first, directed URL', async () => {
    let url = '';
    const p = createOsrmProvider('https://example.test/', async (u) => { url = u; return { ok: true, status: 200, json: async () => ({ code: 'NoRoute' }) }; });
    await p.route(a, b, new AbortController().signal);
    expect(url).toContain('/route/v1/driving/25,60;26,61');
  });
  it('maps HTTP 429, 5xx, bad JSON and network errors to failures', async () => {
    const run = (f: () => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>) => createOsrmProvider('https://x.test', f).route(a, b, new AbortController().signal);
    expect(await run(async () => ({ ok: false, status: 429, json: async () => ({}) }))).toMatchObject({ kind: 'failure', rateLimited: true });
    expect(await run(async () => ({ ok: false, status: 503, json: async () => ({}) }))).toMatchObject({ kind: 'failure' });
    expect(await run(async () => ({ ok: true, status: 200, json: async () => { throw new Error('bad'); } }))).toMatchObject({ kind: 'failure' });
    expect(await run(async () => { throw new Error('net'); })).toMatchObject({ kind: 'failure', reason: 'network error' });
  });
  it('times out', async () => {
    const p = createOsrmProvider('https://x.test', (_u, i) => new Promise((_r, rej) => i.signal.addEventListener('abort', () => rej(new Error('aborted')))), 20);
    expect(await p.route(a, b, new AbortController().signal)).toMatchObject({ kind: 'failure', reason: 'timeout' });
  });
  it('propagates caller cancellation as AbortError', async () => {
    const ctl = new AbortController();
    const p = createOsrmProvider('https://x.test', (_u, i) => new Promise((_r, rej) => i.signal.addEventListener('abort', () => rej(new Error('aborted')))), 5000);
    const pending = p.route(a, b, ctl.signal);
    ctl.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('resolveLegs', () => {
  it('routes each directed leg once, serially, at most one start per second', async () => {
    const f = fake(() => ok(10));
    const { legs, stats } = await resolveLegs(manySites(3), f.opts());
    expect(f.calls).toHaveLength(6);
    expect(stats.requests).toBe(6);
    expect(legs.size).toBe(3);
    const gaps = f.calls.slice(1).map((c, i) => c.at - (f.calls[i] as { at: number }).at);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(1000);
    // outbound is depot->site and return is site->depot
    expect(f.calls[0]?.from).toEqual({ lat: 60, lon: 25 });
    expect(f.calls[1]?.to).toEqual({ lat: 60, lon: 25 });
  });
  it('caps requests at 20 and falls back to estimates beyond the cap', async () => {
    const f = fake(() => ok(10));
    const { stats, legs } = await resolveLegs(manySites(15), f.opts());
    expect(f.calls).toHaveLength(20);
    expect(stats.roadLegs).toBe(20);
    expect(stats.estimateLegs).toBe(10);
    expect(stats.notes[0]).toMatch(/budget/);
    expect([...legs.values()].some((l) => l.outbound.status === 'estimate')).toBe(true);
  });
  it('makes no requests in estimate-only mode or when no vehicle can carry anything', async () => {
    const f = fake(() => ok(1));
    await resolveLegs(manySites(3), f.opts({ provider: null }));
    await resolveLegs(scenario({ fleet: [truck('t', 0, 1000, 1, 1)] }), f.opts());
    expect(f.calls).toHaveLength(0);
    expect(sitesNeedingRoutes(scenario({ fleet: [truck('t', 0, 1000, 1, 1)] }))).toEqual([]);
  });
  it('uses the cache on a repeat plan (no new requests)', async () => {
    const f = fake(() => ok(10));
    const cache = newRouteCache();
    await resolveLegs(manySites(2), f.opts({ cache }));
    const before = f.calls.length;
    const { stats } = await resolveLegs(manySites(2), f.opts({ cache }));
    expect(f.calls.length).toBe(before);
    expect(stats.cacheHits).toBe(4);
  });
  it('stops after HTTP 429 and labels remaining legs as straight-line estimates', async () => {
    const f = fake((n) => (n === 1 ? ok(10) : { kind: 'failure', reason: 'service rate limit (HTTP 429)', rateLimited: true }));
    const { stats } = await resolveLegs(manySites(3), f.opts());
    expect(f.calls).toHaveLength(2);
    expect(stats.roadLegs).toBe(1);
    expect(stats.estimateLegs).toBe(5);
    expect(stats.notes[0]).toMatch(/rate limit/);
  });
  it('explicit NoRoute is unavailable, not estimated, unless the user opts in', async () => {
    const f = fake(() => ({ kind: 'no-route', reason: 'NoRoute' }));
    const a = await resolveLegs(manySites(1), f.opts());
    expect(a.legs.get(legKey('depot', 's00', 80))?.outbound.status).toBe('unavailable');
    const b = await resolveLegs(manySites(1), f.opts({ cache: newRouteCache(), unavailableAsEstimate: true }));
    expect(b.legs.get(legKey('depot', 's00', 80))?.outbound.status).toBe('estimate');
  });
  it('cancellation aborts planning', async () => {
    const ctl = new AbortController();
    const f = fake(() => { ctl.abort(); return ok(1); });
    await expect(resolveLegs(manySites(3), f.opts({ signal: ctl.signal }))).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('runPlan end to end with fake provider', () => {
  it('plans with road legs and marks provenance', async () => {
    const f = fake(() => ok(10));
    const { plan } = await runPlan(manySites(2), 7, f.opts());
    expect(plan.scenarioRevision).toBe(7);
    expect(plan.metrics.roadTrips).toBe(plan.trips.length);
  });
  it('estimate-only mode yields straight-line geodesic legs', async () => {
    const { plan, stats } = await runPlan(manySites(2), 1, { provider: null, cache: newRouteCache(), signal: new AbortController().signal });
    expect(stats.requests).toBe(0);
    expect(plan.metrics.estimatedTrips).toBe(plan.trips.length);
    expect(plan.trips[0]?.outboundLeg.status).toBe('estimate');
  });
});

