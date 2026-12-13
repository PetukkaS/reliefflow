import type { AllocationPolicy, RoutingStrategy } from '../domain/model';
export function fmtHours(hours: number): string {
  if (!Number.isFinite(hours)) return 'n/a';
  const totalMin = Math.round(hours * 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h > 0 ? `${h} h ${String(m).padStart(2, '0')} min` : `${m} min`;
}

export function fmtClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')}`;
}

export const POLICY_TEXT: Record<AllocationPolicy, { name: string; help: string }> = {
  'shortest-time': { name: 'Shortest travel time (baseline)', help: 'The source with the shortest one-way drive among those that can serve the site now. Ignores queues and the size of the vehicles based there.' },
  'shortest-feasible': { name: 'Shortest feasible travel time', help: 'Like the baseline, but only sources whose stock covers the whole remaining demand of the site, when any does.' },
  'earliest-delivery': { name: 'Earliest estimated delivery', help: 'The candidate that would unload first if the vehicle started now. Ignores vehicle availability and existing assignments.' },
  'earliest-completion': { name: 'Earliest completion with vehicle availability', help: 'The candidate whose vehicle is back first, counting when it is free, stock timing, loading, driving both ways and unloading.' },
  'capacity-aware': { name: 'Capacity-aware', help: 'The candidate with the least time per kilogram carried, so small vehicles are not given large demands.' },
  'priority-weighted': { name: 'Priority-weighted', help: 'High-priority sites use the earliest completion; lower priorities weigh the load carried more and more (time weight 1, 0.5, 0).' },
  'load-balanced': { name: 'Load-balanced hubs', help: 'The source whose vehicles are on average least busy, plus its drive time, so work is spread over depots and hubs.' },
};
export const ROUTING_TEXT: Record<RoutingStrategy, { name: string; help: string }> = {
  single: { name: 'Single stop per trip (baseline)', help: 'Each trip serves one site and returns, as in v0.6.' },
  'nearest-neighbour': { name: 'Nearest neighbour', help: 'After the most urgent site, drive to the nearest site that still fits on the vehicle, and repeat.' },
  savings: { name: 'Clarke-Wright savings', help: 'Merge sites into one round when that saves driving, within the vehicle capacity and round limits.' },
  'cheapest-insertion': { name: 'Cheapest feasible insertion', help: 'Insert the waiting site, at the position, that adds the least driving time.' },
  'priority-insertion': { name: 'Priority-aware insertion', help: 'Cheapest insertion with the added time weighted 0.5, 1 and 2 for high, normal and low priority sites, so urgent sites are worth a detour.' },
};
export const fmtKm = (km: number): string => `${km.toFixed(1)} km`;
export const fmtPct = (ratio: number | null): string => (ratio === null ? 'N/A' : `${(ratio * 100).toFixed(0)} %`);
export const fmtNum = (n: number, digits = 0): string => n.toLocaleString('en', { maximumFractionDigits: digits });

const POINTS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'] as const;
const ARROWS = ['↑', '↗', '→', '↘', '↓', '↙', '←', '↖'] as const;
const pointOf = (bearingDeg: number): number => Math.round((((bearingDeg % 360) + 360) % 360) / 45) % 8;
/** Compass direction of a heading in degrees, e.g. "north-east". */
export const compass = (bearingDeg: number): string => POINTS[pointOf(bearingDeg)] as string;
export const arrowOf = (bearingDeg: number): string => ARROWS[pointOf(bearingDeg)] as string;

/** One-line description of a road condition: kind, road, speed factor and direction. */
export const conditionText = (c: { kind: string; name: string; factor: number; bearingDeg: number | null }): string =>
  `${c.name} · speed × ${c.factor} · ${c.bearingDeg === null ? 'both directions' : `${arrowOf(c.bearingDeg)} towards ${compass(c.bearingDeg)}`}`;
