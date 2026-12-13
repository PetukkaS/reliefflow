import type { CapacityLimit, CapacityUse, CatalogueItem, LoadLine, VehicleType } from './model';

/** Relative tolerance for floating comparisons; far below any material overload. */
export const TOLERANCE = 1e-9;
const within = (used: number, cap: number): boolean => used <= cap * (1 + TOLERANCE);
/** Largest whole count that keeps `used + n * each` within the same tolerated ceiling the invariant checks. */
function wholeUnits(used: number, each: number, cap: number): number {
  let n = Math.max(0, Math.floor((cap * (1 + TOLERANCE) - used) / each));
  while (n > 0 && !within(used + n * each, cap)) n--;
  return n;
}

export function limitOf(v: VehicleType): CapacityLimit {
  return { massKg: v.payloadKg, volumeM3: v.cargoVolumeM3, slots: v.palletSlots };
}

/** Why a single unit of `item` cannot be loaded on an empty vehicle of type `v` (null = fits). */
export function unitMisfit(item: CatalogueItem, v: VehicleType): string | null {
  if (!within(item.massKg, v.payloadKg)) return 'exceeds payload';
  if (v.cargoVolumeM3 !== null && !within(item.volumeM3, v.cargoVolumeM3)) return 'exceeds cargo volume';
  if (v.palletSlots !== null && item.palletSlots > v.palletSlots) return 'needs more pallet slots than available';
  return null;
}

/** Dominant relative use of one unit across all modelled capacity dimensions. */
export function dominantUse(item: CatalogueItem, v: VehicleType): number {
  let d = item.massKg / v.payloadKg;
  if (v.cargoVolumeM3 !== null) d = Math.max(d, item.volumeM3 / v.cargoVolumeM3);
  if (v.palletSlots !== null && v.palletSlots > 0) d = Math.max(d, item.palletSlots / v.palletSlots);
  return d;
}

export interface CandidateLoad { lines: LoadLine[]; use: CapacityUse; units: number }

/**
 * Greedy candidate load for one vehicle type: items sorted by priority (high first), then
 * descending dominant use (id tie-break), whole units, all modelled capacity dimensions, non-fitting items skipped.
 * `remaining` maps itemId -> units still needed. Pure; returns null when nothing fits.
 */
export function buildCandidateLoad(
  catalogue: ReadonlyMap<string, CatalogueItem>,
  remaining: ReadonlyMap<string, number>,
  v: VehicleType,
  /** Capacity already taken by earlier stops of the same round. */
  base: CapacityUse = { massKg: 0, volumeM3: 0, slots: 0 },
): CandidateLoad | null {
  const items: CatalogueItem[] = [];
  for (const [id, qty] of remaining) {
    const item = catalogue.get(id);
    if (item && qty > 0 && unitMisfit(item, v) === null) items.push(item);
  }
  items.sort((a, b) => a.priority - b.priority || dominantUse(b, v) - dominantUse(a, v) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const use: CapacityUse = { ...base };
  const startUse = { ...base };
  const lines: LoadLine[] = [];
  let units = 0;
  for (const item of items) {
    let q = remaining.get(item.id) ?? 0;
    q = Math.min(q, wholeUnits(use.massKg, item.massKg, v.payloadKg));
    if (v.cargoVolumeM3 !== null) q = Math.min(q, wholeUnits(use.volumeM3, item.volumeM3, v.cargoVolumeM3));
    if (v.palletSlots !== null && item.palletSlots > 0) q = Math.min(q, Math.floor((v.palletSlots - use.slots) / item.palletSlots));
    if (q <= 0) continue;
    lines.push({ itemId: item.id, quantity: q });
    units += q;
    use.massKg += q * item.massKg;
    use.volumeM3 += q * item.volumeM3;
    use.slots += q * item.palletSlots;
  }
  return units > 0 ? { lines, use: { massKg: use.massKg - startUse.massKg, volumeM3: use.volumeM3 - startUse.volumeM3, slots: use.slots - startUse.slots }, units } : null;
}
