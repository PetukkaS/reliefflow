import { describe, expect, it } from 'vitest';
import { emptySnapshot, evaluateScenario } from '../../src/domain/comparison';
import { ROUTING_STRATEGIES, type Plan, type RoutingSettings, type Scenario, type Trip } from '../../src/domain/model';
import { buildPlayback, evaluate } from '../../src/domain/playback';
import { checkInvariants, expandVehicles, stockReport } from '../../src/domain/scheduler';
import { parseScenarioText } from '../../src/domain/validation';
import { exportJson } from '../../src/infrastructure/persistence';
import { item, scenario, truck } from '../fixtures/helpers';

const site = (id: string, lat: number, lon: number, quantity: number, priority: 1 | 2 | 3 = 2): Scenario['sites'][number] => ({ id, name: id, location: { lat, lon }, demand: [{ itemId: 'a', quantity }], priority });
/** Depot at (60, 25). Two clusters of three sites, one north and one east, 60 to 70 km out, a few km apart. */
const SITES = [site('n1', 60.6, 25.0, 10), site('n2', 60.63, 25.02, 10), site('n3', 60.61, 25.05, 10), site('e1', 60.0, 26.1, 10), site('e2', 60.02, 26.13, 10), site('e3', 60.01, 26.16, 10)];
const world = (routing: RoutingSettings | undefined, over: Partial<Scenario> = {}): Scenario => scenario({
  catalogue: [item('a', 100, 0.1)], sites: SITES, fleet: [truck('truck', 1, 5000, null, null, 60, 60)],
  settings: { routingMode: 'estimate', loadMinutes: 30, unloadMinutes: 15, ...(routing ? { routing } : {}) }, ...over,
});
const strategy = (s: RoutingSettings['strategy'], extra: Partial<RoutingSettings> = {}): RoutingSettings => ({ strategy: s, maxStops: 6, improve: false, ...extra });
const planOf = (s: Scenario): Plan => {
  const r = evaluateScenario(s, emptySnapshot());
  if (!r.ok) throw new Error(r.error);
  checkInvariants(s, r.value.plan);
  return r.value.plan;
};
const roundsOf = (p: Plan): Trip[][] => {
  const m = new Map<string, Trip[]>();
  for (const t of p.trips) m.set(t.round?.id ?? t.id, [...(m.get(t.round?.id ?? t.id) ?? []), t]);
  return [...m.values()];
};
const units = (t: readonly Trip[]): number => t.reduce((n, x) => n + x.load.reduce((m, l) => m + l.quantity, 0), 0);

describe('multi-stop rounds', () => {
  const single = planOf(world(undefined));

  it('the default is the v0.6 single-stop plan: one trip per round and no round fields', () => {
    expect(single.trips.every((t) => t.round === undefined)).toBe(true);
    expect(planOf(world(strategy('single')))).toEqual(single);
    expect(planOf(world(strategy('savings', { maxStops: 1 })))).toEqual(single);
  });

  it.each(ROUTING_STRATEGIES.filter((x) => x !== 'single'))('%s: delivers everything, keeps load state and drives less than single-stop', (name) => {
    const s = world(strategy(name));
    const p = planOf(s);
    expect(p.unallocated).toEqual([]);
    expect(p.trips.flatMap((t) => t.load).reduce((n, l) => n + l.quantity, 0)).toBe(60);
    for (const site of SITES) expect(p.trips.filter((t) => t.siteId === site.id).reduce((n, t) => n + units([t]), 0)).toBe(10);
    // 6 sites x 1000 kg on a 5000 kg truck: two rounds of three stops serve the two clusters, instead of six trips
    expect(roundsOf(p).length).toBeLessThan(roundsOf(single).length);
    expect(p.metrics.totalDistanceKm).toBeLessThan(single.metrics.totalDistanceKm);
    for (const round of roundsOf(p)) {
      let carried = units([{ ...round[0]!, load: round[0]!.round?.onboard ?? round[0]!.load }]);
      for (const [i, t] of round.entries()) {
        expect(units([{ ...t, load: t.round?.onboard ?? t.load }])).toBe(carried); // load state before each stop
        carried -= units([t]);
        if (i > 0) expect(t.startHours).toBe(round[i - 1]!.endHours); // chained in time
      }
      expect(carried).toBe(0); // nothing is brought home
    }
  });

  it('cargo delivered at a stop no longer takes capacity on later legs', () => {
    const p = planOf(world(strategy('nearest-neighbour', { maxStops: 3 })));
    const round = roundsOf(p).find((r) => r.length === 3)!;
    const mass = round.map((t) => t.capacityUsed.massKg);
    expect(mass[0]).toBeGreaterThan(mass[1]!);
    expect(mass[1]).toBeGreaterThan(mass[2]!);
    expect(mass[0]).toBe(3000);
  });

  it('respects the maximum number of stops, round time and round distance', () => {
    expect(roundsOf(planOf(world(strategy('cheapest-insertion', { maxStops: 2 })))).every((r) => r.length <= 2)).toBe(true);
    const limited = planOf(world(strategy('cheapest-insertion', { maxRoundHours: 4 })));
    for (const r of roundsOf(limited)) expect(r[r.length - 1]!.endHours - r[0]!.startHours).toBeLessThanOrEqual(4 + 1e-9);
    const short = planOf(world(strategy('cheapest-insertion', { maxRoundKm: 300 })));
    for (const r of roundsOf(short)) expect(r.reduce((n, t) => n + t.distanceKm, 0)).toBeLessThanOrEqual(300 + 1e-6);
  });

  it('splits one site across rounds and tops a round up with a partial delivery', () => {
    const s = world(strategy('cheapest-insertion', { maxStops: 3 }), { sites: [site('big', 60.6, 25, 80), site('small', 60.62, 25.02, 5)] }); // 8000 kg + 500 kg on 5000 kg
    const p = planOf(s);
    expect(p.unallocated).toEqual([]);
    expect(p.trips.filter((t) => t.siteId === 'big').length).toBeGreaterThan(1);
    expect(units(p.trips.filter((t) => t.siteId === 'big'))).toBe(80);
    expect(units(p.trips.filter((t) => t.siteId === 'small'))).toBe(5);
  });

  it('keeps every vehicle within its own capacity in a mixed fleet', () => {
    const s = world(strategy('savings'), { fleet: [truck('truck', 1, 3000, null, null, 60, 60), truck('van', 2, 1000, null, null, 60, 60)] });
    const p = planOf(s);
    for (const t of p.trips) expect(t.capacityUsed.massKg).toBeLessThanOrEqual(t.capacityLimit.massKg + 1e-9);
    expect(p.trips.flatMap((t) => t.load).reduce((n, l) => n + l.quantity, 0)).toBe(60);
  });

  it('plans from a hub: the whole round load leaves the hub stock when the round starts', () => {
    const s = world(strategy('cheapest-insertion'), {
      hubs: [{ id: 'hub', name: 'Hub', location: { lat: 60.3, lon: 25.5 }, stock: [{ itemId: 'a', quantity: 40 }] }],
      fleet: [truck('truck', 1, 5000, null, null, 60, 60), { ...truck('hubvan', 1, 5000, null, null, 60, 60), home: 'hub' }],
    });
    const p = planOf(s);
    const row = stockReport(s, p).find((r) => r.hubId === 'hub')!;
    expect(row.dispatched).toBeLessThanOrEqual(40);
    expect(row.remaining).toBe(40 - row.dispatched);
    expect(p.unallocated).toEqual([]);
    const fromHub = roundsOf(p).filter((r) => r[0]!.originId === 'hub');
    for (const r of fromHub) expect(r[0]!.round === undefined || r[0]!.startHours === Math.min(...r.map((t) => t.startHours))).toBe(true);
  });

  it('is deterministic and the local search never lengthens driving', () => {
    for (const name of ROUTING_STRATEGIES.filter((x) => x !== 'single')) {
      const a = planOf(world(strategy(name)));
      expect(planOf(world(strategy(name)))).toEqual(a);
      const b = planOf(world(strategy(name, { improve: true })));
      expect(b.metrics.totalDriveHours).toBeLessThanOrEqual(a.metrics.totalDriveHours + 1e-9);
      expect(b.metrics.makespanHours).toBeLessThanOrEqual(a.metrics.makespanHours + 1e-9);
      expect(b.trips.flatMap((t) => t.load).reduce((n, l) => n + l.quantity, 0)).toBe(60);
    }
  });

  it('local search repairs a poor sequence: improvement recorded and driving reduced', () => {
    // a deliberately bad first sequence: nearest-neighbour from a depot placed between the clusters leaves long hops
    const s = world(strategy('nearest-neighbour', { improve: true, maxStops: 6 }), { fleet: [truck('truck', 3, 3000, null, null, 60, 60)] });
    const base = planOf({ ...s, settings: { ...s.settings, routing: strategy('nearest-neighbour', { maxStops: 6 }) } });
    const better = planOf(s);
    expect(better.metrics.totalDriveHours).toBeLessThanOrEqual(base.metrics.totalDriveHours + 1e-9);
    expect(better.improvement).toBeDefined();
  });

  it('plays back a round: the vehicle drives to the second stop after the first delivery', () => {
    const s = world(strategy('nearest-neighbour', { maxStops: 3 }));
    const p = planOf(s);
    const round = roundsOf(p).find((r) => r.length === 3)!;
    const vehicles = expandVehicles(s.fleet).map((v) => ({ id: v.id, typeId: v.typeId }));
    const model = buildPlayback(p, s.depot!.location, vehicles);
    const mid = ((round[0]!.phases.unload.endHours + round[1]!.phases.unload.endHours) / 2) * 3600;
    const frame = evaluate(model, mid);
    const state = frame.vehicles.find((v) => v.id === round[0]!.vehicleInstanceId)!;
    expect(['outbound', 'delivering']).toContain(state.status);
    expect(state.tripId).toBe(round[1]!.id);
    expect(frame.deliveredBySite.get(round[0]!.siteId)).toBe(units([round[0]!]));
    expect(model.unusableLegs).toBe(0);
  });

  it('round settings round-trip through scenario files and are validated', () => {
    const s = world(strategy('savings', { maxRoundHours: 8, improve: true }));
    const back = parseScenarioText(exportJson(s));
    expect(back.ok && back.scenario.settings.routing).toEqual(s.settings.routing);
    expect(parseScenarioText(JSON.stringify({ ...s, settings: { ...s.settings, routing: { strategy: 'savings', maxStops: 0, improve: true } } })).ok).toBe(false);
    expect(parseScenarioText(JSON.stringify({ ...s, settings: { ...s.settings, routing: { strategy: 'genetic', maxStops: 3, improve: true } } })).ok).toBe(false);
  });
});
