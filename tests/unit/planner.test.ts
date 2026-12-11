import { describe, expect, it } from 'vitest';
import { buildCandidateLoad } from '../../src/domain/load-planner';
import { legKey, PlanningError, type LegMap, type Scenario } from '../../src/domain/model';
import { planScenario } from '../../src/domain/scheduler';
import { item, legsFor, roadLeg, scenario, truck } from '../fixtures/helpers';

const cat = (...items: ReturnType<typeof item>[]) => new Map(items.map((i) => [i.id, i]));

describe('candidate load: independent capacity dimensions', () => {
  it('mass limits', () => {
    const l = buildCandidateLoad(cat(item('a', 300, 0.1)), new Map([['a', 10]]), truck('t', 1, 1000, 100, 100));
    expect(l?.lines).toEqual([{ itemId: 'a', quantity: 3 }]); // floor(1000/300)
  });
  it('volume limits', () => {
    const l = buildCandidateLoad(cat(item('a', 1, 2)), new Map([['a', 10]]), truck('t', 1, 1000, 7, 100));
    expect(l?.lines).toEqual([{ itemId: 'a', quantity: 3 }]);
  });
  it('slots limit; zero-slot items ignore slots', () => {
    const l = buildCandidateLoad(cat(item('p', 1, 0.1, 1), item('z', 1, 0.1, 0)), new Map([['p', 10], ['z', 4]]), truck('t', 1, 1000, 100, 3));
    expect(l?.lines.find((x) => x.itemId === 'p')?.quantity).toBe(3);
    expect(l?.lines.find((x) => x.itemId === 'z')?.quantity).toBe(4);
  });
  it('null slots/volume are not modelled; zero slots forbids slot-bearing cargo', () => {
    expect(buildCandidateLoad(cat(item('p', 1, 0.1, 5)), new Map([['p', 7]]), truck('t', 1, 1000, null, null))?.lines[0]?.quantity).toBe(7);
    expect(buildCandidateLoad(cat(item('p', 1, 0.1, 1)), new Map([['p', 7]]), truck('t', 1, 1000, 100, 0))).toBeNull();
  });
  it('exact fits are accepted and floating rounding does not lose a unit', () => {
    const l = buildCandidateLoad(cat(item('a', 0.1, 0.1)), new Map([['a', 100]]), truck('t', 1, 10, 10, null)); // 100 * 0.1 = 10.000000000000002
    expect(l?.units).toBe(100);
  });
  it('skips non-fitting items and keeps scanning (combined constraints)', () => {
    const l = buildCandidateLoad(cat(item('big', 900, 1), item('small', 50, 1)), new Map([['big', 2], ['small', 5]]), truck('t', 1, 1000, 100, null));
    expect(l?.lines).toEqual([{ itemId: 'big', quantity: 1 }, { itemId: 'small', quantity: 2 }]);
  });
  it('never exceeds any limit and never returns an empty load', () => {
    for (let mass = 1; mass <= 40; mass += 3) {
      const l = buildCandidateLoad(cat(item('a', mass, 0.7, 1)), new Map([['a', 50]]), truck('t', 1, 100, 6, 5));
      if (l) { expect(l.use.massKg).toBeLessThanOrEqual(100); expect(l.use.volumeM3).toBeLessThanOrEqual(6 + 1e-9); expect(l.use.slots).toBeLessThanOrEqual(5); expect(l.units).toBeGreaterThan(0); }
    }
  });
});

describe('planScenario', () => {
  // Hand calculation: 10 x 100 kg, payload 1000 => one trip of 10 units; 10 km each way at 50 km/h => 0.4 h.
  it('hand-calculated single trip', () => {
    const p = planScenario(scenario(), legsFor(['s1'], 10), 1);
    expect(p.trips).toHaveLength(1);
    expect(p.trips[0]?.load).toEqual([{ itemId: 'a', quantity: 10 }]);
    expect(p.metrics.makespanHours).toBeCloseTo(0.4, 12);
    expect(p.metrics.totalDistanceKm).toBe(20);
    expect(p.metrics.utilisation.mass.ratio).toBeCloseTo(1, 12);
    expect(p.unallocated).toEqual([]);
  });

  it('repeat trips on one vehicle run sequentially without overlap', () => {
    // 25 x 100 kg, payload 1000 => trips of 10,10,5 (one vehicle) => 3 x 0.4 h
    const s = scenario({ sites: [{ id: 's1', name: 'S1', location: { lat: 1, lon: 1 }, demand: [{ itemId: 'a', quantity: 25 }], priority: 2 }] });
    const p = planScenario(s, legsFor(['s1'], 10), 1);
    expect(p.trips.map((t) => t.load[0]?.quantity)).toEqual([10, 10, 5]);
    expect(p.trips.map((t) => t.startHours)).toEqual([0, 0.4, 0.8].map((x) => expect.closeTo(x, 12)));
    expect(p.metrics.makespanHours).toBeCloseTo(1.2, 12);
    expect(p.metrics.totalDriveHours).toBeCloseTo(1.2, 12);
  });

  it('two identical vehicles finish no later than one; total drive time unchanged', () => {
    const base = scenario({ sites: [{ id: 's1', name: 'S1', location: { lat: 1, lon: 1 }, demand: [{ itemId: 'a', quantity: 40 }], priority: 2 }] });
    const one = planScenario(base, legsFor(['s1'], 10), 1);
    const two = planScenario({ ...base, fleet: [truck('t', 2, 1000, 100, 100)] }, legsFor(['s1'], 10), 1);
    expect(two.metrics.makespanHours).toBeLessThanOrEqual(one.metrics.makespanHours);
    expect(two.metrics.makespanHours).toBeCloseTo(0.8, 12); // 4 trips over 2 vehicles
    expect(two.metrics.totalDriveHours).toBeCloseTo(one.metrics.totalDriveHours, 12);
    expect(new Set(two.trips.map((t) => t.vehicleInstanceId)).size).toBe(2);
  });

  it('heterogeneous fleet prefers the earliest finish', () => {
    const s = scenario({ catalogue: [item('a', 100, 1)], fleet: [truck('fast', 1, 500, 100, 100, 100), truck('slow', 1, 1000, 100, 100, 10)],
      sites: [{ id: 's1', name: 'S1', location: { lat: 1, lon: 1 }, demand: [{ itemId: 'a', quantity: 10 }], priority: 2 }] });
    const p = planScenario(s, legsFor(['s1'], 10), 1);
    expect(p.trips[0]?.vehicleInstanceId).toBe('fast#1'); // 0.2 h beats 2 h
    expect(p.unallocated).toEqual([]);
  });

  it('conserves demand per (site,item), reports physically impossible units with reasons', () => {
    const s = scenario({ catalogue: [item('a', 100, 1), item('huge', 5000, 1)], sites: [
      { id: 's1', name: 'S1', location: { lat: 1, lon: 1 }, demand: [{ itemId: 'a', quantity: 7 }, { itemId: 'huge', quantity: 2 }], priority: 2 },
      { id: 's2', name: 'S2', location: { lat: 2, lon: 2 }, demand: [{ itemId: 'a', quantity: 3 }], priority: 2 }] });
    const p = planScenario(s, legsFor(['s1', 's2'], 5), 1);
    expect(p.unallocated).toEqual([expect.objectContaining({ siteId: 's1', itemId: 'huge', quantity: 2 })]);
    expect(p.unallocated[0]?.reason).toMatch(/payload/);
    const delivered = (site: string, id: string) => p.trips.filter((t) => t.siteId === site).flatMap((t) => t.load).filter((l) => l.itemId === id).reduce((n, l) => n + l.quantity, 0);
    expect(delivered('s1', 'a')).toBe(7);
    expect(delivered('s2', 'a')).toBe(3);
  });

  it('zero demand and no active fleet produce no trips and no NaN', () => {
    const none = planScenario(scenario({ sites: [{ id: 's1', name: 'S1', location: { lat: 1, lon: 1 }, demand: [], priority: 2 }] }), new Map(), 1);
    expect(none.trips).toEqual([]);
    expect(none.metrics.makespanHours).toBe(0);
    expect(none.metrics.utilisation.mass.ratio).toBeNull();
    const nofleet = planScenario(scenario({ fleet: [truck('t', 0, 1000, 100, 100)] }), new Map(), 1);
    expect(nofleet.trips).toEqual([]);
    expect(nofleet.unallocated[0]?.reason).toMatch(/no active vehicles/);
  });

  it('unavailable route leaves cargo unallocated rather than scheduled', () => {
    const legs: LegMap = new Map([[legKey('depot', 's1', 80), { outbound: { status: 'unavailable', source: 'osrm', reason: 'NoRoute' }, inbound: roadLeg(5) }]]);
    const p = planScenario(scenario(), legs, 1);
    expect(p.trips).toEqual([]);
    expect(p.unallocated).toEqual([expect.objectContaining({ quantity: 10, reason: expect.stringMatching(/no road route/) })]);
  });

  it('is deterministic and does not mutate its input', () => {
    const s = scenario({ sites: [{ id: 's1', name: 'S1', location: { lat: 1, lon: 1 }, demand: [{ itemId: 'a', quantity: 33 }], priority: 2 }], fleet: [truck('t', 3, 700, 100, 100)] });
    const before = JSON.stringify(s);
    const a = planScenario(s, legsFor(['s1'], 12), 1);
    const b = planScenario(s, legsFor(['s1'], 12), 1);
    expect(a).toEqual(b);
    expect(JSON.stringify(s)).toBe(before);
  });

  it('asymmetric directed legs are summed separately', () => {
    const legs: LegMap = new Map([[legKey('depot', 's1', 80), { outbound: roadLeg(10), inbound: roadLeg(30) }]]);
    const p = planScenario(scenario(), legs, 1);
    expect(p.trips[0]?.distanceKm).toBe(40);
    expect(p.trips[0]?.driveHours).toBeCloseTo(0.8, 12);
  });

  it('rejects an unready scenario explicitly', () => {
    expect(() => planScenario(scenario({ depot: null }), new Map(), 1)).toThrow(PlanningError);
  });

  it('warns when volume or slots are not modelled', () => {
    const p = planScenario(scenario({ fleet: [truck('t', 1, 1000, null, null)] }), legsFor(['s1'], 1), 1);
    expect(p.warnings.join(' ')).toMatch(/volume is not modelled/);
    expect(p.metrics.utilisation.volume.ratio).toBeNull();
  });

  it('estimated legs are counted and flagged', () => {
    const est = { status: 'estimate' as const, geometry: [{ lat: 0, lon: 0 }, { lat: 0, lon: 1 }], distanceKm: 10, source: 'geodesic' as const, reason: 'test' };
    const p = planScenario(scenario(), new Map([[legKey('depot', 's1', 80), { outbound: est, inbound: est }]]), 1);
    expect(p.metrics.estimatedTrips).toBe(1);
    expect(p.warnings.join(' ')).toMatch(/straight-line/);
  });

  it('generated small cases always conserve and respect capacity', () => {
    let seed = 12345;
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
    for (let k = 0; k < 40; k++) {
      const items = [item('a', 10 + rnd(300), 0.1 + rnd(20) / 10, rnd(3)), item('b', 5 + rnd(200), 0.1 + rnd(10) / 10, rnd(2))];
      const s: Scenario = scenario({ catalogue: items, fleet: [truck('x', 1 + rnd(3), 500 + rnd(2000), rnd(2) ? 5 + rnd(20) : null, rnd(2) ? rnd(8) : null, 40 + rnd(40))],
        sites: [1, 2, 3].map((n) => ({ id: `s${n}`, name: `s${n}`, location: { lat: n, lon: n }, demand: [{ itemId: 'a', quantity: rnd(60) }, { itemId: 'b', quantity: rnd(60) }], priority: 2 })) });
      const p = planScenario(s, legsFor(['s1', 's2', 's3'], 3 + rnd(30)), 1); // invariants are asserted inside
      for (const t of p.trips) expect(t.load.length).toBeGreaterThan(0);
    }
  });
});
