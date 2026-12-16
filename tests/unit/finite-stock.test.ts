import { describe, expect, it } from 'vitest';
import { legKey, type LegMap, type SiteLegs } from '../../src/domain/model';
import { planScenario, stockReport } from '../../src/domain/scheduler';
import { validateScenario } from '../../src/domain/validation';
import { legsFor, roadLeg, scenario, truck } from '../fixtures/helpers';

const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0);
describe('finite central stock (SPEC 5.15)', () => {
  it('delivers only what the depot holds and reports the rest as unallocated, never invents stock', () => {
    const s = scenario({ depotStock: [{ itemId: 'a', quantity: 6 }] });
    const p = planScenario(s, legsFor(['s1'], 10), 0);
    expect(p.metrics.deliveredUnits).toBe(6);
    expect(p.metrics.unallocatedUnits).toBe(4);
    const row = stockReport(s, p).find((r) => r.hubId === 'depot' && r.itemId === 'a');
    expect(row).toMatchObject({ initial: 6, dispatched: 6, remaining: 0 });
  });
  it('keeps the unlimited depot of earlier versions when no stock is given', () => {
    const p = planScenario(scenario(), legsFor(['s1'], 10), 0);
    expect(p.metrics.deliveredUnits).toBe(10);
    expect(stockReport(scenario(), p)).toEqual([]);
  });
  it('transfers to a hub draw from the finite depot, and dispatched plus remaining equals the fixed total', () => {
    const legs: LegMap = new Map<string, SiteLegs>([
      [legKey('depot', 's1', 80), { outbound: roadLeg(20), inbound: roadLeg(20) }],
      [legKey('depot', 'h', 80), { outbound: roadLeg(5), inbound: roadLeg(5) }],
      [legKey('h', 's1', 80), { outbound: roadLeg(5), inbound: roadLeg(5) }],
    ]);
    const s = scenario({
      hubs: [{ id: 'h', name: 'H', location: { lat: 60.05, lon: 25 }, stock: [] }], depotStock: [{ itemId: 'a', quantity: 10 }],
      transfers: [{ id: 't1', hubId: 'h', itemId: 'a', quantity: 4 }], fleet: [truck('t', 1, 1000, 100, 100), { ...truck('th', 1, 1000, 100, 100), home: 'h' }],
    });
    const p = planScenario(s, legs, 0);
    expect(p.metrics.deliveredUnits).toBe(10);
    const rows = stockReport(s, p);
    const depot = rows.find((r) => r.hubId === 'depot');
    const hub = rows.find((r) => r.hubId === 'h');
    expect(depot?.initial).toBe(10);
    expect((depot?.dispatched ?? 0) + (depot?.remaining ?? 0)).toBe(10);
    expect(hub?.received).toBe(4);
    expect(sum(rows.filter((r) => r.itemId === 'a').map((r) => r.remaining))).toBe(0);
  });
  it('validates depot stock lines against the catalogue and the schema', () => {
    const ok = validateScenario({ ...scenario(), depotStock: [{ itemId: 'a', quantity: 3 }] });
    expect(ok.ok).toBe(true);
    const bad = validateScenario({ ...scenario(), depotStock: [{ itemId: 'zz', quantity: 3 }] });
    expect(bad.ok).toBe(false);
    expect(validateScenario({ ...scenario(), depotStock: [{ itemId: 'a', quantity: -1 }] }).ok).toBe(false);
  });
  it('is read, written and round-trips as part of the scenario with a design block', () => {
    const s = { ...scenario({ depotStock: [{ itemId: 'a', quantity: 3 }] }), design: { candidates: [{ id: 'h9', name: 'H9', location: { lat: 60.2, lon: 25 }, existing: false, suitable: true, cost: 1 }], service: { coverageHours: 2 }, minHubs: 3, maxHubs: 1 } };
    const r = validateScenario(JSON.parse(JSON.stringify(s)));
    expect(r.ok).toBe(false); // minimum above maximum
    const fixed = validateScenario(JSON.parse(JSON.stringify({ ...s, design: { ...s.design, minHubs: 0, maxHubs: 1 } })));
    expect(fixed.ok).toBe(true);
    if (fixed.ok) expect(fixed.scenario.design?.candidates[0]?.id).toBe('h9');
  });
});
