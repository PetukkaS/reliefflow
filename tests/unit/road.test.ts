import { readFileSync } from 'node:fs';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp, exampleScenario } from '../../src/application/app';
import { KOTKA_BRIDGES, KOUVOLA_BRIDGES } from '../../src/application/case-study';
import { builtInLegs, ROAD_COVERAGE, roadClosurePoints, roadConditionPoints } from '../../src/application/network';
import { newRouteCache, runPlan } from '../../src/application/planner';
import { overlayEntries } from '../../src/domain/analysis';
import { captureRoutes, emptySnapshot, pairKey } from '../../src/domain/comparison';
import { haversineKm } from '../../src/domain/geo';
import { type Closure, type Scenario } from '../../src/domain/model';
import { matchClosures, parseRoadGraph, route, type RoadGraph } from '../../src/domain/road-graph';
import { planScenario } from '../../src/domain/scheduler';
import { parseScenarioText } from '../../src/domain/validation';
import { exportJson } from '../../src/infrastructure/persistence';
import { answer, createRoadNetworkProvider, type NetworkCall } from '../../src/infrastructure/road-network';
import { item, legsFor, scenario, truck } from '../fixtures/helpers';

const file = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');
let real: RoadGraph; // parsed in beforeAll: a malformed data file must fail the data tests, not the whole suite
const ok = (r: ReturnType<typeof route>) => {
  if (r.kind !== 'ok') throw new Error(r.reason);
  return r;
};
const callFor = (graph: RoadGraph): NetworkCall => async (req) => answer(graph, req) as never;
const southeast = exampleScenario('southeast');
const closed = (s: Scenario, closures: readonly Closure[]): Scenario => ({ ...s, closures: [...closures] });
const planOn = async (s: Scenario, graph = real) =>
  runPlan(s, 1, { provider: createRoadNetworkProvider(callFor(graph), roadClosurePoints(s), roadConditionPoints(s)), cache: newRouteCache(), signal: new AbortController().signal, unavailableAsEstimate: true });

afterEach(() => vi.unstubAllGlobals());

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
  beforeAll(() => { real = parseRoadGraph(JSON.parse(file('../../public/data/road-graph-southeast-finland.json'))); });
  const recorded = JSON.parse(file('../fixtures/southeast-road-routes.json')) as { snapshot: string; routes: Record<string, { km: number; hours: number; points: number }> };
  const summary = async (s: Scenario): Promise<Record<string, { km: number; hours: number; points: number }>> => {
    const legs = await builtInLegs(callFor(real), s);
    const out: Record<string, { km: number; hours: number; points: number }> = {};
    for (const [key, l] of [...legs].sort(([a], [b]) => a.localeCompare(b))) {
      const id = key.split('|')[1]!;
      for (const [dir, leg] of [['out', l.outbound], ['back', l.inbound]] as const) {
        out[`${id} ${dir}`] = leg.status === 'road' ? { km: Number(leg.distanceKm.toFixed(3)), hours: Number((leg.hours ?? NaN).toFixed(4)), points: leg.geometry.length } : { km: -1, hours: -1, points: 0 };
      }
    }
    return out;
  };

  it('covers the stated area and records its provenance', () => {
    expect(real.meta.bbox).toEqual(ROAD_COVERAGE);
    expect(real.meta).toMatchObject({ licence: expect.stringContaining('ODbL'), source: expect.stringContaining('openstreetmap.fr'), extractMd5: expect.stringMatching(/^[0-9a-f]{32}$/) });
    expect(real.meta.snapshot).toBe(recorded.snapshot);
  });
  it('reproduces the recorded routes of the example, none shorter than a straight line', async () => {
    expect(await summary(southeast)).toEqual(recorded.routes);
    for (const site of southeast.sites) {
      const r = ok(route(real, southeast.depot!.location, site.location, 80));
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
    expect(first['dist-lappeenranta out']!.hours).toBeGreaterThan(open['dist-lappeenranta out']!.hours);
    for (const [k, v] of Object.entries(open)) {
      expect(first[k]!.hours).toBeGreaterThanOrEqual(v.hours - 0.0001); // time, not distance: the fastest route can be longer
      if (both[k]!.km >= 0) expect(both[k]!.hours).toBeGreaterThanOrEqual(first[k]!.hours - 0.0001);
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
    expect(() => planScenario(scenario({ fleet: [truck('t', 1, 1000, null, null, 1e-310)] }), legsFor(['s1'], 1), 1)).toThrow(/speeds/);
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
