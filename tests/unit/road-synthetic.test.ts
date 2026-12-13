import { afterEach, describe, expect, it, vi } from 'vitest';
import { builtInLegs, OPEN_NETWORK, roadClosurePoints, roadConditionPoints } from '../../src/application/network';
import { newRouteCache, runPlan } from '../../src/application/planner';
import { captureRoutes, compareScenarios, emptySnapshot } from '../../src/domain/comparison';
import { haversineKm } from '../../src/domain/geo';
import { legKey, type Closure, type LatLon, type RoadCondition, type Scenario } from '../../src/domain/model';
import { buildPlayback, evaluate } from '../../src/domain/playback';
import { accessHours, matchClosures, matchConditions, OPEN_ROADS, parseRoadGraph, route, type ConditionPoint, type RoadGraph, type RoadState } from '../../src/domain/road-graph';
import { expandVehicles, planScenario } from '../../src/domain/scheduler';
import { answer, createRoadNetworkProvider, type NetworkCall, type NetworkRequest } from '../../src/infrastructure/road-network';
import { A, B, C, D, E, graphOf, mid, small, type Places } from '../fixtures/graphs';
import { item, legsFor, scenario, truck } from '../fixtures/helpers';

const callFor = (graph: RoadGraph): NetworkCall => async (req) => answer(graph, req) as never;
const closed = (s: Scenario, closures: readonly Closure[]): Scenario => ({ ...s, closures: [...closures] });
const planOn = async (s: Scenario, graph: RoadGraph) =>
  runPlan(s, 1, { provider: createRoadNetworkProvider(callFor(graph), roadClosurePoints(s), roadConditionPoints(s)), cache: newRouteCache(), signal: new AbortController().signal, unavailableAsEstimate: true });

afterEach(() => vi.unstubAllGlobals());

const kmOf = (points: LatLon[]): number => points.slice(1).reduce((n, p, i) => n + haversineKm(points[i] as LatLon, p), 0);
const ok = (r: ReturnType<typeof route>) => {
  if (r.kind !== 'ok') throw new Error(r.reason);
  return r;
};
const bridgeCut = (): RoadState => ({ blocked: matchClosures(small, [mid(B, C)]).blocked, factors: new Map() });

describe('road graph routing (synthetic network)', () => {
  it('takes the quickest way, with geometry and time that match the reported distance', () => {
    const r = ok(route(small, A, C, 80));
    expect(r.geometry).toEqual([A, B, C]);
    expect(r.distanceKm).toBeCloseTo(kmOf(r.geometry), 2);
    expect(r.hours).toBeCloseTo(r.distanceKm / 50, 4); // road speed 50 is below the vehicle's 80
  });
  it('respects one-way roads', () => {
    expect(ok(route(small, C, E, 80)).distanceKm).toBeCloseTo(haversineKm(C, E), 2);
    expect(ok(route(small, E, C, 80)).distanceKm).toBeCloseTo(haversineKm(E, A) + haversineKm(A, C), 2);
  });
  it('starts and ends partway along a road, both ways on the same road', () => {
    const q1 = { lat: 60, lon: 25.005 };
    const q2 = { lat: 60, lon: 25.015 };
    for (const [from, to] of [[q1, q2], [q2, q1]] as const) {
      const r = ok(route(small, from, to, 80));
      expect(r.distanceKm).toBeCloseTo(haversineKm(q1, q2), 2);
      expect(r.hours).toBeCloseTo(haversineKm(q1, q2) / 50, 4);
      expect(r.geometry[0]?.lon).toBeCloseTo(from.lon, 4);
      expect(r.geometry.at(-1)?.lon).toBeCloseTo(to.lon, 4);
    }
  });
  it('takes a detour around a closure and never uses the closed road', () => {
    const r = ok(route(small, A, C, 80, bridgeCut()));
    expect(r.geometry).toEqual([A, B, D, C]);
    expect(r.distanceKm).toBeGreaterThan(ok(route(small, A, C, 80)).distanceKm);
  });
  it('lets a point on a closed road leave on its own side of the closure only', () => {
    const beforeCut = { lat: 60, lon: 25.025 };
    const r = ok(route(small, beforeCut, C, 80, bridgeCut()));
    expect(r.geometry.map((p) => p.lon)).toEqual([25.025, 25.02, 25.03, 25.04]);
  });
  it('reports unreachable places explicitly', () => {
    const all: RoadState = { blocked: matchClosures(small, [mid(B, C), mid(D, C), mid(C, E)]).blocked, factors: new Map() };
    expect(route(small, A, C, 80, all)).toEqual({ kind: 'no-route', reason: 'no car route avoiding the closed roads' });
    expect(route(small, A, { lat: 60.5, lon: 25 }, 80)).toMatchObject({ kind: 'no-route', reason: expect.stringContaining('within 2 km') });
  });
  it('matches closures by proximity and says when there is no road', () => {
    const [near, far] = matchClosures(small, [mid(B, C), { lat: 60.2, lon: 25 }]).matches;
    expect(near).toMatchObject({ name: 'Bridge road', bridge: true, edges: [1] });
    expect(far?.edges).toEqual([]);
  });
  it('gives drive times to every road, infinite where cut off, never shorter with a closure', () => {
    const open = accessHours(small, A, 80) as number[];
    const cut = accessHours(small, A, 80, bridgeCut()) as number[];
    expect(open[0]).toBeCloseTo(haversineKm(A, B) / 50, 4);
    expect(cut[1]).toBe(Infinity);
    open.forEach((h, i) => expect(cut[i]).toBeGreaterThanOrEqual(h - 1e-12));
  });
  it('rejects malformed data and the old format', () => {
    const meta = small.meta;
    expect(() => parseRoadGraph({ format: 1 })).toThrow(/Invalid road graph/);
    expect(() => parseRoadGraph({ format: 2, meta, names: [''], nodes: [0, 0], edges: [[0, 5, 1, 0, 0, [], 50]] })).toThrow(/Invalid road graph/);
    expect(() => parseRoadGraph({ format: 2, meta, names: [''], nodes: [0, 0, 1, 1], edges: [[0, 1, 5, 0, 0, []]] })).toThrow(/Invalid road graph/); // no speed
    for (const speed of [0, 4, 141, 50.5]) {
      expect(() => parseRoadGraph({ format: 2, meta, names: [''], nodes: [0, 0, 1, 1], edges: [[0, 1, 5, 0, 0, [], speed]] })).toThrow(/Invalid road graph/);
    }
  });
});

/**
 * A (60, 25) to C (60, 25.04) directly on a slow 30 km/h road (2.2 km), or via D on two fast 100 km/h roads (3.1 km).
 */
const F: Places = { A: { lat: 60, lon: 25 }, C: { lat: 60, lon: 25.04 }, D: { lat: 60.01, lon: 25.02 } };
const fast = graphOf(F, [{ from: 'A', to: 'C', speed: 30, name: 1 }, { from: 'A', to: 'D', speed: 100 }, { from: 'D', to: 'C', speed: 100 }], ['', 'Slow road']);

describe('routing by travel time', () => {
  it('a longer fast road beats a shorter slow one', () => {
    const quick = ok(route(fast, F.A as LatLon, F.C as LatLon, 100));
    const direct = haversineKm(F.A as LatLon, F.C as LatLon);
    expect(quick.geometry).toContainEqual(F.D);
    expect(quick.distanceKm).toBeGreaterThan(direct + 0.5);
    expect(quick.hours).toBeCloseTo(quick.distanceKm / 100, 4);
    expect(quick.hours).toBeLessThan(direct / 30);
  });
  it('a slower maximum speed can change the chosen route', () => {
    const f = F.A as LatLon;
    const t = F.C as LatLon;
    const quick = ok(route(fast, f, t, 100));
    const slowVehicle = ok(route(fast, f, t, 30)); // the fast roads count as 30 km/h for it, so the short one wins
    expect(slowVehicle.geometry).not.toContainEqual(F.D);
    expect(slowVehicle.distanceKm).toBeLessThan(quick.distanceKm);
    expect(slowVehicle.hours).toBeCloseTo(slowVehicle.distanceKm / 30, 4);
    expect(slowVehicle.hours).toBeGreaterThan(quick.hours);
  });
  it('a vehicle never drives faster than its own maximum, nor than the road', () => {
    const f = F.A as LatLon;
    const d = F.D as LatLon;
    expect(ok(route(fast, f, d, 60)).hours).toBeCloseTo(haversineKm(f, d) / 60, 4);
    expect(ok(route(fast, f, d, 140)).hours).toBeCloseTo(haversineKm(f, d) / 100, 4);
  });
});

/** One two-way 50 km/h road from A (west) to C (east); its own direction runs east. */
const L: Places = { A: { lat: 60, lon: 25 }, C: { lat: 60, lon: 25.04 } };
const line = graphOf(L, [{ from: 'A', to: 'C', speed: 50, name: 1 }], ['', 'Line road']);
const middle = mid(L.A as LatLon, L.C as LatLon);
const state = (graph: RoadGraph, items: ConditionPoint[]): RoadState => ({ blocked: new Map(), factors: matchConditions(graph, items).factors });

describe('road conditions', () => {
  const km = haversineKm(L.A as LatLon, L.C as LatLon);
  it('a condition in one direction changes the outbound time and leaves the return unchanged', () => {
    const east = state(line, [{ location: middle, factor: 0.25, bearingDeg: 90 }]);
    expect(ok(route(line, L.A as LatLon, L.C as LatLon, 80, east)).hours).toBeCloseTo(km / (50 * 0.25), 4);
    expect(ok(route(line, L.C as LatLon, L.A as LatLon, 80, east)).hours).toBeCloseTo(km / 50, 4);
    const west = state(line, [{ location: middle, factor: 0.25, bearingDeg: 270 }]);
    expect(ok(route(line, L.A as LatLon, L.C as LatLon, 80, west)).hours).toBeCloseTo(km / 50, 4);
    expect(ok(route(line, L.C as LatLon, L.A as LatLon, 80, west)).hours).toBeCloseTo(km / (50 * 0.25), 4);
  });
  it('a condition for both directions slows both', () => {
    const both = state(line, [{ location: middle, factor: 0.5, bearingDeg: null }]);
    expect(ok(route(line, L.A as LatLon, L.C as LatLon, 80, both)).hours).toBeCloseTo(km / 25, 4);
    expect(ok(route(line, L.C as LatLon, L.A as LatLon, 80, both)).hours).toBeCloseTo(km / 25, 4);
  });
  it('the lowest factor applies where several reach the same direction', () => {
    const s = state(line, [{ location: middle, factor: 0.5, bearingDeg: 90 }, { location: middle, factor: 0.2, bearingDeg: null }, { location: middle, factor: 0.9, bearingDeg: 90 }]);
    expect(ok(route(line, L.A as LatLon, L.C as LatLon, 80, s)).hours).toBeCloseTo(km / (50 * 0.2), 4);
    expect(ok(route(line, L.C as LatLon, L.A as LatLon, 80, s)).hours).toBeCloseTo(km / (50 * 0.2), 4);
  });
  it('slows part of a trip on the slowed road only', () => {
    const q = { lat: 60, lon: 25.01 };
    const s = state(line, [{ location: middle, factor: 0.5, bearingDeg: 90 }]);
    expect(ok(route(line, q, L.C as LatLon, 80, s)).hours).toBeCloseTo(haversineKm(q, L.C as LatLon) / 25, 4);
  });
  it('a one-way road offers only its own direction', () => {
    const oneway = graphOf(L, [{ from: 'A', to: 'C', speed: 50, flags: 1 }]);
    const [against] = matchConditions(oneway, [{ location: middle, factor: 0.3, bearingDeg: 270 }]).matches;
    expect(against?.edges).toEqual([]);
    const [along] = matchConditions(oneway, [{ location: middle, factor: 0.3, bearingDeg: 90 }]).matches;
    expect(along?.edges).toEqual([{ edge: 0, forward: true, backward: false }]);
    const [both] = matchConditions(oneway, [{ location: middle, factor: 0.3, bearingDeg: null }]).matches;
    expect(both?.edges).toEqual([{ edge: 0, forward: true, backward: false }]);
  });
  it('on a dual carriageway a one-direction condition slows only the carriageway going that way', () => {
    const dual: Places = { W1: { lat: 60, lon: 25 }, E1: { lat: 60, lon: 25.04 }, E2: { lat: 60.0002, lon: 25.04 }, W2: { lat: 60.0002, lon: 25 } };
    const g = graphOf(dual, [{ from: 'W1', to: 'E1', speed: 80, flags: 1, name: 1 }, { from: 'E2', to: 'W2', speed: 80, flags: 1, name: 1 }], ['', 'Motorway']);
    const at = { lat: 60.0001, lon: 25.02 };
    const east = matchConditions(g, [{ location: at, factor: 0.3, bearingDeg: 90 }]).matches[0]?.edges;
    expect(east).toEqual([{ edge: 0, forward: true, backward: false }]);
    const west = matchConditions(g, [{ location: at, factor: 0.3, bearingDeg: 270 }]).matches[0]?.edges;
    expect(west).toEqual([{ edge: 1, forward: true, backward: false }]);
    expect(matchConditions(g, [{ location: at, factor: 0.3, bearingDeg: null }]).matches[0]?.edges.map((x) => x.edge).sort()).toEqual([0, 1]);
  });
  it('says when a condition is not near any road', () => {
    expect(matchConditions(line, [{ location: { lat: 60.3, lon: 25 }, factor: 0.3, bearingDeg: null }]).matches[0]?.edges).toEqual([]);
  });

  it('no closure or condition makes any leg faster, for any vehicle speed', () => {
    let seed = 12345;
    const rnd = (): number => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
    const roadPoints = [mid(A, B), mid(B, C), mid(B, D), mid(D, C), mid(C, E), mid(E, A)];
    const places = [A, B, C, D, E, { lat: 60, lon: 25.005 }, { lat: 60.005, lon: 25.025 }, { lat: 59.99, lon: 25.02 }];
    for (let round = 0; round < 40; round++) {
      const closures = roadPoints.filter(() => rnd() < 0.25);
      const items: ConditionPoint[] = roadPoints.filter(() => rnd() < 0.6).map((p) => ({ location: p, factor: 0.05 + rnd() * 0.95, bearingDeg: rnd() < 0.3 ? null : Math.floor(rnd() * 360) }));
      const changed: RoadState = { blocked: matchClosures(small, closures).blocked, factors: matchConditions(small, items).factors };
      for (const vmax of [30, 50, 100]) {
        for (const from of places) {
          for (const to of places) {
            const open = route(small, from, to, vmax, OPEN_ROADS);
            const slow = route(small, from, to, vmax, changed);
            if (slow.kind === 'ok') {
              expect(open.kind).toBe('ok');
              expect(slow.hours).toBeGreaterThanOrEqual((open as { hours: number }).hours - 1e-12);
            }
          }
        }
      }
    }
  });
});

describe('planning on the road graph', () => {
  const s = scenario({
    depot: { id: 'depot', name: 'D', location: A }, catalogue: [item('a', 100, 1)], fleet: [truck('t', 1, 1000, 100, 100, 50)],
    sites: [{ id: 'c', name: 'C', location: C, demand: [{ itemId: 'a', quantity: 15 }], priority: 2 }],
    settings: { routingMode: 'road', loadMinutes: 0, unloadMinutes: 0 },
  });
  const shut: Closure = { id: 'x', name: 'Bridge', kind: 'road', location: mid(B, C) };

  it('a closure changes the planned distance and delivery time, and conserves cargo', async () => {
    const open = (await planOn(s, small)).plan;
    const detour = (await planOn(closed(s, [shut]), small)).plan;
    expect(detour.metrics.totalDistanceKm).toBeGreaterThan(open.metrics.totalDistanceKm);
    expect(detour.metrics.finalDeliveryHours).toBeGreaterThan(open.metrics.finalDeliveryHours as number);
    expect(detour.metrics.deliveredUnits).toBe(15);
  });
  it('trip times come from the road network, not from the average speed', async () => {
    const { plan } = await planOn(s, small); // average speed 50, maximum 80, roads 50: time = distance / 50 either way
    const slowAverage = (await planOn({ ...s, fleet: [{ ...(s.fleet[0] as Scenario['fleet'][number]), averageSpeedKmh: 10 }] }, small)).plan;
    expect(slowAverage.metrics.totalDriveHours).toBeCloseTo(plan.metrics.totalDriveHours, 9);
    const first = plan.trips[0]!;
    expect(first.driveHours).toBeCloseTo(first.distanceKm / 50, 4);
    const slowVehicle = (await planOn({ ...s, fleet: [{ ...(s.fleet[0] as Scenario['fleet'][number]), maxSpeedKmh: 25 }] }, small)).plan;
    expect(slowVehicle.trips[0]!.driveHours).toBeCloseTo(first.driveHours * 2, 4);
  });
  it('a condition lengthens the slowed direction only and a closure plus condition never speeds a delivery up', async () => {
    const open = (await planOn(s, small)).plan;
    const condition: RoadCondition = { id: 'k', name: 'Damaged', kind: 'damaged', location: mid(A, B), factor: 0.3, bearingDeg: 90 };
    const slow = (await planOn({ ...s, conditions: [condition] }, small)).plan;
    const trip = slow.trips[0]!;
    const base = open.trips[0]!;
    const outboundKm = trip.outboundLeg.distanceKm;
    expect(trip.phases.outbound.endHours - trip.phases.outbound.startHours).toBeGreaterThan(base.phases.outbound.endHours - base.phases.outbound.startHours);
    expect(trip.phases.return.endHours - trip.phases.return.startHours).toBeCloseTo(base.phases.return.endHours - base.phases.return.startHours, 9);
    expect(trip.returnLeg.distanceKm).toBeCloseTo(base.returnLeg.distanceKm, 9);
    expect(outboundKm).toBeCloseTo(base.outboundLeg.distanceKm, 9);
    const both = (await planOn({ ...closed(s, [shut]), conditions: [condition] }, small)).plan;
    expect(both.metrics.finalDeliveryHours).toBeGreaterThanOrEqual(open.metrics.finalDeliveryHours as number);
  });
  it('calculates legs once per distinct vehicle speed', async () => {
    const calls: NetworkRequest[] = [];
    const counting: NetworkCall = async (req) => { calls.push(req); return answer(small, req) as never; };
    const run = (fleet: Scenario['fleet']) => runPlan({ ...s, fleet }, 1, { provider: createRoadNetworkProvider(counting, [], []), cache: newRouteCache(), signal: new AbortController().signal });
    const t = (id: string, max: number) => truck(id, 1, 1000, 100, 100, 50, max);
    await run([t('t1', 60), t('t2', 60), t('t3', 60)]);
    expect(calls.filter((c) => c.op === 'routes')).toHaveLength(2); // one search from each end, one speed
    calls.length = 0;
    const out = await run([t('t1', 60), t('t2', 90), t('t3', 60)]);
    expect(calls.filter((c) => c.op === 'routes')).toHaveLength(4); // two speeds
    expect([...out.legs.keys()].sort()).toEqual([legKey('depot', 'c', 60), legKey('depot', 'c', 90)]);
    expect(out.stats.roadLegs).toBe(2); // statistics count each connection once
  });
  it('never replaces a closed route with a straight line, even if asked to', async () => {
    const out = await planOn(closed(s, [shut, { id: 'y', name: 'D road', kind: 'road', location: mid(D, C) }]), small);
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
    const model = buildPlayback(plan, A, expandVehicles(s.fleet));
    const [first, second] = model.vehicles[0]!.trips;
    expect(first!.outbound).toBe(second!.outbound); // one shared index per leg, not one per trip
    const halfway = evaluate(model, (first!.depart + first!.arrive) / 2).vehicles[0]!.position!;
    expect(halfway.lat).toBeCloseTo(60, 4);
    expect(halfway.lon).toBeCloseTo(25.02, 3);
  });
  it('comparison applies the chosen straight-line fallback exactly as planning does', async () => {
    const off = { ...s, sites: [{ ...s.sites[0]!, location: { lat: 60.5, lon: 25 } }] };
    const legs = await builtInLegs(callFor(small), off, OPEN_NETWORK, true);
    expect(legs.get(legKey('depot', 'c', 80))?.outbound).toMatchObject({ status: 'estimate', noRoute: true });
    expect((await builtInLegs(callFor(small), off)).get(legKey('depot', 'c', 80))?.outbound.status).toBe('unavailable');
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
  it('compares the open network with road conditions and says that they differ', async () => {
    const slow: Scenario = { ...s, conditions: [{ id: 'k', name: 'Congested', kind: 'congested', location: mid(A, B), factor: 0.4, bearingDeg: null }] };
    const call = callFor(small);
    const c = compareScenarios(
      { scenario: s, routes: emptySnapshot(), network: await builtInLegs(call, s) },
      { scenario: slow, routes: emptySnapshot(), network: await builtInLegs(call, slow) });
    if (!c.baseline.ok || !c.other.ok) throw new Error('did not plan');
    expect(c.notes).toEqual(['Road conditions differ.']);
    expect(c.other.value.summary.driveHours).toBeGreaterThan(c.baseline.value.summary.driveHours);
    expect(c.other.value.summary.distanceKm).toBeCloseTo(c.baseline.value.summary.distanceKm, 9);
  });
});
