import { describe, expect, it } from 'vitest';
import { checkInvariants, planScenario, stockReport } from '../../src/domain/scheduler';
import { ALLOCATION_POLICIES, legKey, type AllocationPolicy, type LegMap, type Plan, type Scenario, type SiteLegs } from '../../src/domain/model';
import { parseScenarioText } from '../../src/domain/validation';
import { exportJson } from '../../src/infrastructure/persistence';
import { item, roadLeg, scenario, truck } from '../fixtures/helpers';

const pair = (km: number): SiteLegs => ({ outbound: roadLeg(km), inbound: roadLeg(km) });
const site = (id: string, quantity: number, priority: 1 | 2 | 3 = 2): Scenario['sites'][number] => ({ id, name: id, location: { lat: 60.2, lon: 25 }, demand: [{ itemId: 'box', quantity }], priority });
/** One big lorry at the far depot, one small van at a near hub holding enough stock. */
const base = (over: Partial<Scenario> = {}): Scenario => scenario({
  catalogue: [item('box', 10, 0.01)],
  sites: [site('s1', 1000)],
  hubs: [{ id: 'h1', name: 'Hub', location: { lat: 60.15, lon: 25 }, stock: [{ itemId: 'box', quantity: 1000 }] }],
  fleet: [truck('lorry', 1, 10000, null, null, 50), { ...truck('van', 1, 600, null, null, 50), home: 'h1' }],
  ...over,
});
const legs = (): LegMap => new Map<string, SiteLegs>([
  [legKey('depot', 's1', 80), pair(100)], [legKey('h1', 's1', 80), pair(10)], [legKey('depot', 's2', 80), pair(100)], [legKey('h1', 's2', 80), pair(10)],
]);
const planWith = (policy: AllocationPolicy | undefined, s: Scenario = base()): Plan => {
  const withPolicy: Scenario = { ...s, settings: { ...s.settings, ...(policy ? { allocationPolicy: policy } : {}) } };
  const p = planScenario(withPolicy, legs(), 1);
  checkInvariants(withPolicy, p);
  return p;
};
const sources = (p: Plan): Record<string, number> => p.trips.reduce<Record<string, number>>((n, t) => ({ ...n, [t.originId ?? 'depot']: (n[t.originId ?? 'depot'] ?? 0) + 1 }), {});

describe('source allocation policies', () => {
  it('an absent policy is the shortest-time baseline: identical plans', () => {
    expect(planWith(undefined)).toEqual(planWith('shortest-time'));
  });

  it('every policy keeps invariants, delivers all demand and never over-reserves stock', () => {
    for (const policy of ALLOCATION_POLICIES) {
      const s = base();
      const p = planWith(policy, s);
      expect(p.unallocated, policy).toEqual([]);
      expect(p.trips.flatMap((t) => t.load).reduce((n, l) => n + l.quantity, 0), policy).toBe(1000);
      const row = stockReport(s, p)[0]!;
      expect(row.dispatched).toBeLessThanOrEqual(row.initial);
      expect(row.remaining).toBe(row.initial - row.dispatched);
    }
  });

  it('the baseline sends everything to the nearby small vans; earliest completion also uses the distant lorry and finishes sooner', () => {
    const near = planWith('shortest-time');
    expect(sources(near)).toEqual({ h1: near.trips.length });
    const early = planWith('earliest-completion');
    expect(sources(early).depot ?? 0).toBeGreaterThan(0);
    expect(early.metrics.finalDeliveryHours as number).toBeLessThan(near.metrics.finalDeliveryHours as number);
  });

  it('capacity-aware prefers the vehicle that carries the most per hour of its time', () => {
    const p = planWith('capacity-aware');
    expect(p.trips[0]?.vehicleInstanceId).toBe('lorry#1');
  });

  it('shortest-feasible skips a hub whose stock cannot cover the demand, the baseline does not', () => {
    const thin = base({ hubs: [{ id: 'h1', name: 'Hub', location: { lat: 60.15, lon: 25 }, stock: [{ itemId: 'box', quantity: 100 }] }] });
    expect(planWith('shortest-time', thin).trips[0]?.originId).toBe('h1');
    const feasible = planWith('shortest-feasible', thin);
    expect(feasible.trips[0]?.originId).toBeUndefined(); // the depot
    expect(feasible.trips[0]?.allocation?.alternatives.map((a) => a.source)).toContain('Hub');
  });

  it('load-balanced spreads trips over both sources where the baseline uses one', () => {
    const p = planWith('load-balanced');
    expect(Object.keys(sources(p)).length).toBe(2);
  });

  it('priority-weighted treats a high-priority site as time-critical and a low one as capacity-driven', () => {
    const s = (priority: 1 | 3): Scenario => base({ sites: [site('s1', 1000, priority)] });
    const high = planWith('priority-weighted', s(1));
    const low = planWith('priority-weighted', s(3));
    expect(high.trips[0]?.vehicleInstanceId.startsWith('van')).toBe(true); // fastest completion: a nearby van
    expect(low.trips[0]?.vehicleInstanceId).toBe('lorry#1'); // load carried weighs fully
  });

  it('explains the choice and the rejected alternatives', () => {
    const t = planWith('earliest-completion').trips.find((x) => x.originId === undefined)!;
    expect(t.allocation).toMatchObject({ policy: 'earliest-completion', source: 'Depot' });
    expect(t.allocation?.reason).toMatch(/back at/);
    expect(t.allocation?.alternatives[0]?.source).toBe('Hub');
    expect(t.allocation?.alternatives.length).toBeLessThanOrEqual(6);
  });

  it('records a hub without stock as a rejected alternative', () => {
    const empty = base({ hubs: [{ id: 'h1', name: 'Hub', location: { lat: 60.15, lon: 25 }, stock: [] }] });
    const p = planWith('earliest-completion', empty);
    expect(p.trips[0]?.allocation?.alternatives).toEqual([{ source: 'Hub', reason: 'no stock of the requested items' }]);
    expect(sources(p)).toEqual({ depot: p.trips.length });
  });

  it('is deterministic', () => {
    for (const policy of ALLOCATION_POLICIES) expect(planWith(policy)).toEqual(planWith(policy));
  });
});

describe('policy in scenario files', () => {
  it('round-trips through export and import; an unknown policy is rejected; version 4 files migrate', () => {
    const s = base({ settings: { routingMode: 'estimate', loadMinutes: 0, unloadMinutes: 0, allocationPolicy: 'load-balanced' } });
    const back = parseScenarioText(exportJson(s));
    expect(back.ok && back.scenario.settings.allocationPolicy).toBe('load-balanced');
    expect(parseScenarioText(JSON.stringify({ ...s, settings: { ...s.settings, allocationPolicy: 'cheapest' } })).ok).toBe(false);
    const v4 = parseScenarioText(JSON.stringify({ ...base(), schemaVersion: 4 }));
    expect(v4.ok && v4.scenario.schemaVersion).toBe(5);
    expect(v4.ok && v4.scenario.settings.allocationPolicy).toBeUndefined();
  });
});
