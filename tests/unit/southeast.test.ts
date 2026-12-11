import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp, exampleScenario } from '../../src/application/app';
import { deliveryRecords, deliverySeries, overlayEntries, siteService } from '../../src/domain/analysis';
import { captureRoutes, compareScenarios, difference, emptySnapshot, evaluateScenario, fleetSensitivity, snapshotFor } from '../../src/domain/comparison';
import type { Plan, Scenario } from '../../src/domain/model';
import { buildPlayback, evaluate } from '../../src/domain/playback';
import { expandVehicles } from '../../src/domain/scheduler';
import { parseScenarioText } from '../../src/domain/validation';
import { exportJson } from '../../src/infrastructure/persistence';
import { OSRM_PROVIDER_ID, roadRoutingAllowed } from '../../src/infrastructure/routing';
import { legsFor, withoutKey } from '../fixtures/helpers';

const v1Text = readFileSync(new URL('../../public/examples/reliefflow-southeast-finland-exercise.json', import.meta.url), 'utf8');
const v1 = JSON.parse(v1Text) as { catalogue: object[]; sites: { id: string; demand: { quantity: number }[] }[]; fleet: object[] };
const example = exampleScenario('southeast');
/** The same exercise on straight-line estimates (tests/unit/road.test.ts covers the road network). */
const scenario: Scenario = { ...example, settings: { ...example.settings, routingMode: 'estimate' } };
const requestedUnits = example.sites.flatMap((s) => s.demand).reduce((n, d) => n + d.quantity, 0);
const withoutPriority = (x: object): object => Object.fromEntries(Object.entries(x).filter(([k]) => k !== 'priority'));
const plan = (s: Scenario = scenario): Plan => {
  const r = evaluateScenario(s, emptySnapshot());
  if (!r.ok) throw new Error(r.error);
  return r.value.plan;
};
const withFleet = (s: Scenario, change: (count: number) => number): Scenario => ({ ...s, fleet: s.fleet.map((v) => ({ ...v, count: change(v.count) })) });

afterEach(() => vi.unstubAllGlobals());

describe('Southeast Finland exercise', () => {
  it('imports from v1 without losing data; the v2 example extends it with more sites and vehicles', () => {
    const migrated = parseScenarioText(v1Text);
    if (!migrated.ok) throw new Error(migrated.errors.join('; '));
    const withoutMaxSpeed = (v: Scenario['fleet'][number]): object => withoutKey(v, 'maxSpeedKmh'); // added by the schema 3 migration
    expect(migrated.scenario.fleet.every((v) => v.maxSpeedKmh === 80)).toBe(true);
    const strip = (s: Scenario): unknown => ({
      depot: s.depot, fleet: s.fleet.map(withoutMaxSpeed),
      sites: s.sites.map(withoutPriority), catalogue: s.catalogue.map(withoutPriority),
    });
    expect(strip(migrated.scenario)).toEqual({ depot: (v1 as unknown as Scenario).depot, fleet: v1.fleet, sites: v1.sites, catalogue: v1.catalogue });
    // the example keeps every v1 place, item and vehicle type unchanged and adds sites and vehicles
    const original = migrated.scenario;
    expect(scenario.depot).toEqual(original.depot);
    expect(scenario.catalogue.map(withoutPriority)).toEqual(original.catalogue.map(withoutPriority));
    expect(scenario.sites.slice(0, original.sites.length).map(withoutPriority)).toEqual(original.sites.map(withoutPriority));
    expect(scenario.sites).toHaveLength(20);
    expect(scenario.fleet.map((v) => ({ ...v, count: 0 }))).toEqual(original.fleet.map((v) => ({ ...v, count: 0 })));
    expect(scenario.fleet.reduce((n, v) => n + v.count, 0)).toBe(28);
    expect(example.settings).toEqual({ routingMode: 'road', loadMinutes: 30, unloadMinutes: 20 });
  });
  it('conserves cargo, respects capacity and never overlaps a vehicle', () => {
    const p = plan();
    expect(p.metrics.deliveredUnits + p.metrics.unallocatedUnits).toBe(requestedUnits);
    expect(p.unallocated).toEqual([]);
    for (const site of scenario.sites) {
      for (const d of site.demand) {
        expect(p.trips.filter((t) => t.siteId === site.id).flatMap((t) => t.load).filter((l) => l.itemId === d.itemId).reduce((n, l) => n + l.quantity, 0)).toBe(d.quantity);
      }
    }
    const free = new Map<string, number>();
    for (const t of p.trips) {
      expect(t.capacityUsed.massKg).toBeLessThanOrEqual(t.capacityLimit.massKg * (1 + 1e-9));
      expect(t.capacityUsed.volumeM3).toBeLessThanOrEqual((t.capacityLimit.volumeM3 ?? Infinity) * (1 + 1e-9));
      expect(t.capacityUsed.slots).toBeLessThanOrEqual(t.capacityLimit.slots ?? Infinity);
      expect(t.startHours).toBeGreaterThanOrEqual((free.get(t.vehicleInstanceId) ?? 0) - 1e-9);
      free.set(t.vehicleInstanceId, t.endHours);
      expect(t.phases.load.endHours - t.phases.load.startHours).toBeCloseTo(0.5, 9);
      expect(t.phases.unload.endHours - t.phases.unload.startHours).toBeCloseTo(1 / 3, 9);
    }
    expect(p.metrics.totalHandlingHours).toBeCloseTo(p.trips.length * (5 / 6), 6);
  });
  it('playback, series, site service and overlay agree with the delivery events', () => {
    const p = plan();
    const model = buildPlayback(p, (scenario.depot as NonNullable<Scenario['depot']>).location, expandVehicles(scenario.fleet));
    const records = deliveryRecords(p);
    for (const fraction of [0, 0.25, 0.5, 0.75, 1]) {
      const hours = p.metrics.makespanHours * fraction;
      const done = records.filter((r) => r.hours <= hours).reduce((n, r) => n + r.quantity, 0);
      const frame = evaluate(model, hours * 3600);
      expect([...frame.deliveredBySite.values()].reduce((a, b) => a + b, 0)).toBe(done);
    }
    const series = deliverySeries(scenario, p, {}, 'massKg');
    expect(series.points.at(-1)?.delivered).toBeCloseTo(series.requested ?? -1, 6);
    for (const s of siteService(scenario, p, { fraction: 1 })) expect(s.completionHours).not.toBeNull();
    expect(overlayEntries(scenario, p, { mode: 'fulfilled', timeSeconds: p.metrics.makespanHours * 3600, fraction: 1 }).every((e) => e.state === 'complete')).toBe(true);
  });
  it('reduced and expanded fleets compare consistently, and sensitivity matches direct planning', () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const base = { scenario, routes: emptySnapshot() };
    for (const variant of [withFleet(scenario, (n) => Math.ceil(n / 2)), withFleet(scenario, (n) => n * 2)]) {
      const c = compareScenarios(base, { scenario: variant, routes: emptySnapshot() });
      if (!c.baseline.ok || !c.other.ok) throw new Error('did not plan');
      expect(c.notes).toEqual(['Fleet differs.']); // both deliver everything: no like-for-like warning
      const a = c.baseline.value.summary;
      const b = c.other.value.summary;
      for (const key of ['trips', 'distanceKm', 'driveHours', 'operatingHours', 'fleetCompletionHours', 'finalDeliveryHours'] as const) {
        const d = difference(a[key], b[key]);
        expect(d.absolute).toBeCloseTo((b[key] as number) - (a[key] as number), 9);
        expect(d.percent).toBeCloseTo((((b[key] as number) - (a[key] as number)) / (a[key] as number)) * 100, 9);
      }
      for (const s of [a, b]) {
        expect(s.delivered.massKg + s.unallocated.massKg).toBeCloseTo(s.requested.massKg, 6);
        expect(s.operatingHours).toBeCloseTo(s.driveHours + s.trips * (5 / 6), 6);
      }
    }
    const type = scenario.fleet[0]!;
    for (const row of fleetSensitivity(scenario, emptySnapshot(), type.id, 0, 8)) {
      const direct = plan({ ...scenario, fleet: scenario.fleet.map((v) => (v.id === type.id ? { ...v, count: row.count } : v)) });
      if (!row.result.ok) throw new Error(row.result.error);
      expect(row.result.value.plan).toEqual(direct);
      expect(direct.metrics.deliveredUnits + direct.metrics.unallocatedUnits).toBe(requestedUnits);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });
  it('warns when the delivered units differ', () => {
    const none = withFleet(scenario, () => 0);
    expect(compareScenarios({ scenario, routes: emptySnapshot() }, { scenario: none, routes: emptySnapshot() }).notes.join()).toMatch(/different amounts/);
  });
  it('treats rounding noise in summed totals as no difference', () => {
    expect(difference(758.5, 758.4999999999999)).toEqual({ absolute: 0, percent: 0 });
  });
  it('export and re-import round-trips, and a duplicate edits independently', () => {
    const r = parseScenarioText(exportJson(scenario));
    expect(r.ok && r.scenario).toEqual(scenario);
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: () => undefined });
    store.set('reliefflow.scenario.v1', v1Text); // as left by v0.1
    const app = createApp();
    expect(app.state.scenario.sites.length).toBe(v1.sites.length);
    app.saveCurrent('Base', 'copy');
    app.duplicateSaved(app.state.library[0]!.scenario.id);
    app.state.library[1]!.scenario.fleet[0]!.count = 1;
    expect(app.state.library[0]!.scenario.fleet.map((v) => withoutKey(v, 'maxSpeedKmh'))).toEqual(v1.fleet);
    expect(store.get('reliefflow.scenario.v1')).toBe(v1Text);
  });
});

describe('stored road routes and live routing availability', () => {
  const legs = legsFor(scenario.sites.map((s) => s.id), 25, [80], scenario.depot!.id);
  const snapshot = captureRoutes(emptySnapshot(), scenario, legs, '2026-12-03T00:00:00Z', OSRM_PROVIDER_ID);

  it('drops legs for moved places, and everything when the depot moves or the mode is estimate', () => {
    expect(Object.keys(snapshotFor(scenario, snapshot).legs)).toHaveLength(scenario.sites.length * 2);
    const movedSite = { ...scenario, sites: scenario.sites.map((s, i) => (i === 0 ? { ...s, location: { lat: s.location.lat + 0.001, lon: s.location.lon } } : s)) };
    expect(Object.keys(snapshotFor(movedSite, snapshot).legs)).toHaveLength(scenario.sites.length * 2 - 2);
    const movedDepot = { ...scenario, depot: { ...scenario.depot!, location: { lat: 61, lon: 25 } } };
    expect(snapshotFor(movedDepot, snapshot).legs).toEqual({});
    const estimate = evaluateScenario(scenario, snapshot);
    expect(estimate.ok && estimate.value.provenance.road).toBe(0);
  });
  it('discards stored routes from another server or profile on load', () => {
    const other = captureRoutes(emptySnapshot(), scenario, legs, '2026-12-03T00:00:00Z', 'osrm:https://other.example:driving');
    const store = new Map<string, string>([['reliefflow.library.v1', JSON.stringify({ entries: [
      { scenario, routes: snapshot }, { scenario: { ...scenario, id: 'b' }, routes: other }] })]]);
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: () => undefined, removeItem: () => undefined });
    const [kept, dropped] = createApp().state.library;
    expect(Object.keys(kept!.routes.legs)).toHaveLength(scenario.sites.length * 2);
    expect(dropped!.routes.legs).toEqual({});
  });
  it('allows live road routing only when served from the local machine', () => {
    expect(['localhost', '127.0.0.1', '[::1]'].every((x) => roadRoutingAllowed(x))).toBe(true);
    expect(['petukkas.github.io', 'localhost.example.com', '', undefined].some((x) => roadRoutingAllowed(x))).toBe(false);
  });
});
