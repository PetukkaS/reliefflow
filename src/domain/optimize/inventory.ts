import type { Priority } from '../model';

/**
 * Pre-positioning of a fixed total stock (SPEC 5.15). Pure and deterministic. The total of every item is placed in full
 * or the result is infeasible; nothing is created or lost. This is a finite-stock method: it must never be applied to the
 * unlimited central depot of earlier versions (that would only redistribute stock that never runs out).
 */
export interface StockItem { id: string; massKg: number; volumeM3: number; palletSlots: number; priority: Priority; total: number }
export interface StockHome {
  id: string; central: boolean;
  /** Storage limits; null = unlimited. */
  storage: { massKg: number; volumeM3?: number; palletSlots?: number } | null;
  /** Units of each item demanded by the sites served from this home. */
  demand: Record<string, number>;
  /** Regional minimum stock: this share (0..1) of the home's demand is held at the home, when stock allows. */
  minShare?: number;
}
export const INVENTORY_STRATEGIES = ['central', 'proportional', 'priority-first', 'central-reserve'] as const;
export type InventoryStrategy = (typeof INVENTORY_STRATEGIES)[number];
export interface InventoryProblem { items: readonly StockItem[]; homes: readonly StockHome[]; strategy: InventoryStrategy; /** Share of each item kept at the central depot under 'central-reserve' (default 0.3). */ reserveShare?: number }
export interface InventoryResult { feasible: boolean; stock: Record<string, Record<string, number>>; notes: string[]; method: string }
const EPS = 1e-9;

interface Left { mass: number; vol: number; slots: number }
const fits = (it: StockItem, l: Left): number => {
  let n = it.massKg > 0 ? Math.floor((l.mass + EPS) / it.massKg) : Infinity;
  if (it.volumeM3 > 0) n = Math.min(n, Math.floor((l.vol + EPS) / it.volumeM3));
  if (it.palletSlots > 0) n = Math.min(n, Math.floor((l.slots + EPS) / it.palletSlots));
  return Math.max(0, n);
};
const take = (it: StockItem, l: Left, q: number): void => { l.mass -= q * it.massKg; l.vol -= q * it.volumeM3; l.slots -= q * it.palletSlots; };

/** Largest-remainder rounding of `weights` shares of `total`, deterministic by index. */
function split(total: number, weights: readonly number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) return weights.map(() => 0);
  const raw = weights.map((w) => (total * w) / sum);
  const out = raw.map(Math.floor);
  let rest = total - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => ({ i, f: r - Math.floor(r) })).sort((a, b) => b.f - a.f || a.i - b.i);
  for (const { i } of order) { if (rest <= 0) break; out[i] = (out[i] ?? 0) + 1; rest--; }
  return out;
}

export function prepositionInventory(p: InventoryProblem): InventoryResult {
  const notes: string[] = [];
  const stock: Record<string, Record<string, number>> = Object.fromEntries(p.homes.map((h) => [h.id, {}]));
  const central = p.homes.find((h) => h.central);
  if (!central) return { feasible: false, stock, notes: ['A central depot is required.'], method: p.strategy };
  const left = new Map<string, Left>(p.homes.map((h) => [h.id, h.storage ? { mass: h.storage.massKg, vol: h.storage.volumeM3 ?? Infinity, slots: h.storage.palletSlots ?? Infinity } : { mass: Infinity, vol: Infinity, slots: Infinity }]));
  const items = p.strategy === 'priority-first' || p.strategy === 'central-reserve'
    ? [...p.items].sort((a, b) => a.priority - b.priority || (a.id < b.id ? -1 : 1))
    : [...p.items];
  const reserve = p.strategy === 'central-reserve' ? Math.min(Math.max(p.reserveShare ?? 0.3, 0), 1) : 0;
  let feasible = true;
  const regional = p.homes.filter((h) => !h.central);
  const place = (homeId: string, it: StockItem, q: number): number => {
    const l = left.get(homeId) as Left;
    const n = Math.min(q, fits(it, l));
    if (n > 0) { take(it, l, n); const row = stock[homeId] as Record<string, number>; row[it.id] = (row[it.id] ?? 0) + n; }
    return n;
  };
  const remaining = new Map<string, number>(items.map((it) => [it.id, it.total]));
  const left_ = (it: StockItem): number => remaining.get(it.id) ?? 0;
  if (p.strategy !== 'central') {
    // pass 1: regional minimums for every item before any proportional share, so an early item cannot use up the storage a later one needs
    for (const it of items) for (const h of regional) {
      const want = Math.ceil((h.minShare ?? 0) * (h.demand[it.id] ?? 0));
      const got = place(h.id, it, Math.min(want, left_(it)));
      remaining.set(it.id, left_(it) - got);
      if (got < want) { notes.push(`Minimum stock of ${it.id} at ${h.id}: ${got} of ${want} units placed.`); if ((h.minShare ?? 0) > 0) feasible = false; }
    }
    // pass 2: the proportional share of what is left, keeping the reserve at the centre
    for (const it of items) {
      const forRegions = Math.floor(left_(it) * (1 - reserve));
      const weights = regional.map((h) => Math.max(0, (h.demand[it.id] ?? 0) - (stock[h.id]?.[it.id] ?? 0)));
      const shares = split(forRegions, weights);
      for (const [i, h] of regional.entries()) remaining.set(it.id, left_(it) - place(h.id, it, shares[i] ?? 0));
    }
  }
  for (const it of items) {
    // the rest, including what storage limits pushed back, goes to the central depot
    remaining.set(it.id, left_(it) - place(central.id, it, left_(it)));
    if (left_(it) > 0) {
      // central storage is full: spill to any home with room, largest room first, so that the total is still placed
      for (const h of [...regional].sort((a, b2) => fits(it, left.get(b2.id) as Left) - fits(it, left.get(a.id) as Left) || (a.id < b2.id ? -1 : 1))) remaining.set(it.id, left_(it) - place(h.id, it, left_(it)));
    }
    if (left_(it) > 0) { feasible = false; notes.push(`${left_(it)} units of ${it.id} do not fit in any storage.`); }
  }
  return { feasible, stock, notes, method: p.strategy };
}

/** Every item's total is placed exactly, and no storage limit is exceeded. */
export function inventoryConserved(p: InventoryProblem, r: InventoryResult): boolean {
  const itemOk = p.items.every((it) => p.homes.reduce((n, h) => n + (r.stock[h.id]?.[it.id] ?? 0), 0) === it.total);
  const storageOk = p.homes.every((h) => {
    if (!h.storage) return true;
    const used = p.items.reduce((n, it) => { const q = r.stock[h.id]?.[it.id] ?? 0; return { m: n.m + q * it.massKg, v: n.v + q * it.volumeM3, s: n.s + q * it.palletSlots }; }, { m: 0, v: 0, s: 0 });
    return used.m <= h.storage.massKg + 1e-6 && used.v <= (h.storage.volumeM3 ?? Infinity) + 1e-6 && used.s <= (h.storage.palletSlots ?? Infinity) + 1e-6;
  });
  return itemOk && storageOk;
}
