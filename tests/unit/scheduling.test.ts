import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { estimateLeg } from '../../src/domain/geo';
import { distinctSpeeds, legKey, PHASE_KINDS, type LegMap, type Plan, type Priority, type Scenario } from '../../src/domain/model';
import { buildPlayback, evaluate } from '../../src/domain/playback';
import { expandVehicles, planScenario } from '../../src/domain/scheduler';
import { parseScenarioText } from '../../src/domain/validation';
import { item, legsFor, roadLeg, scenario, truck, withoutKey } from '../fixtures/helpers';

const fixture = (name: string): string => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');
const load = (text: string): Scenario => {
  const r = parseScenarioText(text);
  if (!r.ok) throw new Error(r.errors.join('; '));
  return r.scenario;
};
const southeast = readFileSync(new URL('../../public/examples/reliefflow-southeast-finland-exercise.json', import.meta.url), 'utf8');
const geodesicLegs = (s: Scenario): LegMap => new Map(s.sites.flatMap((x) => {
  const depot = s.depot as NonNullable<Scenario['depot']>;
  return distinctSpeeds(s, true).map((v) => [legKey(depot.id, x.id, v), { outbound: estimateLeg(depot.location, x.location, 'fixture'), inbound: estimateLeg(x.location, depot.location, 'fixture') }] as const);
}));
const handling = (loadMinutes: number, unloadMinutes: number) => ({ routingMode: 'estimate' as const, loadMinutes, unloadMinutes });
const site = (id: string, priority: Priority, demand: [string, number][]) =>
  ({ id, name: id, location: { lat: 1, lon: 1 }, priority, demand: demand.map(([itemId, quantity]) => ({ itemId, quantity })) });

/** Independent check of conservation, capacity and per-vehicle non-overlap. */
function assertSound(s: Scenario, p: Plan): void {
  for (const x of s.sites) {
    for (const d of x.demand) {
      const done = p.trips.filter((t) => t.siteId === x.id).flatMap((t) => t.load).filter((l) => l.itemId === d.itemId).reduce((n, l) => n + l.quantity, 0);
      const left = p.unallocated.filter((u) => u.siteId === x.id && u.itemId === d.itemId).reduce((n, u) => n + u.quantity, 0);
      expect(done + left).toBe(d.quantity);
    }
  }
  const lastEnd = new Map<string, number>();
  for (const t of p.trips) {
    expect(t.capacityUsed.massKg).toBeLessThanOrEqual(t.capacityLimit.massKg * (1 + 1e-9));
    if (t.capacityLimit.volumeM3 !== null) expect(t.capacityUsed.volumeM3).toBeLessThanOrEqual(t.capacityLimit.volumeM3 * (1 + 1e-9));
    if (t.capacityLimit.slots !== null) expect(t.capacityUsed.slots).toBeLessThanOrEqual(t.capacityLimit.slots);
    expect(t.startHours).toBeGreaterThanOrEqual((lastEnd.get(t.vehicleInstanceId) ?? 0) - 1e-9);
    lastEnd.set(t.vehicleInstanceId, t.endHours);
  }
}

describe('v1 compatibility: zero handling and equal priorities reproduce the v0.1 planner', () => {
  // recorded by running the v0.1.0 planner on these v1 files before any v0.2 change
  const baseline = JSON.parse(fixture('baseline-v0.1-plans.json')) as Record<string, { trips: unknown[]; unallocated: unknown[]; makespanHours: number; totalDistanceKm: number }>;
  for (const [name, text] of [['flood-relief-v1.json', fixture('flood-relief-v1.json')], ['southeast-finland-v1', southeast]] as const) {
    it(name, () => {
      const s = load(text);
      expect(s.schemaVersion).toBe(4);
      const p = planScenario(s, geodesicLegs(s), 1);
      expect({
        trips: p.trips.map((t) => [t.vehicleInstanceId, t.siteId, t.load.map((l) => `${l.itemId}:${l.quantity}`).join(','), t.startHours, t.endHours]),
        unallocated: p.unallocated.map((u) => [u.siteId, u.itemId, u.quantity]),
        makespanHours: p.metrics.makespanHours, totalDistanceKm: p.metrics.totalDistanceKm,
      }).toEqual(baseline[name]);
      assertSound(s, p);
    });
  }
});

describe('schema migration', () => {
  it('migrates v1 with zero handling and normal priority, keeping all other data', () => {
    const v1 = JSON.parse(fixture('flood-relief-v1.json'));
    const s = load(JSON.stringify(v1));
    expect(s.settings).toEqual({ routingMode: 'estimate', loadMinutes: 0, unloadMinutes: 0 });
    expect(new Set([...s.sites, ...s.catalogue].map((x) => x.priority))).toEqual(new Set([2]));
    const strip = (x: { priority: Priority }): unknown => Object.fromEntries(Object.entries(x).filter(([k]) => k !== 'priority'));
    expect(s.sites.map(strip)).toEqual(v1.sites);
    expect(s.catalogue.map(strip)).toEqual(v1.catalogue);
    expect(load(JSON.stringify(s))).toEqual(s); // migrated export round-trips
  });
  it('rejects v2 fields inside a v1 file, incomplete v2, bad values and unknown versions', () => {
    const v1 = JSON.parse(fixture('flood-relief-v1.json'));
    expect(parseScenarioText(JSON.stringify({ ...v1, settings: { routingMode: 'estimate', loadMinutes: 5 } })).ok).toBe(false);
    expect(parseScenarioText(JSON.stringify({ ...v1, schemaVersion: 2 })).ok).toBe(false);
    const ok = scenario();
    expect(parseScenarioText(JSON.stringify({ ...ok, settings: handling(-1, 0) })).ok).toBe(false);
    expect(parseScenarioText(JSON.stringify({ ...ok, settings: handling(0, 1441) })).ok).toBe(false);
    expect(parseScenarioText(JSON.stringify({ ...ok, sites: [{ ...ok.sites[0], priority: 4 }] })).ok).toBe(false);
    expect(parseScenarioText(JSON.stringify({ ...ok, schemaVersion: 5 }))).toMatchObject({ ok: false, errors: [expect.stringMatching(/Unsupported/)] });
  });
});

describe('schema 3: maximum speed and road conditions', () => {
  const v3 = scenario();
  const withCondition = (over: object): string => JSON.stringify({ ...v3, conditions: [{ id: 'k1', name: 'Damaged road', kind: 'damaged', location: { lat: 60, lon: 25 }, factor: 0.3, bearingDeg: 90, ...over }] });
  it('migrates v1 and v2 files with a maximum speed of 80 km/h and changes nothing else', () => {
    const v1 = JSON.parse(fixture('flood-relief-v1.json'));
    const fromV1 = load(JSON.stringify(v1));
    expect(fromV1.fleet.map((v) => v.maxSpeedKmh)).toEqual(v1.fleet.map(() => 80));
    expect(fromV1.fleet.map((v) => v.averageSpeedKmh)).toEqual(v1.fleet.map((v: { averageSpeedKmh: number }) => v.averageSpeedKmh));
    const v2: Record<string, unknown> = { ...fromV1, schemaVersion: 2, fleet: fromV1.fleet.map((v) => withoutKey(v, 'maxSpeedKmh')) };
    delete v2.conditions;
    const fromV2 = load(JSON.stringify(v2));
    expect(fromV2).toEqual(fromV1);
    expect(fromV2.conditions).toBeUndefined();
    expect(load(JSON.stringify(fromV2))).toEqual(fromV2);
  });
  it('keeps closures in a v2 file when migrating', () => {
    const closures = [{ id: 'c1', name: 'Bridge', kind: 'road', location: { lat: 60.1, lon: 25.1 } }];
    const vehicle = withoutKey(v3.fleet[0]!, 'maxSpeedKmh');
    const migrated = load(JSON.stringify({ ...v3, schemaVersion: 2, fleet: [vehicle], closures }));
    expect(migrated.closures).toEqual(closures);
    expect(migrated.fleet[0]?.maxSpeedKmh).toBe(80);
  });
  it('accepts road conditions and rejects invalid ones', () => {
    expect(parseScenarioText(withCondition({})).ok).toBe(true);
    expect(parseScenarioText(withCondition({ bearingDeg: null, factor: 1 })).ok).toBe(true);
    for (const bad of [{ factor: 0.04 }, { factor: 1.01 }, { factor: 'x' }, { bearingDeg: 360 }, { bearingDeg: -1 }, { kind: 'flooded' }, { location: { lat: 91, lon: 0 } }, { extra: 1 }]) {
      expect(parseScenarioText(withCondition(bad)).ok, JSON.stringify(bad)).toBe(false);
    }
    const twice = JSON.stringify({ ...v3, conditions: JSON.parse(withCondition({})).conditions.concat(JSON.parse(withCondition({})).conditions) });
    expect(parseScenarioText(twice)).toMatchObject({ ok: false, errors: [expect.stringMatching(/Duplicate road condition id/)] });
    const many = JSON.stringify({ ...v3, conditions: Array.from({ length: 51 }, (_, i) => ({ ...JSON.parse(withCondition({})).conditions[0], id: `k${i}` })) });
    expect(parseScenarioText(many).ok).toBe(false);
  });
  it('rejects a vehicle without a usable maximum speed', () => {
    for (const bad of [undefined, 0, 4, 141, 'fast']) {
      const fleet = [{ ...v3.fleet[0], maxSpeedKmh: bad }];
      expect(parseScenarioText(JSON.stringify({ ...v3, fleet })).ok, String(bad)).toBe(false);
    }
  });
});

describe('handling phases', () => {
  // 25 units, 10 per trip, one vehicle, 10 km each way at 50 km/h = 0.2 h each way
  const s = scenario({ settings: handling(30, 15), sites: [site('s1', 2, [['a', 25]])] });
  const p = planScenario(s, legsFor(['s1'], 10), 1);

  it('orders load, outbound, unload, return and delays the next trip until return', () => {
    const t = p.trips[0]!;
    expect(PHASE_KINDS.map((k) => [t.phases[k].startHours, t.phases[k].endHours])).toEqual(
      [[0, 0.5], [0.5, 0.7], [0.7, 0.95], [0.95, 1.15]].map((pair) => pair.map((x) => expect.closeTo(x, 12))));
    expect(p.trips[1]?.startHours).toBe(t.endHours);
    assertSound(s, p);
  });
  it('separates driving, handling, operating, final delivery and fleet completion', () => {
    const m = p.metrics;
    expect(m.totalDriveHours).toBeCloseTo(1.2, 12);
    expect(m.totalHandlingHours).toBeCloseTo(2.25, 12);
    expect(m.totalOperatingHours).toBeCloseTo(3.45, 12);
    expect(m.makespanHours).toBeCloseTo(3.45, 12);
    expect(m.finalDeliveryHours).toBeCloseTo(3.25, 12); // last return of 0.2 h comes after
  });
  it('playback shows each phase and counts cargo only when unloading ends', () => {
    const m = buildPlayback(p, { lat: 60, lon: 25 }, expandVehicles(s.fleet));
    const at = (seconds: number) => evaluate(m, seconds);
    expect(at(0).vehicles[0]?.status).toBe('loading');
    expect(at(1799).vehicles[0]?.status).toBe('loading');
    expect(at(1800).vehicles[0]?.status).toBe('outbound');
    expect(at(2520).vehicles[0]?.status).toBe('delivering');
    const done = p.trips[0]!.phases.unload.endHours * 3600;
    expect(at(done - 0.01).deliveredBySite.get('s1') ?? 0).toBe(0);
    expect(at(done).deliveredBySite.get('s1')).toBe(10);
    expect(at(done + 1).vehicles[0]?.status).toBe('returning');
    const early = at(100);
    at(m.endSeconds);
    expect(at(100)).toEqual(early); // seeking backwards
  });
  it('zero-duration phases are kept and cause no gaps or NaN', () => {
    const z = planScenario(scenario({ settings: handling(0, 0) }), new Map([[legKey('depot', 's1', 80), { outbound: roadLeg(0), inbound: roadLeg(0) }]]), 1);
    const t = z.trips[0]!;
    expect(PHASE_KINDS.every((k) => t.phases[k].startHours === 0 && t.phases[k].endHours === 0)).toBe(true);
    expect(z.metrics.finalDeliveryHours).toBe(0);
    const onlyHandling = planScenario(scenario({ settings: handling(0, 30) }), new Map([[legKey('depot', 's1', 80), { outbound: roadLeg(0), inbound: roadLeg(0) }]]), 1);
    expect(onlyHandling.trips[0]?.phases.unload.endHours).toBe(0.5);
    expect(onlyHandling.trips[0]?.endHours).toBe(0.5);
  });
  it('no deliveries means no final delivery time', () => {
    const none = planScenario(scenario({ fleet: [truck('t', 0, 1000, 100, 100)] }), new Map(), 1);
    expect(none.metrics.finalDeliveryHours).toBeNull();
  });
  it('vehicles never overlap and the result is deterministic for several fleet sizes', () => {
    const big = load(southeast);
    const withHandling = { ...big, settings: handling(25, 20) };
    for (const count of [0, 1, 3, 12]) {
      const variant = { ...withHandling, fleet: withHandling.fleet.map((v) => ({ ...v, count })) };
      const a = planScenario(variant, geodesicLegs(variant), 1);
      expect(planScenario(variant, geodesicLegs(variant), 1)).toEqual(a);
      assertSound(variant, a);
      if (count === 0) expect(a.trips).toEqual([]);
    }
  });
});

describe('priorities', () => {
  const catalogue = (waterPriority: Priority, medPriority: Priority) =>
    [{ ...item('water', 500, 1), priority: waterPriority }, { ...item('med', 100, 1), priority: medPriority }];
  const two = (a: Priority, b: Priority, water: Priority = 2, med: Priority = 2) => scenario({
    catalogue: catalogue(water, med), sites: [site('s1', a, [['water', 4]]), site('s2', b, [['water', 2], ['med', 5]])],
  });
  const order = (s: Scenario) => planScenario(s, legsFor(['s1', 's2'], 10), 1);

  it('equal priorities serve sites in id order', () => {
    expect(order(two(2, 2)).trips.map((t) => t.siteId)).toEqual(['s1', 's1', 's2', 's2']);
  });
  it('a high-priority destination is assigned first', () => {
    const p = order(two(3, 1));
    expect(p.trips[0]?.siteId).toBe('s2');
    expect(p.trips.at(-1)?.siteId).toBe('s1');
    assertSound(two(3, 1), p);
  });
  it('a high-priority item pulls its site forward and is loaded first', () => {
    const s = two(2, 2, 2, 1);
    const p = order(s);
    expect(p.trips[0]?.siteId).toBe('s2');
    expect(p.trips[0]?.load[0]).toEqual({ itemId: 'med', quantity: 5 });
    expect(p.trips[1]?.siteId).toBe('s1'); // once medicine is allocated, the tie returns to id order
    assertSound(s, p);
  });
  it('site priority outranks item priority', () => {
    expect(order(two(1, 2, 2, 1)).trips[0]?.siteId).toBe('s1');
  });
  it('prefers a vehicle able to carry the most urgent cargo over an earlier return', () => {
    const s = scenario({
      catalogue: [{ ...item('heavy', 900, 1), priority: 1 }, { ...item('light', 10, 0.1), priority: 3 }],
      sites: [site('s1', 2, [['heavy', 1], ['light', 5]])],
      fleet: [truck('big', 1, 1000, 100, 100, 20), truck('fast', 1, 100, 100, 100, 100)],
    });
    const p = planScenario(s, legsFor(['s1'], 10), 1);
    expect(p.trips[0]?.vehicleInstanceId).toBe('big#1');
    assertSound(s, p);
  });
  it('reports unfittable high-priority cargo and still delivers the rest', () => {
    const s = scenario({ catalogue: [{ ...item('huge', 9999, 1), priority: 1 }, item('a', 100, 1)], sites: [site('s1', 1, [['huge', 1], ['a', 3]])] });
    const p = planScenario(s, legsFor(['s1'], 10), 1);
    expect(p.unallocated).toEqual([expect.objectContaining({ itemId: 'huge', quantity: 1, reason: expect.stringMatching(/payload/) })]);
    expect(p.metrics.deliveredUnits).toBe(3);
    assertSound(s, p);
  });
});
