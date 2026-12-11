import { describe, expect, it } from 'vitest';
import { deliveryRecords, deliverySeries, overlayEntries, siteService, unitsForFraction } from '../../src/domain/analysis';
import {
  captureRoutes, compareScenarios, difference, emptySnapshot, evaluateScenario, fleetSensitivity, legsFromSnapshot, oldestCapture, pairKey, snapshotFor,
} from '../../src/domain/comparison';
import { legKey, PlanningError, type LegMap, type Scenario } from '../../src/domain/model';
import { planScenario } from '../../src/domain/scheduler';
import { item, legsFor, roadLeg, scenario, truck } from '../fixtures/helpers';

// one truck, 10 units per trip, 25 units of 'a' + 1 impossible unit of 'huge'; trip = 0.4 h, deliveries at 0.2, 0.6, 1.0 h
const s = scenario({
  catalogue: [item('a', 100, 1), item('huge', 5000, 1)],
  sites: [
    { id: 's1', name: 'S1', location: { lat: 60.1, lon: 25 }, priority: 2, demand: [{ itemId: 'a', quantity: 25 }] },
    { id: 's2', name: 'S2', location: { lat: 60.2, lon: 25 }, priority: 2, demand: [{ itemId: 'huge', quantity: 1 }] },
    { id: 's3', name: 'S3', location: { lat: 60.3, lon: 25 }, priority: 2, demand: [{ itemId: 'a', quantity: 0 }] },
  ],
});
const plan = planScenario(s, legsFor(['s1', 's2', 's3'], 10), 1);

describe('service levels from delivery events', () => {
  it('records deliveries at unload completion', () => {
    expect(deliveryRecords(plan).map((r) => [r.quantity, Number(r.hours.toFixed(6))])).toEqual([[10, 0.2], [10, 0.6], [5, 1]]);
  });
  it('series is a step function of events; incompatible units need an item', () => {
    const series = deliverySeries(s, plan, { itemId: 'a' }, 'units');
    expect(series.requested).toBe(25);
    expect(series.points.map((p) => p.delivered)).toEqual([0, 10, 20, 25]);
    const mass = deliverySeries(s, plan, {}, 'massKg');
    expect(mass.requested).toBe(7500);
    expect(mass.unallocated).toBe(5000);
    expect(mass.points.at(-1)?.delivered).toBe(2500); // never reaches the requested amount
    expect(() => deliverySeries(s, plan, {}, 'units')).toThrow();
    expect(deliverySeries(s, plan, { vehicleId: 't#1' }, 'massKg')).toMatchObject({ requested: null, unallocated: null });
  });
  it('first, fraction and completion times; unallocated demand never completes', () => {
    const [one, two, none] = siteService(s, plan, { fraction: 0.5 });
    expect(one?.firstDeliveryHours).toBeCloseTo(0.2, 9);
    expect(one?.fractionHours).toBeCloseTo(0.6, 9); // 13 of 25 units needed
    expect(one?.completionHours).toBeCloseTo(1, 9);
    expect(two).toMatchObject({ firstDeliveryHours: null, fractionHours: null, completionHours: null });
    expect(none).toMatchObject({ items: [], completionHours: null });
    expect(unitsForFraction(25, 0.5)).toBe(13);
    expect(unitsForFraction(10, 0.3)).toBe(3); // no float over-rounding
  });
});

describe('map overlay state', () => {
  const at = (seconds: number, mode: 'fulfilled' | 'remaining' | 'item' | 'first' | 'complete' = 'fulfilled', itemId?: string) =>
    overlayEntries(s, plan, { mode, timeSeconds: seconds, itemId, fraction: 0.5 });

  it('follows the playback time forwards and backwards', () => {
    expect(at(0).map((e) => [e.state, e.value])).toEqual([['waiting', '0%'], ['never', '0%'], ['no-demand', '–']]);
    expect(at(720)[0]).toMatchObject({ state: 'partial', value: '40%' }); // exactly at the first delivery
    expect(at(3600)[0]).toMatchObject({ state: 'complete', value: '100%' });
    expect(at(0)[0]).toMatchObject({ state: 'waiting', value: '0%' });
  });
  it('never presents unallocated demand as complete', () => {
    const end = at(1e9)[1];
    expect(end).toMatchObject({ state: 'never', incomplete: true, value: '0%' });
    expect(at(1e9, 'complete')[1]).toMatchObject({ value: 'never', incomplete: true });
    const partial = scenario({ catalogue: s.catalogue, sites: [{ ...s.sites[0]!, demand: [{ itemId: 'a', quantity: 5 }, { itemId: 'huge', quantity: 1 }] }] });
    const p = planScenario(partial, legsFor(['s1'], 10), 1);
    expect(overlayEntries(partial, p, { mode: 'complete', timeSeconds: 1e9, fraction: 1 })[0]).toMatchObject({ state: 'partial', incomplete: true, value: 'never' });
  });
  it('time values are fixed while the reached state follows the clock', () => {
    expect(at(0, 'first')[0]).toMatchObject({ value: '0:12', state: 'waiting', bin: 0 });
    expect(at(0, 'complete')[0]?.value).toBe('1:00');
  });
  it('item availability and remaining quantities', () => {
    expect(at(2161, 'item', 'a')[0]).toMatchObject({ value: '20/25', state: 'partial' });
    expect(at(2161, 'item', 'a')[1]).toMatchObject({ state: 'no-demand' });
    expect(at(2161, 'remaining', 'a')[0]?.value).toBe('5');
    expect(at(0, 'remaining')[0]?.value).toBe('2.5 t');
  });
});

describe('route snapshots and comparison', () => {
  const road: Scenario = { ...scenario(), settings: { routingMode: 'road', loadMinutes: 0, unloadMinutes: 0 } };
  const legs: LegMap = new Map([[legKey('depot', 's1', 80), { outbound: roadLeg(30), inbound: roadLeg(40) }]]);
  const snapshot = captureRoutes(emptySnapshot(), road, legs, '2026-12-02T00:00:00Z', 'test-provider');

  it('stores road distances without geometry and reuses them', () => {
    const capturedAt = '2026-12-02T00:00:00Z';
    expect(Object.values(snapshot.legs)).toEqual([{ status: 'road', distanceKm: 30, capturedAt, provider: 'test-provider' }, { status: 'road', distanceKm: 40, capturedAt, provider: 'test-provider' }]);
    expect(oldestCapture(snapshot)).toBe(capturedAt);
    const r = legsFromSnapshot(road, snapshot);
    expect(r.provenance).toEqual({ road: 2, estimate: 0, unavailable: 0 });
    expect(evaluateScenario(road, snapshot)).toMatchObject({ ok: true, value: { summary: { distanceKm: 70 } } });
    expect(snapshotFor({ ...road, sites: [] }, snapshot)).toEqual(emptySnapshot());
  });
  it('estimate mode ignores stored road legs; missing road legs are estimated and flagged', () => {
    expect(legsFromSnapshot(scenario(), snapshot).provenance).toEqual({ road: 0, estimate: 2, unavailable: 0 });
    const c = compareScenarios({ scenario: road, routes: emptySnapshot() }, { scenario: road, routes: emptySnapshot() });
    expect(c.notes.join(' ')).toMatch(/no stored road route/);
  });
  it('keeps unavailable routes unavailable', () => {
    const none = captureRoutes(emptySnapshot(), road, new Map([[legKey('depot', 's1', 80), { outbound: { status: 'unavailable', source: 'osrm', reason: 'x' }, inbound: roadLeg(1) }]]), 'now', 'test-provider');
    const e = evaluateScenario(road, none);
    expect(e).toMatchObject({ ok: true, value: { summary: { trips: 0, fleetCompletionHours: null, finalDeliveryHours: null, vehicleUtilisation: null } } });
    expect(e.ok && e.value.plan.unallocated[0]?.reason).toMatch(/no road route/);
  });
  it('uses one distance per connection on both sides and says when stored routes conflict', () => {
    const other = captureRoutes(emptySnapshot(), road, new Map([[legKey('depot', 's1', 80), { outbound: roadLeg(99), inbound: roadLeg(40) }]]), 'later', 'test-provider');
    const c = compareScenarios({ scenario: road, routes: snapshot }, { scenario: road, routes: other });
    expect(c.baseline.ok && c.other.ok && [c.baseline.value.summary.distanceKm, c.other.value.summary.distanceKm]).toEqual([70, 70]);
    expect(c.notes).toEqual([expect.stringMatching(/Stored road routes differ for 1/)]);
  });
  it('identifies differing assumptions', () => {
    const moved: Scenario = { ...road, depot: { ...road.depot!, location: { lat: 61, lon: 25 } }, settings: { routingMode: 'estimate', loadMinutes: 10, unloadMinutes: 0 } };
    const notes = compareScenarios({ scenario: road, routes: snapshot }, { scenario: moved, routes: emptySnapshot() }).notes.join(' ');
    expect(notes).toMatch(/Routing mode differs/);
    expect(notes).toMatch(/depot location/);
    expect(notes).toMatch(/Handling times differ/);
    expect(pairKey({ lat: 1, lon: 2 }, { lat: 3, lon: 4 })).not.toBe(pairKey({ lat: 3, lon: 4 }, { lat: 1, lon: 2 }));
  });
  it('computes differences only where meaningful', () => {
    expect(difference(10, 15)).toEqual({ absolute: 5, percent: 50 });
    expect(difference(10, 5)).toEqual({ absolute: -5, percent: -50 });
    expect(difference(0, 5)).toEqual({ absolute: 5, percent: null });
    expect(difference(null, 5)).toEqual({ absolute: null, percent: null });
  });
  it('compares two fleets with correct figures and notes unequal delivery', () => {
    const base = scenario({ sites: [{ ...scenario().sites[0]!, demand: [{ itemId: 'a', quantity: 40 }] }] });
    const more = { ...base, fleet: [truck('t', 2, 1000, 100, 100)] };
    const c = compareScenarios({ scenario: base, routes: emptySnapshot() }, { scenario: more, routes: emptySnapshot() });
    if (!c.baseline.ok || !c.other.ok) throw new Error('plans expected');
    const d = difference(c.baseline.value.summary.fleetCompletionHours, c.other.value.summary.fleetCompletionHours);
    expect(d.percent).toBeCloseTo(-50, 9);
    expect(c.baseline.value.summary.vehicleUtilisation).toBeCloseTo(1, 9);
    expect(c.notes).toEqual(['Fleet differs.']);
    const none = compareScenarios({ scenario: base, routes: emptySnapshot() }, { scenario: { ...base, fleet: [truck('t', 0, 1000, 100, 100)] }, routes: emptySnapshot() });
    expect(none.notes.join(' ')).toMatch(/not like-for-like/);
  });
  it('reports a scenario that cannot be planned instead of throwing', () => {
    expect(evaluateScenario(scenario({ depot: null }), emptySnapshot())).toMatchObject({ ok: false });
  });
});

describe('fleet sensitivity', () => {
  const base = scenario({ sites: [{ ...scenario().sites[0]!, demand: [{ itemId: 'a', quantity: 40 }] }] });

  it('replans each count without changing the scenario', () => {
    const before = JSON.stringify(base);
    const rows = fleetSensitivity(base, emptySnapshot(), 't', 0, 4);
    expect(rows.map((r) => r.count)).toEqual([0, 1, 2, 3, 4]);
    const values = rows.map((r) => (r.result.ok ? r.result.value.summary : null));
    expect(values[0]).toMatchObject({ trips: 0, fleetCompletionHours: null, unallocated: { massKg: 4000 } });
    expect(values.slice(1).every((v) => v?.trips === 4 && v.unallocated.massKg === 0)).toBe(true);
    expect(values[4]!.fleetCompletionHours!).toBeCloseTo(values[1]!.fleetCompletionHours! / 4, 9);
    expect(JSON.stringify(base)).toBe(before);
  });
  it('bounds the range, the total fleet and the vehicle type', () => {
    expect(() => fleetSensitivity(base, emptySnapshot(), 't', 0, 21)).toThrow(PlanningError);
    expect(() => fleetSensitivity(base, emptySnapshot(), 't', 3, 2)).toThrow(PlanningError);
    expect(() => fleetSensitivity(base, emptySnapshot(), 't', 0.5, 2)).toThrow(PlanningError);
    expect(() => fleetSensitivity(base, emptySnapshot(), 't', 100, 101)).toThrow(PlanningError);
    expect(() => fleetSensitivity(base, emptySnapshot(), 'nope', 0, 1)).toThrow(PlanningError);
  });
});
