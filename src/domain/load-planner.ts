import type { CapacityLimit, CapacityUse, CatalogueItem, LoadLine, VehicleType } from './model';

/** Relative tolerance for floating comparisons; far below any material overload. */
export const TOLERANCE = 1e-9;
const within = (used: number, cap: number): boolean => used <= cap * (1 + TOLERANCE);
const wholeUnits = (x: number): number => Math.floor(x * (1 + TOLERANCE) + TOLERANCE);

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
): CandidateLoad | null {
  const items: CatalogueItem[] = [];
  for (const [id, qty] of remaining) {
    const item = catalogue.get(id);
    if (item && qty > 0 && unitMisfit(item, v) === null) items.push(item);
  }
  items.sort((a, b) => a.priority - b.priority || dominantUse(b, v) - dominantUse(a, v) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  let massLeft = v.payloadKg;
  let volLeft = v.cargoVolumeM3;
  let slotsLeft = v.palletSlots;
  const use: CapacityUse = { massKg: 0, volumeM3: 0, slots: 0 };
  const lines: LoadLine[] = [];
  let units = 0;
  for (const item of items) {
    let q = remaining.get(item.id) ?? 0;
    q = Math.min(q, wholeUnits(massLeft / item.massKg));
    if (volLeft !== null) q = Math.min(q, wholeUnits(volLeft / item.volumeM3));
    if (slotsLeft !== null && item.palletSlots > 0) q = Math.min(q, Math.floor(slotsLeft / item.palletSlots));
    if (q <= 0) continue;
    lines.push({ itemId: item.id, quantity: q });
    units += q;
    massLeft -= q * item.massKg;
    use.massKg += q * item.massKg;
    use.volumeM3 += q * item.volumeM3;
    use.slots += q * item.palletSlots;
    if (volLeft !== null) volLeft -= q * item.volumeM3;
    if (slotsLeft !== null) slotsLeft -= q * item.palletSlots;
  }
  return units > 0 ? { lines, use, units } : null;
}
