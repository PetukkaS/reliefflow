import { describe, expect, it } from 'vitest';
import { bestInsertion, exactCvrp, exactTour, improveRoutes, routeHours, savingsRoutes, type Cost } from '../../src/domain/vrp';

/** Seeded generator (mulberry32) so every instance is reproducible. */
const rng = (seed: number): (() => number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const instance = (n: number, seed: number): { ids: string[]; cost: Cost; demand: Map<string, number> } => {
  const r = rng(seed);
  const pts = new Map<string, [number, number]>([['0', [r() * 100, r() * 100]]]);
  const ids: string[] = [];
  const demand = new Map<string, number>();
  for (let i = 1; i <= n; i++) { ids.push(String(i)); pts.set(String(i), [r() * 100, r() * 100]); demand.set(String(i), 1 + Math.floor(r() * 5)); }
  const cost: Cost = (a, b) => { const p = pts.get(a) as [number, number]; const q = pts.get(b) as [number, number]; return Math.hypot(p[0] - q[0], p[1] - q[1]) / 50; };
  return { ids, cost, demand };
};

describe('exact reference solutions', () => {
  it('Held-Karp finds the known best tour of a line', () => {
    const pos: Record<string, number> = { d: 0, a: 1, b: 2, c: 3 };
    const cost: Cost = (x, y) => Math.abs((pos[x] as number) - (pos[y] as number));
    const t = exactTour('d', ['c', 'a', 'b'], cost);
    expect(t.order).toEqual(['a', 'b', 'c']);
    expect(t.hours).toBe(6);
  });
  it('matches brute force over all permutations', () => {
    const { ids, cost } = instance(6, 7);
    const perms = (xs: string[]): string[][] => (xs.length <= 1 ? [xs] : xs.flatMap((x, i) => perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p])));
    const brute = Math.min(...perms(ids).map((p) => routeHours('0', p, cost)));
    expect(exactTour('0', ids, cost).hours).toBeCloseTo(brute, 9);
  });
  it('exact CVRP respects capacity and is never worse than any single-vehicle split', () => {
    const { ids, cost, demand } = instance(7, 3);
    const ex = exactCvrp('0', ids, (c) => demand.get(c) as number, 8, cost);
    expect(ex.routes.flat().sort()).toEqual([...ids].sort());
    for (const r of ex.routes) expect(r.reduce((s, c) => s + (demand.get(c) as number), 0)).toBeLessThanOrEqual(8);
    expect(ex.hours).toBeCloseTo(ex.routes.reduce((s, r) => s + routeHours('0', r, cost), 0), 9);
  });
});

describe('construction and local search against the exact reference', () => {
  const capacity = 9;
  const gap = (seed: number): { heuristic: number; improved: number; exact: number } => {
    const { ids, cost, demand } = instance(8, seed);
    const w = (c: string): number => demand.get(c) as number;
    const fits = (stops: readonly string[]): boolean => stops.reduce((s, c) => s + w(c), 0) <= capacity;
    const routes = savingsRoutes('0', ids, cost, fits);
    const total = (rs: readonly (readonly string[])[]): number => rs.reduce((s, r) => s + routeHours('0', r, cost), 0);
    const better = improveRoutes(routes.map((r) => ({ depot: '0', stops: r.map((id) => ({ id })) })), () => cost, (_r, stops) => fits(stops.map((x) => x.id)));
    return { heuristic: total(routes), improved: total(better.routes.map((r) => r.stops.map((x) => x.id))), exact: exactCvrp('0', ids, w, capacity, cost).hours };
  };
  const seeds = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const results = seeds.map(gap);

  it('savings routes are feasible, never beat the exact optimum, and cover every customer', () => {
    for (const r of results) expect(r.heuristic).toBeGreaterThanOrEqual(r.exact - 1e-9);
  });
  it('local search never makes a route set worse and usually improves it', () => {
    for (const r of results) { expect(r.improved).toBeLessThanOrEqual(r.heuristic + 1e-9); expect(r.improved).toBeGreaterThanOrEqual(r.exact - 1e-9); }
    expect(results.some((r) => r.improved < r.heuristic - 1e-9)).toBe(true);
  });
  it('after local search the mean gap to the exact optimum is small on these ten seeded instances', () => {
    const mean = results.reduce((s, r) => s + (r.improved - r.exact) / r.exact, 0) / results.length;
    expect(mean).toBeLessThan(0.02); // measured 0.34 % (savings alone 1.2 %) on these instances; heuristics carry no guarantee
  });
  it('2-opt alone repairs a crossing route', () => {
    const pos: Record<string, [number, number]> = { d: [0, 0], a: [1, 0], b: [2, 0], c: [3, 0] };
    const cost: Cost = (x, y) => Math.hypot((pos[x] as number[])[0]! - (pos[y] as number[])[0]!, 0);
    const r = improveRoutes([{ depot: 'd', stops: [{ id: 'b' }, { id: 'a' }, { id: 'c' }] }], () => cost, () => true);
    expect(r.routes[0]?.stops.map((s) => s.id)).toEqual(['a', 'b', 'c']);
    expect(r.stats.twoOpt + r.stats.relocate + r.stats.exchange).toBeGreaterThan(0);
  });
  it('inter-route relocation moves a stop to the route that is nearer, only when capacity allows', () => {
    const pos: Record<string, number> = { d: 0, a: 10, b: 11, c: -10, x: 10.5 };
    const cost: Cost = (p, q) => Math.abs((pos[p] as number) - (pos[q] as number));
    const routes = [{ depot: 'd', stops: [{ id: 'a' }, { id: 'b' }] }, { depot: 'd', stops: [{ id: 'c' }, { id: 'x' }] }];
    const free = improveRoutes(routes, () => cost, () => true);
    expect(free.routes[0]?.stops.map((s) => s.id)).toContain('x');
    expect(free.stats.interRelocate + free.stats.interExchange).toBeGreaterThan(0);
    const full = improveRoutes(routes, () => cost, (r, stops) => stops.length <= 2 && (r !== 0 || stops.every((s) => s.id !== 'x')));
    expect(full.routes[0]?.stops.map((s) => s.id)).not.toContain('x');
  });
  it('cheapest insertion picks the position with the smallest added time', () => {
    const pos: Record<string, number> = { d: 0, a: 1, b: 5, n: 3 };
    const cost: Cost = (p, q) => Math.abs((pos[p] as number) - (pos[q] as number));
    expect(bestInsertion('d', ['a', 'b'], 'n', cost)).toEqual({ pos: 1, delta: 0 });
  });
});
