import type { Plan, Scenario } from '../model';

/**
 * Illustrative operating cost of a plan (SPEC 5.15): a fixed cost per vehicle that makes at least one trip, plus cost per
 * driven km and per operating hour (driving and handling). Rates come from the scenario's design block and are
 * assumptions of the exercise, not measurements. A vehicle type split by home (`type-at-hub`) uses the rates of its original type.
 */
export interface TransportCost { vehiclesUsed: number; fixed: number; distance: number; time: number; total: number }
/** Vehicle types split by home are named `<type>-at-<hub>` (ids may not contain other separators). */
export const SPLIT = '-at-';
export const baseTypeId = (id: string, known: readonly string[]): string =>
  [...known].sort((a, b) => b.length - a.length).find((k) => id === k || id.startsWith(k + SPLIT)) ?? id;

export function transportCost(s: Scenario, plan: Plan): TransportCost {
  const rates = new Map((s.design?.vehicleCosts ?? []).map((c) => [c.typeId, c]));
  const used = new Set<string>();
  let fixed = 0, distance = 0, time = 0;
  const known = [...rates.keys()];
  for (const t of plan.trips) {
    const rate = rates.get(baseTypeId(t.vehicleInstanceId.split('#')[0] ?? '', known));
    if (!rate) continue;
    if (!used.has(t.vehicleInstanceId)) { used.add(t.vehicleInstanceId); fixed += rate.fixed; }
    distance += rate.perKm * t.distanceKm;
    time += rate.perHour * (t.driveHours + t.handlingHours);
  }
  return { vehiclesUsed: used.size, fixed, distance, time, total: fixed + distance + time };
}

export const facilityCost = (s: Scenario, hubIds: readonly string[]): number => {
  const cands = new Map((s.design?.candidates ?? []).map((c) => [c.id, c]));
  return hubIds.reduce((n, id) => { const c = cands.get(id); return n + (c && !c.existing ? c.cost : 0); }, 0);
};
