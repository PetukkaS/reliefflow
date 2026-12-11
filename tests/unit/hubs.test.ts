import { describe, expect, it } from 'vitest';
import { checkInvariants, planScenario, stockReport } from '../../src/domain/scheduler';
import { legKey, type LegMap, type Scenario, type SiteLegs } from '../../src/domain/model';
import { summarise } from '../../src/domain/comparison';
import { parseScenarioText } from '../../src/domain/validation';
import { item, roadLeg, scenario, truck } from '../fixtures/helpers';

const pair = (km: number): SiteLegs => ({ outbound: roadLeg(km), inbound: roadLeg(km) });
const hubScenario = (over: Partial<Scenario> = {}): Scenario => scenario({
  catalogue: [item('box', 10, 0.01)],
  sites: [{ id: 's1', name: 'S1', location: { lat: 60.2, lon: 25 }, demand: [{ itemId: 'box', quantity: 100 }], priority: 2 }],
  hubs: [{ id: 'h1', name: 'Hub', location: { lat: 60.15, lon: 25 }, stock: [] }],
  transfers: [{ id: 'x1', hubId: 'h1', itemId: 'box', quantity: 100 }],
  // The depot truck can only reach the hub (limit shorter than the drive to the site); vans are based at the hub.
  fleet: [{ ...truck('lorry', 1, 1000, null, null, 50), maxDriveHours: 0.5 }, { ...truck('van', 2, 600, null, null, 50), home: 'h1' }],
  ...over,
});
const legs = (): LegMap => new Map<string, SiteLegs>([
  [legKey('depot', 's1', 80), pair(100)], [legKey('depot', 'h1', 80), pair(10)], [legKey('h1', 's1', 80), pair(10)],
]);

describe('pre-stocked hubs and truck resupply', () => {
  const s = hubScenario();
  const plan = planScenario(s, legs(), 1);

  it('delivers 100 boxes through a hub: the transfer is not final delivery', () => {
    checkInvariants(s, plan);
    const transfers = plan.trips.filter((t) => t.kind === 'transfer');
    const deliveries = plan.trips.filter((t) => t.kind !== 'transfer');
    expect(transfers.map((t) => t.load[0]?.quantity)).toEqual([100]);
    expect(deliveries.flatMap((t) => t.load).reduce((n, l) => n + l.quantity, 0)).toBe(100);
    expect(deliveries.map((t) => t.load[0]?.quantity).sort()).toEqual([40, 60]);
    expect(plan.unallocated).toEqual([]);
    expect(plan.metrics.finalDeliveryHours).toBeLessThan(plan.metrics.makespanHours ?? Infinity);
  });

  it('starts no hub load before the stock has been unloaded at the hub', () => {
    const tr = plan.trips.find((t) => t.kind === 'transfer')!;
    const arrival = tr.phases.unload.endHours;
    for (const t of plan.trips.filter((x) => x.originId === 'h1')) expect(t.startHours).toBeGreaterThanOrEqual(arrival - 1e-9);
  });

  it('keeps stock non-negative, conserves it and ends every vehicle at its home', () => {
    const rows = stockReport(s, plan);
    expect(rows).toEqual([{ hubId: 'h1', itemId: 'box', initial: 0, received: 100, dispatched: 100, remaining: 0 }]);
    for (const t of plan.trips.filter((x) => x.kind !== 'transfer')) {
      expect(t.originId).toBe('h1');
      expect(t.vehicleInstanceId.startsWith('van')).toBe(true);
    }
    for (const t of plan.trips.filter((x) => x.kind === 'transfer')) expect(t.originId).toBeUndefined(); // depot-based lorry
  });

  it('reports no stock when nothing is stocked and nothing is transferred', () => {
    const p = planScenario(hubScenario({ transfers: [] }), legs(), 1);
    expect(p.trips).toEqual([]);
    expect(p.unallocated[0]?.reason).toMatch(/no stock at Hub/);
  });

  it('reports the drive-time limit when the only vehicle is too far away', () => {
    const p = planScenario(scenario({ catalogue: [item('box', 10, 0.01)], sites: hubScenario().sites, fleet: [{ ...truck('lorry', 1, 1000, null, null, 50), maxDriveHours: 0.5 }] }), legs(), 1);
    expect(p.unallocated[0]?.reason).toMatch(/one-way drive-time limit/);
  });

  it('reports unreachable when no road route exists', () => {
    const none = new Map<string, SiteLegs>([[legKey('depot', 's1', 80), { outbound: { status: 'unavailable', source: 'osrm', reason: 'test' }, inbound: { status: 'unavailable', source: 'osrm', reason: 'test' } }]]);
    const p = planScenario(scenario({ catalogue: [item('box', 10, 0.01)], sites: hubScenario().sites, settings: { routingMode: 'road', loadMinutes: 0, unloadMinutes: 0 } }), none, 1);
    expect(p.unallocated[0]?.reason).toMatch(/no road route/);
  });

  it('a scenario without hubs has no stock rows and no transfers', () => {
    const plain = scenario();
    const p = planScenario(plain, new Map([[legKey('depot', 's1', 80), pair(10)]]), 1);
    expect(stockReport(plain, p)).toEqual([]);
    expect(p.trips.every((t) => t.kind === undefined && t.originId === undefined)).toBe(true);
  });
});

describe('accessibility from several sources', () => {
  it('takes the earliest arrival and honours drive-time limits; an added source never raises the minimum', async () => {
    const { earliest } = await import('../../src/application/access');
    const a = { hours: [1, 5, null] }, b = { hours: [3, 2, 4] };
    expect(earliest([a, b], [undefined, undefined])?.hours).toEqual([1, 2, 4]);
    expect(earliest([a, b], [undefined, 3])?.hours).toEqual([1, 2, null]);
    expect(earliest([null, null], [undefined, undefined])).toBeNull();
    expect(earliest([a], [undefined])?.hours).toEqual([1, 5, null]);
  });
});

describe('hubs in summaries and validation', () => {
  it('comparison summary counts only deliveries to sites', () => {
    const s = hubScenario();
    const sum = summarise(s, planScenario(s, legs(), 1));
    expect(sum.delivered.massKg).toBe(1000);
  });
  it('rejects unknown hubs, duplicate ids and clashes', () => {
    const bad = (over: Partial<Scenario>) => parseScenarioText(JSON.stringify(hubScenario(over))).ok;
    expect(bad({})).toBe(true);
    expect(bad({ transfers: [{ id: 'x', hubId: 'nope', itemId: 'box', quantity: 1 }] })).toBe(false);
    expect(bad({ hubs: [{ id: 's1', name: 'H', location: { lat: 60, lon: 25 }, stock: [] }], transfers: [] })).toBe(false);
    expect(bad({ transfers: [{ id: 'x', hubId: 'h1', itemId: 'box', quantity: 1 }, { id: 'x', hubId: 'h1', itemId: 'box', quantity: 1 }] })).toBe(false);
    expect(bad({ fleet: [{ ...truck('van', 1, 600, null, null), home: 'ghost' }] })).toBe(false);
  });
});
