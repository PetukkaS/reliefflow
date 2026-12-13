import { describe, expect, it } from 'vitest';
import { createApp } from '../../src/application/app';
import { compareScenarios, evaluateScenario, fleetSensitivity } from '../../src/domain/comparison';
import { computeMeasures, measuresOf, validHorizon, type DeliveryEvent } from '../../src/domain/measures';
import type { Priority, Scenario } from '../../src/domain/model';
import { planScenario } from '../../src/domain/scheduler';
import { item, legsFor, scenario, truck } from '../fixtures/helpers';

const loc = { lat: 60.1, lon: 25 };
const site = (id: string, priority: Priority, demand: [string, number][]) => ({ id, name: id, location: loc, priority, demand: demand.map(([itemId, quantity]) => ({ itemId, quantity })) });
const at = (hours: number, siteId: string, itemId: string, quantity: number): DeliveryEvent => ({ hours, siteId, itemId, quantity });
const base = (sites: Scenario['sites']): Scenario => scenario({ catalogue: [{ ...item('a', 1, 0.001), priority: 2 }, { ...item('b', 1, 0.001), priority: 1 }, { ...item('c', 1, 0.001), priority: 3 }], sites });

describe('service measures, hand-calculated', () => {
  // horizon 10 h. s1 (priority 1): 10 of a -> unit priority 1. s2 (priority 2): 10 of a (unit priority 2) and 5 of b (item priority 1 -> unit priority 1).
  // s3 (priority 3): 4 of c (item priority 3) -> unit priority 3. A unit takes the more urgent of its site and item priority.
  const s = base([site('s1', 1, [['a', 10]]), site('s2', 2, [['a', 10], ['b', 5]]), site('s3', 3, [['c', 4]])]);
  const deliveries = [at(2, 's1', 'a', 6), at(5, 's1', 'a', 4), at(8, 's2', 'a', 10), at(12, 's2', 'b', 5)];
  const m = computeMeasures(s, deliveries, 10);

  it('waiting proxy per priority and in total (unit-hours)', () => {
    // priority 1: 6x2 + 4x5 + 5x min(12,10) = 12 + 20 + 50 = 82 ; priority 2: 10x8 = 80 ; priority 3: 4 undelivered x 10 = 40
    expect(m.proxy.byPriority[1]).toEqual({ requested: 15, delivered: 10, unitHours: 82 });
    expect(m.proxy.byPriority[2]).toEqual({ requested: 10, delivered: 10, unitHours: 80 });
    expect(m.proxy.byPriority[3]).toEqual({ requested: 4, delivered: 0, unitHours: 40 });
    expect(m.proxy.total).toEqual({ requested: 29, delivered: 20, unitHours: 202 });
  });
  it('time to 90 percent is not reached when deliveries after the horizon are the only way to get there', () => {
    expect(m.time90.all).toEqual({ requested: 29, hours: null }); // 20 of 29 units inside the horizon
    expect(m.time90.priority1).toEqual({ requested: 15, hours: null }); // 10 of 15 inside the horizon, the other 5 arrive at 12 h
  });
  it('worst-served site has the lowest delivered share inside the horizon', () => {
    expect(m.worstSite).toEqual({ siteId: 's3', requested: 4, delivered: 0, share: 0, lastDeliveryHours: null });
    expect(m.requestedUnits).toBe(29);
    expect(m.deliveredUnits).toBe(20);
  });
  it('a later horizon counts the late delivery: the same plan gives a different, hand-checked result', () => {
    const late = computeMeasures(s, deliveries, 20);
    // priority 1: 12 + 20 + 5x12 = 92 ; priority 2: 80 ; priority 3: 4x20 = 80
    expect(late.proxy.byPriority[1].unitHours).toBe(92);
    expect(late.proxy.total.unitHours).toBe(92 + 80 + 80);
    expect(late.time90.priority1).toEqual({ requested: 15, hours: 12 }); // 15 of 15 by 12 h; 90 % of 15 = 13.5 needs the last delivery
  });
  it('time to 90 percent is the arrival that first reaches the share', () => {
    const one = base([site('s1', 1, [['a', 10]])]);
    expect(computeMeasures(one, [at(2, 's1', 'a', 6), at(5, 's1', 'a', 3), at(7, 's1', 'a', 1)], 10).time90.all).toEqual({ requested: 10, hours: 5 }); // 9 of 10 = exactly 90 %
    expect(computeMeasures(one, [at(2, 's1', 'a', 6), at(5, 's1', 'a', 2), at(7, 's1', 'a', 1)], 10).time90.all).toEqual({ requested: 10, hours: 7 });
  });
  it('ties on delivered share go to the site that finished last, then to the lower id', () => {
    const t = base([site('s1', 2, [['a', 10]]), site('s2', 2, [['a', 10]])]);
    expect(computeMeasures(t, [at(3, 's1', 'a', 5), at(6, 's2', 'a', 5)], 10).worstSite).toMatchObject({ siteId: 's2', share: 0.5, lastDeliveryHours: 6 });
    expect(computeMeasures(t, [at(3, 's1', 'a', 5), at(3, 's2', 'a', 5)], 10).worstSite?.siteId).toBe('s1');
  });
  it('no demand gives no worst site and nothing to reach', () => {
    const none = base([site('s1', 2, [['a', 0]])]);
    const r = computeMeasures(none, [], 24);
    expect(r.worstSite).toBeNull();
    expect(r.time90.all).toEqual({ requested: 0, hours: null });
    expect(r.proxy.total).toEqual({ requested: 0, delivered: 0, unitHours: 0 });
  });
  it('is deterministic and does not depend on the order of the events', () => {
    expect(computeMeasures(s, [...deliveries].reverse(), 10)).toEqual(m);
    expect(computeMeasures(s, deliveries, 10)).toEqual(m);
  });
  it('rejects an invalid horizon', () => {
    expect(validHorizon(24)).toBe(true);
    for (const h of [0, -1, Number.NaN, Infinity, 721]) expect(() => computeMeasures(s, deliveries, h)).toThrow(RangeError);
  });
});

describe('service measures of planned scenarios', () => {
  it('removing every vehicle gives proxy = requested units x horizon and "not reached"', () => {
    const s = scenario({ fleet: [truck('t', 0, 1000, 100, 100)], sites: [site('s1', 1, [['a', 7]]), site('s2', 3, [['a', 5]])] });
    const plan = planScenario(s, legsFor(['s1', 's2'], 10), 1);
    expect(plan.trips).toHaveLength(0);
    for (const h of [24, 6, 100]) {
      const m = measuresOf(s, plan, h);
      expect(m.proxy.total.unitHours).toBe(12 * h);
      expect(m.time90.all.hours).toBeNull();
      expect(m.time90.priority1.hours).toBeNull();
      expect(m.deliveredUnits).toBe(0);
    }
  });
  it('measures a real plan from its recorded unload times', () => {
    const s = scenario({ sites: [site('s1', 1, [['a', 10]])] });
    const plan = planScenario(s, legsFor(['s1'], 40), 1); // 80 km/h max, no handling: out 0.5 h, one trip carries all 10 units
    expect(plan.trips).toHaveLength(1);
    const m = measuresOf(s, plan, 24);
    expect(plan.trips[0]!.phases.unload.endHours).toBeCloseTo(0.8, 9); // road legs without hours use 40 km / 50 km/h average speed
    expect(m.proxy.total.unitHours).toBeCloseTo(8, 9);
    expect(m.time90.all.hours).toBeCloseTo(0.8, 9);
    expect(m.worstSite).toMatchObject({ siteId: 's1', share: 1 });
    expect(measuresOf(s, plan, 24)).toEqual(m);
  });
});

describe('measures in results, comparison and sensitivity', () => {
  const s = scenario({ fleet: [truck('t', 2, 1000, 100, 100)], sites: [site('s1', 1, [['a', 10]]), site('s2', 3, [['a', 6]])] });
  const routes = { legs: {} };
  it('summaries carry measures for the chosen horizon, and the horizon changes only the measures', () => {
    const a = evaluateScenario(s, routes, undefined, 24);
    const b = evaluateScenario(s, routes, undefined, 48);
    if (!a.ok || !b.ok) throw new Error('plan failed');
    expect(a.value.summary.measures.horizonHours).toBe(24);
    expect(b.value.summary.measures.horizonHours).toBe(48);
    expect(a.value.plan).toEqual(b.value.plan);
    expect(a.value.summary.measures.proxy.total.requested).toBe(16);
  });
  it('comparison states when two scenarios request different amounts', () => {
    const bigger = { ...s, sites: [site('s1', 1, [['a', 10]]), site('s2', 3, [['a', 9]])] };
    const same = compareScenarios({ scenario: s, routes }, { scenario: s, routes }, 24);
    const other = compareScenarios({ scenario: s, routes }, { scenario: bigger, routes }, 24);
    expect(same.notes.some((n) => /request different amounts/.test(n))).toBe(false);
    expect(other.notes.some((n) => /request different amounts \(16 and 19 units\)/.test(n))).toBe(true);
  });
  it('sensitivity reports the measures for every count; no vehicles gives the maximum proxy', () => {
    const rows = fleetSensitivity(s, routes, 't', 0, 2, undefined, 24);
    const measured = rows.map((r) => (r.result.ok ? r.result.value.summary.measures : null));
    expect(measured[0]?.proxy.total.unitHours).toBe(16 * 24);
    expect(measured[0]?.time90.all.hours).toBeNull();
    expect(measured[2]?.proxy.total.unitHours).toBeLessThan(16 * 24);
    expect(measured[2]?.time90.all.hours).not.toBeNull();
  });
  it('the application keeps a validated horizon', () => {
    const app = createApp();
    expect(app.state.horizonHours).toBe(24);
    app.setHorizon(48);
    expect(app.state.horizonHours).toBe(48);
    app.setHorizon(0);
    expect(app.state.horizonHours).toBe(48);
    expect(app.state.message?.kind).toBe('error');
  });
});
