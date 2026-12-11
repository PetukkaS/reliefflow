import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, exampleScenario } from '../../src/application/app';
import { KOTKA_BRIDGES, KOUVOLA_BRIDGES } from '../../src/application/case-study';
import { builtInLegs, ROAD_COVERAGE, roadClosurePoints } from '../../src/application/network';
import { newRouteCache, runPlan } from '../../src/application/planner';
import { overlayEntries } from '../../src/domain/analysis';
import { captureRoutes, compareScenarios, emptySnapshot, pairKey } from '../../src/domain/comparison';
import { haversineKm } from '../../src/domain/geo';
import type { Closure, LatLon, Scenario } from '../../src/domain/model';
import { buildPlayback, evaluate } from '../../src/domain/playback';
import { accessDistances, matchClosures, parseRoadGraph, route, type RoadGraph } from '../../src/domain/road-graph';
import { expandVehicles, planScenario } from '../../src/domain/scheduler';
import { parseScenarioText } from '../../src/domain/validation';
import { exportJson } from '../../src/infrastructure/persistence';
import { answer, createRoadNetworkProvider, type NetworkCall } from '../../src/infrastructure/road-network';
import { item, legsFor, scenario, truck } from '../fixtures/helpers';

const file = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
const real = parseRoadGraph(JSON.parse(file('../../public/data/road-graph-southeast-finland.json')));
const callFor = (graph: RoadGraph): NetworkCall => async (req) => answer(graph, req) as never;
const southeast = exampleScenario('southeast');
const closed = (s: Scenario, closures: readonly Closure[]): Scenario => ({ ...s, closures: [...closures] });
const planOn = async (s: Scenario, graph = real) =>
  runPlan(s, 1, { provider: createRoadNetworkProvider(callFor(graph), roadClosurePoints(s)), cache: newRouteCache(), signal: new AbortController().signal, unavailableAsEstimate: true });

afterEach(() => vi.unstubAllGlobals());

/**
 * A (60, 25) - B - C in a straight line (the B-C road is a bridge), a longer way B - D - C,
 * and a one-way road C -> E -> A.
 */
const P = { A: { lat: 60, lon: 25 }, B: { lat: 60, lon: 25.02 }, C: { lat: 60, lon: 25.04 }, D: { lat: 60.01, lon: 25.03 }, E: { lat: 59.98, lon: 25.02 } };
const ids = Object.keys(P) as (keyof typeof P)[];
const road = (a: keyof typeof P, b: keyof typeof P, flags = 0, name = 0): unknown[] =>
  [ids.indexOf(a), ids.indexOf(b), Math.round(haversineKm(P[a], P[b]) * 1000), flags, name, []];
const small = parseRoadGraph({
  format: 1,
  meta: { region: 'test', source: 'synthetic', extractMd5: '', snapshot: '2026-01-01', attribution: '', licence: '', profile: 'car', bbox: [59, 24, 61, 26] },
  names: ['', 'Bridge road'],
  nodes: ids.flatMap((k) => [Math.round(P[k].lat * 1e5), Math.round(P[k].lon * 1e5)]),
  edges: [road('A', 'B'), road('B', 'C', 2, 1), road('B', 'D'), road('D', 'C'), road('C', 'E', 1), road('E', 'A', 1)],
});
const mid = (a: LatLon, b: LatLon): LatLon => ({ lat: (a.lat + b.lat) / 2, lon: (a.lon + b.lon) / 2 });
const kmOf = (points: LatLon[]): number => points.slice(1).reduce((n, p, i) => n + haversineKm(points[i] as LatLon, p), 0);
const ok = (r: ReturnType<typeof route>) => {
  if (r.kind !== 'ok') throw new Error(r.reason);
  return r;
};
const bridgeCut = () => matchClosures(small, [mid(P.B, P.C)]).blocked;

describe('road graph routing (synthetic network)', () => {
  it('takes the shortest way, with geometry that matches the reported distance', () => {
    const r = ok(route(small, P.A, P.C));
    expect(r.geometry).toEqual([P.A, P.B, P.C]);
    expect(r.distanceKm).toBeCloseTo(kmOf(r.geometry), 2);
  });
  it('respects one-way roads', () => {
    expect(ok(route(small, P.C, P.E)).distanceKm).toBeCloseTo(haversineKm(P.C, P.E), 2);
    expect(ok(route(small, P.E, P.C)).distanceKm).toBeCloseTo(haversineKm(P.E, P.A) + haversineKm(P.A, P.C), 2);
  });
  it('starts and ends partway along a road, both ways on the same road', () => {
    const q1 = { lat: 60, lon: 25.005 };
    const q2 = { lat: 60, lon: 25.015 };
    for (const [from, to] of [[q1, q2], [q2, q1]] as const) {
      const r = ok(route(small, from, to));
      expect(r.distanceKm).toBeCloseTo(haversineKm(q1, q2), 2);
      expect(r.geometry[0]?.lon).toBeCloseTo(from.lon, 4);
      expect(r.geometry.at(-1)?.lon).toBeCloseTo(to.lon, 4);
    }
  });
  it('takes a detour around a closure and never uses the closed road', () => {
    const r = ok(route(small, P.A, P.C, bridgeCut()));
    expect(r.geometry).toEqual([P.A, P.B, P.D, P.C]);
    expect(r.distanceKm).toBeGreaterThan(ok(route(small, P.A, P.C)).distanceKm);
  });
  it('lets a point on a closed road leave on its own side of the closure only', () => {
    const beforeCut = { lat: 60, lon: 25.025 };
    const r = ok(route(small, beforeCut, P.C, bridgeCut()));
    expect(r.geometry.map((p) => p.lon)).toEqual([25.025, 25.02, 25.03, 25.04]);
  });
  it('reports unreachable places explicitly', () => {
    const all = matchClosures(small, [mid(P.B, P.C), mid(P.D, P.C), mid(P.C, P.E)]).blocked;
    expect(route(small, P.A, P.C, all)).toEqual({ kind: 'no-route', reason: 'no car route avoiding the closed roads' });
    expect(route(small, P.A, { lat: 60.5, lon: 25 })).toMatchObject({ kind: 'no-route', reason: expect.stringContaining('within 2 km') });
  });
  it('matches closures by proximity and says when there is no road', () => {
    const [near, far] = matchClosures(small, [mid(P.B, P.C), { lat: 60.2, lon: 25 }]).matches;
    expect(near).toMatchObject({ name: 'Bridge road', bridge: true, edges: [1] });
    expect(far?.edges).toEqual([]);
  });
  it('gives drive distances to every road, infinite where cut off', () => {
    const open = accessDistances(small, P.A) as number[];
    const cut = accessDistances(small, P.A, bridgeCut()) as number[];
    expect(open[0]).toBeCloseTo(haversineKm(P.A, P.B), 2);
    expect(cut[1]).toBe(Infinity);
    open.forEach((km, i) => expect(cut[i]).toBeGreaterThanOrEqual(km - 1e-9));
  });
  it('rejects malformed data', () => {
    expect(() => parseRoadGraph({ format: 2 })).toThrow(/Invalid road graph/);
    expect(() => parseRoadGraph({ format: 1, meta: small.meta, names: [''], nodes: [0, 0], edges: [[0, 5, 1, 0, 0, []]] })).toThrow(/Invalid road graph/);
  });
});

describe('planning on the road graph', () => {
  const s = scenario({
    depot: { id: 'depot', name: 'D', location: P.A }, catalogue: [item('a', 100, 1)], fleet: [truck('t', 1, 1000, 100, 100, 50)],
    sites: [{ id: 'c', name: 'C', location: P.C, demand: [{ itemId: 'a', quantity: 15 }], priority: 2 }],
    settings: { routingMode: 'road', loadMinutes: 0, unloadMinutes: 0 },
  });
  const shut: Closure = { id: 'x', name: 'Bridge', kind: 'road', location: mid(P.B, P.C) };

  it('a closure changes the planned distance and delivery time, and conserves cargo', async () => {
    const open = (await planOn(s, small)).plan;
    const detour = (await planOn(closed(s, [shut]), small)).plan;
    expect(detour.metrics.totalDistanceKm).toBeGreaterThan(open.metrics.totalDistanceKm);
    expect(detour.metrics.finalDeliveryHours).toBeGreaterThan(open.metrics.finalDeliveryHours as number);
    expect(detour.metrics.deliveredUnits).toBe(15);
  });
  it('never replaces a closed route with a straight line, even if asked to', async () => {
    const out = await planOn(closed(s, [shut, { id: 'y', name: 'D road', kind: 'road', location: mid(P.D, P.C) }]), small);
    expect(out.plan.trips).toEqual([]);
    expect(out.plan.unallocated).toEqual([{ siteId: 'c', itemId: 'a', quantity: 15, reason: expect.stringContaining('avoiding the closed roads') }]);
    expect(out.stats.estimateLegs).toBe(0);
  });
  it('a closed site connection applies in estimate mode too', () => {
    const site: Closure = { id: 'x', name: 'Closed', kind: 'site', siteId: 'c' };
    const plan = planScenario(closed(s, [site]), legsFor(['c'], 10), 1);
    expect(plan.metrics).toMatchObject({ deliveredUnits: 0, unallocatedUnits: 15 });
    expect(plan.unallocated[0]?.reason).toMatch(/connection to the site is closed/);
  });
  it('fails instead of planning on straight lines when the road data cannot be loaded', async () => {
    const broken: NetworkCall = () => Promise.reject(new Error('road data HTTP 404'));
    await expect(runPlan(s, 1, { provider: createRoadNetworkProvider(broken, []), cache: newRouteCache(), signal: new AbortController().signal }))
      .rejects.toThrow(/road network could not be used \(road data HTTP 404\)/);
  });
  it('vehicles follow the road geometry during playback', async () => {
    const { plan } = await planOn(s, small);
    const model = buildPlayback(plan, P.A, expandVehicles(s.fleet));
    const [first, second] = model.vehicles[0]!.trips;
    expect(first!.outbound).toBe(second!.outbound); // one shared index per leg, not one per trip
    const halfway = evaluate(model, (first!.depart + first!.arrive) / 2).vehicles[0]!.position!;
    expect(halfway.lat).toBeCloseTo(60, 6);
    expect(halfway.lon).toBeCloseTo(25.02, 3);
  });
  it('comparison applies the chosen straight-line fallback exactly as planning does', async () => {
    const off = { ...s, sites: [{ ...s.sites[0]!, location: { lat: 60.5, lon: 25 } }] };
    const legs = await builtInLegs(callFor(small), off, [], true);
    expect(legs.get('c')?.outbound).toMatchObject({ status: 'estimate', noRoute: true });
    expect((await builtInLegs(callFor(small), off)).get('c')?.outbound.status).toBe('unavailable');
  });
  it('compares open and closed network without any request or stored route', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const call = callFor(small);
    const after = closed(s, [shut]);
    const c = compareScenarios(
      { scenario: s, routes: emptySnapshot(), network: await builtInLegs(call, s) },
      { scenario: after, routes: emptySnapshot(), network: await builtInLegs(call, after) });
    if (!c.baseline.ok || !c.other.ok) throw new Error('did not plan');
    expect(c.notes).toEqual(['Closures differ.']);
    expect(c.other.value.summary.distanceKm).toBeGreaterThan(c.baseline.value.summary.distanceKm);
    expect(captureRoutes(emptySnapshot(), s, await builtInLegs(call, s), 'now', 'p').legs).toEqual({});
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('closures in scenario files', () => {
  it('round-trip through export and import; unknown sites are rejected', () => {
    const s = closed(southeast, [...KOUVOLA_BRIDGES, { id: 'z', name: 'Site', kind: 'site', siteId: 'dist-kotka' }]);
    const back = parseScenarioText(exportJson(s));
    expect(back.ok && back.scenario).toEqual(s);
    expect(parseScenarioText(exportJson(closed(southeast, [{ id: 'z', name: 'Site', kind: 'site', siteId: 'nowhere' }]))).ok).toBe(false);
    expect(parseScenarioText(exportJson(closed(southeast, [{ id: 'z', name: 'Bad', kind: 'road', location: { lat: 99, lon: 0 } }]))).ok).toBe(false);
  });
});

describe('committed Southeast Finland road data', () => {
  const recorded = JSON.parse(file('../fixtures/southeast-road-routes.json')) as { snapshot: string; routes: Record<string, { km: number; points: number }> };
  const summary = async (s: Scenario): Promise<Record<string, { km: number; points: number }>> => {
    const legs = await builtInLegs(callFor(real), s);
    const out: Record<string, { km: number; points: number }> = {};
    for (const [id, l] of [...legs].sort(([a], [b]) => a.localeCompare(b))) {
      for (const [dir, leg] of [['out', l.outbound], ['back', l.inbound]] as const) {
        out[`${id} ${dir}`] = leg.status === 'road' ? { km: Number(leg.distanceKm.toFixed(3)), points: leg.geometry.length } : { km: -1, points: 0 };
      }
    }
    return out;
  };

  it('covers the stated area and records its provenance', () => {
    expect(real.meta.bbox).toEqual(ROAD_COVERAGE);
    expect(real.meta).toMatchObject({ licence: expect.stringContaining('ODbL'), source: expect.stringContaining('geofabrik'), extractMd5: expect.stringMatching(/^[0-9a-f]{32}$/) });
    expect(real.meta.snapshot).toBe(recorded.snapshot);
  });
  it('reproduces the recorded routes of the example, none shorter than a straight line', async () => {
    expect(await summary(southeast)).toEqual(recorded.routes);
    for (const site of southeast.sites) {
      const r = ok(route(real, southeast.depot!.location, site.location));
      expect(r.distanceKm + r.accessKm).toBeGreaterThanOrEqual(haversineKm(southeast.depot!.location, site.location) - 0.1);
    }
  });
  it('every case-study closure still lies on the named bridge', () => {
    const all = [...KOUVOLA_BRIDGES, ...KOTKA_BRIDGES];
    matchClosures(real, all.flatMap((c) => (c.kind === 'road' ? [c.location] : []))).matches.forEach((m, i) => {
      expect([`Bridge closure: ${m.name || 'unnamed road'}`, m.bridge, m.edges.length > 0]).toEqual([all[i]!.name, true, true]);
    });
  });
  it('the case study first lengthens routes, then leaves exactly Kotka unreachable; no delivery gets shorter', async () => {
    const open = await summary(southeast);
    const first = await summary(closed(southeast, KOUVOLA_BRIDGES));
    const both = await summary(closed(southeast, [...KOUVOLA_BRIDGES, ...KOTKA_BRIDGES]));
    expect(first['dist-lappeenranta out']!.km).toBeGreaterThan(open['dist-lappeenranta out']!.km + 3);
    for (const [k, v] of Object.entries(open)) {
      expect(first[k]!.km).toBeGreaterThanOrEqual(v.km - 0.001);
      if (both[k]!.km >= 0) expect(both[k]!.km).toBeGreaterThanOrEqual(first[k]!.km - 0.001);
    }
    expect(Object.keys(both).filter((k) => both[k]!.km < 0).sort()).toEqual(['clinic-kotka back', 'clinic-kotka out', 'dist-kotka back', 'dist-kotka out'].sort());
    const { plan } = await planOn(closed(southeast, [...KOUVOLA_BRIDGES, ...KOTKA_BRIDGES]));
    const requested = southeast.sites.flatMap((s) => s.demand).reduce((n, d) => n + d.quantity, 0);
    expect(plan.metrics.deliveredUnits + plan.metrics.unallocatedUnits).toBe(requested);
    expect(new Set(plan.unallocated.map((u) => u.siteId))).toEqual(new Set(['dist-kotka', 'clinic-kotka']));
  }, 30_000); // 20 sites, several full routing passes
  it('plans identically every time', async () => {
    expect((await planOn(southeast)).plan).toEqual((await planOn(southeast)).plan);
  });
  it('the application plans the example on the built-in network on any host', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal('location', { hostname: 'petukkas.github.io' });
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
    const app = createApp({ network: callFor(real) });
    app.loadExample('southeast');
    app.setClosures(KOUVOLA_BRIDGES);
    await app.plan();
    expect(app.state.plan?.metrics.estimatedTrips).toBe(0);
    expect(app.state.roadData).toMatch(/OpenStreetMap extract of \d{4}-\d\d-\d\d/);
    expect([...app.state.detours.keys()]).toContain('dist-lappeenranta');
    app.deleteSite('dist-lappeenranta');
    expect(app.state.scenario.closures).toHaveLength(2);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe('corrected v0.2 defects', () => {
  it('splits borderline fractional loads over trips instead of failing', () => {
    const s = scenario({
      catalogue: [{ ...item('a', 0.1, 0.001), priority: 1 }, item('b', 0.9000000015, 0.001)], fleet: [truck('t', 1, 1, null, null)],
      sites: [{ id: 's1', name: 'S', location: { lat: 60.1, lon: 25 }, demand: [{ itemId: 'a', quantity: 1 }, { itemId: 'b', quantity: 1 }], priority: 2 }],
    });
    expect(planScenario(s, legsFor(['s1'], 1), 1).metrics).toMatchObject({ tripCount: 2, deliveredUnits: 2 });
  });
  it('explains an unschedulable speed', () => {
    expect(() => planScenario(scenario({ fleet: [truck('t', 1, 1000, null, null, 1e-310)] }), legsFor(['s1'], 1), 1)).toThrow(/average speed/);
  });
  it('a later "no route" answer replaces an older stored distance', async () => {
    const s = scenario({ settings: { routingMode: 'road', loadMinutes: 0, unloadMinutes: 0 } });
    const before = captureRoutes(emptySnapshot(), s, legsFor(['s1'], 10), 'then', 'p');
    const out = await runPlan(s, 1, { provider: { id: 'p', route: async () => ({ kind: 'no-route', reason: 'none' }) }, cache: newRouteCache(), signal: new AbortController().signal, unavailableAsEstimate: true, sleep: async () => {} });
    const after = captureRoutes(before, s, out.legs, 'now', 'p');
    expect(after.legs[pairKey(s.depot!.location, s.sites[0]!.location)]).toMatchObject({ status: 'unavailable', capturedAt: 'now' });
  });
  it('an item filter does not make a partly served site look complete', () => {
    const s = scenario({
      catalogue: [item('a', 1, 0.001), item('b', 2, 0.001)], fleet: [truck('t', 1, 1, null, null)],
      sites: [{ id: 's1', name: 'S', location: { lat: 60.1, lon: 25 }, demand: [{ itemId: 'a', quantity: 1 }, { itemId: 'b', quantity: 1 }], priority: 2 }],
    });
    const [entry] = overlayEntries(s, planScenario(s, legsFor(['s1'], 1), 1), { mode: 'complete', itemId: 'a', timeSeconds: 1e9, fraction: 1 });
    expect(entry).toMatchObject({ incomplete: true, value: 'never' });
  });
});
