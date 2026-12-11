import { homeIdOf, type LatLon, type Scenario, type VehicleType } from '../domain/model';
import type { AccessField } from '../infrastructure/road-network';

export interface AccessOrigin { from: LatLon; speedKmh: number; limitHours: number | undefined }
/**
 * Where drive times start: the depot with the chosen vehicle's speed or, when the scenario has hubs, every place with stock
 * (the depot and each hub holding stock or receiving a transfer) at the speed and drive-time limit of its fastest vehicle type.
 */
export function accessOrigins(scenario: Scenario, chosenSpeedKmh: number): AccessOrigin[] {
  const depot = scenario.depot;
  if (!depot) return [];
  const hubs = (scenario.hubs ?? []).filter((x) => x.stock.some((l) => l.quantity > 0) || (scenario.transfers ?? []).some((t) => t.hubId === x.id));
  if ((scenario.hubs ?? []).length === 0) return [{ from: depot.location, speedKmh: chosenSpeedKmh, limitHours: undefined }];
  const out: AccessOrigin[] = [];
  for (const place of [{ id: depot.id, location: depot.location }, ...hubs]) {
    const types = scenario.fleet.filter((v) => v.count > 0 && homeIdOf(scenario, v) === place.id);
    const best = types.reduce<VehicleType | null>((b, v) => (b === null || v.maxSpeedKmh > b.maxSpeedKmh ? v : b), null);
    if (best) out.push({ from: place.location, speedKmh: best.maxSpeedKmh, limitHours: best.maxDriveHours });
  }
  return out;
}

/** Earliest arrival at every road from any source; a source reaches only what lies within its drive-time limit. null = no source reaches it. */
export function earliest(fields: readonly (AccessField | null)[], limits: readonly (number | undefined)[]): AccessField | null {
  const usable = fields.flatMap((f, i) => (f ? [{ f, limit: limits[i] }] : []));
  const first = usable[0];
  if (!first) return null;
  return { hours: first.f.hours.map((_, i) => usable.reduce<number | null>((best, { f, limit }) => {
    const h = f.hours[i] ?? null;
    if (h === null || (limit !== undefined && h > limit)) return best;
    return best === null || h < best ? h : best;
  }, null)) };
}
