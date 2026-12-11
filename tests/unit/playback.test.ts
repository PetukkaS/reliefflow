import { describe, expect, it } from 'vitest';
import { expandVehicles, planScenario } from '../../src/domain/scheduler';
import { buildPath, buildPlayback, evaluate, pointAt } from '../../src/domain/playback';
import { legKey, type LatLon, type LegMap, type RouteLeg } from '../../src/domain/model';
import { legsFor, scenario, truck } from '../fixtures/helpers';

const DEPOT: LatLon = { lat: 60, lon: 25 };
const SITE: LatLon = { lat: 60, lon: 26 };
const leg = (geometry: LatLon[], km: number): RouteLeg => ({ status: 'road', geometry, distanceKm: km, source: 'osrm' });

function model(legs: LegMap, fleetCount = 1, qty = 10) {
  const s = scenario({ fleet: [truck('t', fleetCount, 1000, 100, 100, 50)], sites: [{ id: 's1', name: 'S1', location: SITE, demand: [{ itemId: 'a', quantity: qty }], priority: 2 }] });
  const plan = planScenario(s, legs, 1);
  return { plan, m: buildPlayback(plan, DEPOT, expandVehicles(s.fleet)) };
}

describe('path interpolation', () => {
  it('interpolates by distance, not vertex index (uneven segments)', () => {
    // segment 1 is ~1/10 of the second; halfway along total length must lie inside segment 2
    const path = buildPath([{ lat: 0, lon: 0 }, { lat: 0, lon: 0.1 }, { lat: 0, lon: 1.1 }]);
    const mid = pointAt(path as NonNullable<typeof path>, 0.5);
    expect(mid.lon).toBeCloseTo(0.55, 3);
    expect(pointAt(path as NonNullable<typeof path>, 0)).toEqual({ lat: 0, lon: 0 });
    expect(pointAt(path as NonNullable<typeof path>, 1)).toEqual({ lat: 0, lon: 1.1 });
  });
  it('handles degenerate paths without NaN', () => {
    expect(buildPath([{ lat: 0, lon: 0 }])).toBeNull();
    const zero = buildPath([{ lat: 1, lon: 1 }, { lat: 1, lon: 1 }]) as NonNullable<ReturnType<typeof buildPath>>;
    expect(pointAt(zero, 0.5)).toEqual({ lat: 1, lon: 1 });
  });
});

describe('playback evaluator', () => {
  // Trip: 10 km each way at 50 km/h = 720 s out, 720 s back. Geometry runs depot->site->depot.
  const legs: LegMap = new Map([[legKey('depot', 's1', 80), { outbound: leg([DEPOT, SITE], 10), inbound: leg([SITE, DEPOT], 10) }]]);

  it('states at departure, mid-leg, arrival, return, completion', () => {
    const { m } = model(legs);
    expect(m.endSeconds).toBeCloseTo(1440, 6);
    const at = (t: number) => evaluate(m, t);
    expect(at(0).vehicles[0]?.status).toBe('outbound');
    expect(at(0).vehicles[0]?.position).toEqual(DEPOT);
    expect(at(360).vehicles[0]?.position?.lon).toBeCloseTo(25.5, 4);
    expect(at(360).deliveredBySite.get('s1') ?? 0).toBe(0);
    const arr = at(m.deliveries[0]?.t as number);
    expect(arr.vehicles[0]?.status).toBe('delivering');
    expect(arr.deliveredBySite.get('s1')).toBe(10); // inclusive arrival, counted once
    expect(at(1000).vehicles[0]?.status).toBe('returning');
    expect(at(1000).deliveredBySite.get('s1')).toBe(10);
    const end = at(1440);
    expect(end.vehicles[0]?.status).toBe('finished');
    expect(end.vehicles[0]?.position).toEqual(DEPOT);
  });

  it('seeking backwards reproduces earlier state exactly (pure function of time)', () => {
    const { m } = model(legs);
    const first = evaluate(m, 500);
    evaluate(m, 1400);
    expect(evaluate(m, 500)).toEqual(first);
  });

  it('parallel vehicles and repeat trips: exact arrival counts', () => {
    const { plan, m } = model(legs, 2, 30); // 3 trips of 10 over 2 vehicles
    expect(plan.trips).toHaveLength(3);
    expect(evaluate(m, m.endSeconds).deliveredBySite.get('s1')).toBe(30);
    expect(evaluate(m, m.endSeconds).deliveredTrips).toBe(3);
    // after both first arrivals (t=720) exactly 20 delivered
    expect(evaluate(m, 720).deliveredBySite.get('s1')).toBe(20);
    expect(evaluate(m, 719.9).deliveredBySite.get('s1') ?? 0).toBe(0);
    // vehicle 2 is idle-waiting at depot at t=1000 while vehicle 1 is already on trip 2? No: trip 3 starts at 1440 on vehicle 1.
    const v = evaluate(m, 1500).vehicles;
    expect(v.some((x) => x.status === 'outbound')).toBe(true);
  });

  it('empty plan and unused vehicles are safe', () => {
    const { m } = model(new Map(), 1, 0);
    expect(m.endSeconds).toBe(0);
    const f = evaluate(m, 50);
    expect(f.timeSeconds).toBe(0);
    expect(f.vehicles[0]?.status).toBe('idle');
    expect(f.deliveredTrips).toBe(0);
  });

  it('zero-length legs do not divide by zero', () => {
    const z = new Map<string, { outbound: RouteLeg; inbound: RouteLeg }>([[legKey('depot', 's1', 80), { outbound: leg([DEPOT, DEPOT], 0), inbound: leg([DEPOT, DEPOT], 0) }]]);
    const { m } = model(z);
    expect(m.endSeconds).toBe(0);
    const f = evaluate(m, 0);
    expect(Number.isFinite(f.vehicles[0]?.position?.lat ?? NaN)).toBe(true);
    expect(f.deliveredBySite.get('s1')).toBe(10);
  });

  it('missing geometry is flagged, not invented', () => {
    const noGeo = new Map<string, { outbound: RouteLeg; inbound: RouteLeg }>([[legKey('depot', 's1', 80), { outbound: leg([DEPOT], 10), inbound: leg([SITE, DEPOT], 10) }]]);
    const { m } = model(noGeo);
    expect(m.unusableLegs).toBe(1);
    const f = evaluate(m, 100);
    expect(f.vehicles[0]?.status).toBe('no-geometry');
    expect(f.vehicles[0]?.position).toBeNull();
  });

  it('is independent of straight-line helper legs (fixture sanity)', () => {
    expect(legsFor(['s1'], 1).size).toBe(1);
  });
});
