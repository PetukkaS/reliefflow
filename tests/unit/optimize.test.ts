import { describe, expect, it } from 'vitest';
import { applyConfiguration, baselineConfiguration, configurationErrors, type Configuration } from '../../src/domain/optimize/configuration';
import { baseTypeId } from '../../src/domain/optimize/costs';
import { explain, paretoOf, rankBy, type ConfigEvaluation } from '../../src/domain/optimize/evaluation';
import { solveFacilityLocation, type FacilityProblem, type TravelMatrix } from '../../src/domain/optimize/facility';
import { allocateFleet, centralizedFleet, fleetConserved, type FleetProblem } from '../../src/domain/optimize/fleet';
import { inventoryConserved, prepositionInventory, INVENTORY_STRATEGIES, type InventoryProblem } from '../../src/domain/optimize/inventory';
import { cvar, objectiveValue, quantile } from '../../src/domain/optimize/objectives';
import { dominates, fronts, nonDominated } from '../../src/domain/optimize/pareto';
import type { CaseMetrics } from '../../src/domain/stochastic';
import { item, scenario, truck } from '../fixtures/helpers';

// a small line world: demand points at positions 0..9, candidates at positions 0, 2, 4, 6, 8, 9
const pos = [0, 2, 4, 6, 8, 9];
const demandAt = Array.from({ length: 10 }, (_, i) => i);
const matrix: TravelMatrix = { hours: pos.map((p) => demandAt.map((d) => Math.abs(p - d))), km: pos.map((p) => demandAt.map((d) => 10 * Math.abs(p - d))) };
const base = (over: Partial<FacilityProblem> = {}): FacilityProblem => ({
  candidates: pos.map((p, i) => ({ id: `c${i}`, cost: 10 + p, capacity: null, forced: false })),
  demands: demandAt.map((d) => ({ id: `d${d}`, weight: 1 + (d % 3), priority: (1 + (d % 3)) as 1 | 2 | 3 })), matrix, objective: 'weighted-time', count: 2, ...over,
});
/** Independent brute force over every subset of the given size. */
function brute(p: FacilityProblem): number {
  const n = p.candidates.length; let best = Infinity;
  for (let mask = 0; mask < 1 << n; mask++) {
    const sel = [...Array(n).keys()].filter((i) => (mask >> i) & 1);
    if (sel.length !== p.count) continue;
    let v = 0; let mx = 0; let unc = 0;
    for (const [j, d] of p.demands.entries()) {
      const h = Math.min(...sel.map((i) => p.matrix.hours[i]?.[j] ?? Infinity));
      v += d.weight * h; mx = Math.max(mx, h); if (h > (p.coverageHours ?? Infinity)) unc += d.weight;
    }
    best = Math.min(best, p.objective === 'weighted-time' ? v : p.objective === 'max-time' ? mx : unc);
  }
  return best;
}

describe('facility location', () => {
  for (const objective of ['weighted-time', 'max-time', 'coverage'] as const) {
    it(`enumeration is exact and matches an independent brute force (${objective})`, () => {
      const p = base({ objective, coverageHours: 1 });
      const r = solveFacilityLocation(p);
      expect(r.exact).toBe(true);
      expect(r.method).toMatch(/exhaustive/);
      expect(r.value).toBeCloseTo(brute(p), 9);
      expect(r.selected).toHaveLength(2);
    });
  }
  it('the heuristic never beats the exact optimum, finds it on small instances, and says it is a heuristic', () => {
    const p = base({ count: 3, enumerationLimit: 0, restarts: 6 });
    const h = solveFacilityLocation(p);
    const e = solveFacilityLocation({ ...p, enumerationLimit: 1e6 });
    expect(h.exact).toBe(false);
    expect(h.notes.join(' ')).toMatch(/Heuristic/);
    expect(h.value).toBeGreaterThanOrEqual(e.value - 1e-9);
    expect(h.value).toBeCloseTo(e.value, 6);
  });
  it('is deterministic', () => {
    const p = base({ count: 3, enumerationLimit: 0 });
    expect(solveFacilityLocation(p)).toEqual(solveFacilityLocation(p));
  });
  it('keeps existing (forced) facilities and counts them', () => {
    const p = base({ candidates: base().candidates.map((c, i) => ({ ...c, forced: i === 5 })), count: 2 });
    const r = solveFacilityLocation(p);
    expect(r.selected).toContain('c5');
    expect(r.selected).toHaveLength(2);
    expect(solveFacilityLocation({ ...p, count: 0 }).feasible).toBe(false);
  });
  it('respects the budget', () => {
    const p = base({ budget: 25, count: 2 });
    const r = solveFacilityLocation(p);
    expect(r.cost).toBeLessThanOrEqual(25);
    expect(solveFacilityLocation({ ...p, budget: 5 }).feasible).toBe(false);
  });
  it('respects capacities: a facility never serves more than it can hold, and unserved demand is reported', () => {
    const p = base({ candidates: base().candidates.map((c) => ({ ...c, capacity: 6 })), count: 2 });
    const r = solveFacilityLocation(p);
    const load = new Map<string, number>();
    for (const d of p.demands) { const f = r.assignment[d.id]; if (f) load.set(f, (load.get(f) ?? 0) + d.weight); }
    for (const v of load.values()) expect(v).toBeLessThanOrEqual(6);
    expect(r.exact).toBe(false); // greedy capacitated assignment is not proved optimal
    const tooSmall = solveFacilityLocation({ ...p, candidates: p.candidates.map((c) => ({ ...c, capacity: 2 })) });
    expect(tooSmall.feasible).toBe(false);
    expect(tooSmall.servedShare).toBeLessThan(1);
  });
  it('never replaces a missing road route by a straight line: unreachable demand is unserved', () => {
    const cut: TravelMatrix = { hours: matrix.hours.map((row) => row.map((v, j) => (j === 9 ? null : v))), km: matrix.km.map((row) => row.map((v, j) => (j === 9 ? null : v))) };
    const r = solveFacilityLocation(base({ matrix: cut }));
    expect(r.assignment['d9']).toBeNull();
    expect(r.feasible).toBe(false);
    expect(r.servedShare).toBeLessThan(1);
  });
  it('maximal covering covers more weight than a distant choice and cost minimisation picks the cheapest covering set', () => {
    const cover = solveFacilityLocation(base({ objective: 'coverage', coverageHours: 1, count: 3 }));
    expect(cover.value).toBeLessThan(base().demands.reduce((n, d) => n + d.weight, 0));
    const cheap = solveFacilityLocation(base({ objective: 'cost', maxHours: 2, count: 0 }));
    expect(cheap.feasible).toBe(true);
    expect(cheap.exact).toBe(true);
    const all = solveFacilityLocation(base({ objective: 'cost', maxHours: 2, count: 0, enumerationLimit: 1 }));
    expect(all.cost).toBeGreaterThanOrEqual(cheap.cost - 1e-9);
  });
  it('the priority-weighted objective moves facilities toward high-priority demand', () => {
    const skew = base({ count: 1, demands: demandAt.map((d) => ({ id: `d${d}`, weight: 1, priority: d >= 8 ? 1 : 3 })) });
    const plain = solveFacilityLocation({ ...skew, objective: 'weighted-time' });
    const prio = solveFacilityLocation({ ...skew, objective: 'priority-weighted' });
    const at = (id: string): number => pos[Number(id.slice(1))] as number;
    expect(at(prio.selected[0] as string)).toBeGreaterThanOrEqual(at(plain.selected[0] as string));
  });
  it('rejects malformed problems', () => {
    expect(solveFacilityLocation(base({ count: 99 })).feasible).toBe(false);
    expect(solveFacilityLocation(base({ matrix: { hours: [], km: [] } })).feasible).toBe(false);
  });
});

describe('fleet allocation', () => {
  const problem: FleetProblem = {
    homes: [{ id: 'depot', massKg: 1000 }, { id: 'h1', massKg: 9000 }, { id: 'h2', massKg: 3000 }],
    types: [
      { id: 'big', count: 5, payloadKg: 10000, allowed: [true, true, true], tripHours: [4, 3, 3] },
      { id: 'small', count: 7, payloadKg: 1500, allowed: [true, true, false], tripHours: [3, 2, 2] },
    ],
  };
  it('preserves every vehicle type and respects compatibility', () => {
    const a = allocateFleet(problem);
    expect(fleetConserved(problem, a)).toBe(true);
    expect(Object.values(a.counts['small'] ?? {}).reduce((x, y) => x + y, 0)).toBe(7);
    expect(a.counts['small']?.['h2']).toBe(0);
  });
  it('moves vehicles toward the demand and beats the centralized estimate', () => {
    const a = allocateFleet(problem);
    expect(a.makespanHours).toBeLessThanOrEqual(centralizedFleet(problem, 'depot').makespanHours + 1e-9);
    expect((a.counts['big']?.['h1'] ?? 0) + (a.counts['small']?.['h1'] ?? 0)).toBeGreaterThan(0);
  });
  it('refuses a vehicle type that no home allows', () => {
    expect(() => allocateFleet({ ...problem, types: [{ id: 'x', count: 1, payloadKg: 1, allowed: [false, false, false], tripHours: [1, 1, 1] }] })).toThrow(/cannot be based/);
  });
});

describe('inventory pre-positioning', () => {
  const problem = (strategy: InventoryProblem['strategy']): InventoryProblem => ({
    strategy,
    items: [{ id: 'water', massKg: 20, volumeM3: 0.02, palletSlots: 0, priority: 1, total: 1000 }, { id: 'tents', massKg: 80, volumeM3: 0.5, palletSlots: 0, priority: 2, total: 200 }],
    homes: [
      { id: 'depot', central: true, storage: null, demand: { water: 100, tents: 20 } },
      { id: 'h1', central: false, storage: { massKg: 15000 }, demand: { water: 600, tents: 100 }, minShare: 0.25 },
      { id: 'h2', central: false, storage: { massKg: 6000 }, demand: { water: 300, tents: 80 }, minShare: 0.25 },
    ],
  });
  for (const strategy of INVENTORY_STRATEGIES) {
    it(`${strategy} places the whole fixed total and respects storage`, () => {
      const p = problem(strategy);
      const r = prepositionInventory(p);
      expect(r.feasible).toBe(true);
      expect(inventoryConserved(p, r)).toBe(true);
    });
  }
  it('proportional stock follows demand and central keeps everything', () => {
    expect(prepositionInventory(problem('central')).stock['depot']?.['water']).toBe(1000);
    const prop = prepositionInventory(problem('proportional')).stock;
    expect((prop['h1']?.['water'] ?? 0)).toBeGreaterThan(prop['h2']?.['water'] ?? 0);
  });
  it('reports infeasibility when storage is too small instead of dropping stock', () => {
    const p = problem('proportional');
    const small: InventoryProblem = { ...p, homes: p.homes.map((h) => (h.central ? { ...h, storage: { massKg: 100 } } : { ...h, storage: { massKg: 100 } })) };
    const r = prepositionInventory(small);
    expect(r.feasible).toBe(false);
    expect(inventoryConserved(small, r)).toBe(false);
  });
});

describe('Pareto dominance', () => {
  it('dominates strictly in at least one objective and ties do not dominate', () => {
    expect(dominates([1, 2], [2, 2])).toBe(true);
    expect(dominates([1, 2], [1, 2])).toBe(false);
    expect(dominates([1, 3], [2, 2])).toBe(false);
  });
  it('finds the non-dominated set and the fronts', () => {
    const pts = [{ id: 'a', values: [1, 5] }, { id: 'b', values: [2, 2] }, { id: 'c', values: [3, 3] }, { id: 'd', values: [5, 1] }, { id: 'e', values: [2, 2] }];
    expect(nonDominated(pts)).toEqual(['a', 'b', 'd', 'e']);
    expect(fronts(pts).get('c')).toBe(1);
  });
});

describe('objectives', () => {
  const m = (delivered: number, requested: number, over: Partial<CaseMetrics> = {}): CaseMetrics => ({ finalHours: 5, t90: 4, t90p1: 3, proxy: 100, proxyP1: 10, requested, delivered, unmet: requested - delivered, worstShare: delivered / requested, distanceKm: 1, trips: 1, priority: [{ requested, delivered }, { requested: 0, delivered: 0 }, { requested: 0, delivered: 0 }], cost: 7, sites: [], ...over });
  const sample = [m(100, 100), m(50, 100, { t90: null, finalHours: null }), m(0, 100, { t90: null, finalHours: null }), m(100, 100)];
  it('compute expected share, probability of target, tail and CVaR over the whole sample including failures', () => {
    const o = { horizonHours: 24 };
    expect(objectiveValue('expected-share', sample, o)).toBeCloseTo(62.5, 9);
    expect(objectiveValue('p-target', sample, o)).toBeCloseTo(50, 9);
    expect(objectiveValue('t90', sample, o)).toBeCloseTo((4 + 24 + 24 + 4) / 4, 9);
    expect(objectiveValue('tail-unmet', sample, o)).toBe(100);
    expect(objectiveValue('cvar-unmet', sample, o)).toBe(100);
    expect(objectiveValue('tail-time', sample, o)).toBe(Infinity);
    expect(objectiveValue('cost', sample, o)).toBe(7);
    expect(cvar([1, 2, 3, 4, 100], 0.8)).toBe(100);
    expect(quantile([3, 1, 2], 0.5)).toBe(2);
  });
});

describe('configurations', () => {
  const s = scenario({
    depot: { id: 'depot', name: 'Depot', location: { lat: 0, lon: 0 } }, catalogue: [item('water', 20, 0.02)],
    sites: [{ id: 's1', name: 'S1', location: { lat: 0, lon: 1 }, demand: [{ itemId: 'water', quantity: 100 }], priority: 1 }, { id: 's2', name: 'S2', location: { lat: 0, lon: 2 }, demand: [{ itemId: 'water', quantity: 100 }], priority: 2 }],
    fleet: [truck('t1', 4, 5000, null, null)], depotStock: [{ itemId: 'water', quantity: 400 }],
    design: { candidates: [{ id: 'h1', name: 'H1', location: { lat: 0, lon: 1 }, existing: false, suitable: true, cost: 10, storage: { massKg: 5000 } }, { id: 'bad', name: 'Bad', location: { lat: 0, lon: 3 }, existing: false, suitable: false, cost: 1 }], maxHubs: 1, budgets: { facility: 15 }, vehicleCosts: [{ typeId: 't1', fixed: 5, perKm: 1, perHour: 1 }] },
  });
  const cfg = (over: Partial<Configuration> = {}): Configuration => ({ ...baselineConfiguration(s), id: 'c', hubs: ['h1'], fleet: [{ typeId: 't1', home: null, count: 2 }, { typeId: 't1', home: 'h1', count: 2 }], stock: { depot: { water: 300 }, h1: { water: 100 } }, reference: false, ...over });
  it('applies as an ordinary scenario with hubs, split vehicle types and finite stock', () => {
    const a = applyConfiguration(s, cfg());
    expect(a.hubs?.map((h) => h.id)).toEqual(['h1']);
    expect(a.fleet.reduce((n, v) => n + v.count, 0)).toBe(4);
    expect(a.fleet.find((v) => v.home === 'h1')?.id).toBe('t1-at-h1');
    expect(a.depotStock).toEqual([{ itemId: 'water', quantity: 300 }]);
    expect(a.hubs?.[0]?.stock).toEqual([{ itemId: 'water', quantity: 100 }]);
    expect(baseTypeId('t1-at-h1', ['t1'])).toBe('t1');
    expect(configurationErrors(s, cfg())).toEqual([]);
  });
  it('rejects lost vehicles, lost stock, unsuitable or unopened facilities, hub limits and budgets', () => {
    expect(configurationErrors(s, cfg({ fleet: [{ typeId: 't1', home: null, count: 3 }] })).join()).toMatch(/3 vehicles assigned, 4 available/);
    expect(configurationErrors(s, cfg({ stock: { depot: { water: 300 }, h1: { water: 90 } } })).join()).toMatch(/390 units placed, 400 available/);
    expect(configurationErrors(s, cfg({ hubs: ['bad'], fleet: [{ typeId: 't1', home: null, count: 4 }], stock: { depot: { water: 400 } } })).join()).toMatch(/unsuitable/);
    expect(configurationErrors(s, cfg({ fleet: [{ typeId: 't1', home: 'zz', count: 4 }] })).join()).toMatch(/not open/);
    expect(configurationErrors({ ...s, design: { ...(s.design as object), candidates: s.design?.candidates ?? [], maxHubs: 0 } }, cfg()).join()).toMatch(/exceed the maximum/);
    expect(configurationErrors({ ...s, design: { candidates: s.design?.candidates ?? [], budgets: { facility: 5 } } }, cfg()).join()).toMatch(/budget/);
    expect(configurationErrors({ ...s, design: { ...(s.design as object), candidates: [{ id: 'h1', name: 'H1', location: { lat: 0, lon: 1 }, existing: false, suitable: true, cost: 10, storage: { massKg: 1000 } }] }, }, cfg()).join()).toMatch(/Storage limit/);
  });
  it('the baseline of an unlimited scenario carries no stock vector', () => {
    expect(baselineConfiguration({ ...s, depotStock: undefined }).stock).toBeUndefined();
  });
});

describe('ranking and Pareto views', () => {
  const m = (delivered: number, t90: number | null): CaseMetrics => ({ finalHours: 5, t90, t90p1: 3, proxy: 100, proxyP1: 10, requested: 100, delivered, unmet: 100 - delivered, worstShare: delivered / 100, distanceKm: 1, trips: 1, priority: [{ requested: 100, delivered }, { requested: 0, delivered: 0 }, { requested: 0, delivered: 0 }], cost: 7, sites: [] });
  const ev = (id: string, delivered: number, cost: number, hubs: string[], feasible = true): ConfigEvaluation => ({ id, label: id, provenance: '', hubs, vehicles: 4, vehiclesUsed: 3, prepositioned: 0.5, nominal: m(delivered, 5), cost: { facility: 0, transport: null, inventory: 0, total: cost }, violations: [], feasible, unallocated: [] });
  const list = [ev('a', 90, 10, ['h1']), ev('b', 95, 20, ['h1', 'h2']), ev('c', 80, 30, ['h1', 'h2', 'h3']), ev('d', 99, 5, [], false)];
  it('ranks feasible configurations first, by the chosen objective', () => {
    expect(rankBy(list, 'expected-share', 24).map((r) => r.evaluation.id)).toEqual(['b', 'a', 'c', 'd']);
    expect(rankBy(list, 'cost', 24).map((r) => r.evaluation.id)[3]).toBe('d');
  });
  it('finds the empirical non-dominated set of feasible configurations only', () => {
    const p = paretoOf(list, 'cost-service', 24);
    expect(p.nonDominated.sort()).toEqual(['a', 'b']);
    expect(p.points.map((x) => x.id)).not.toContain('d');
  });
  it('explains a difference in words and states that the ranking is on a sample', () => {
    const a = ev('a', 90, 10, ['h1']);
    const b = { ...ev('b', 95, 20, ['h2']), sample: [m(95, 5), m(95, 5)] };
    const text = explain({ ...a, sample: [m(90, 5), m(90, 5)] }, b, 24).join(' ');
    expect(text).toMatch(/added h2/);
    expect(text).toMatch(/delivers more than the baseline/);
    expect(text).toMatch(/does not prove robust optimality/);
  });
});
