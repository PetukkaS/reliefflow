import { amounts, deliveryRecords, siteService } from './analysis';
import { estimateLeg } from './geo';
import { distinctSpeeds, isTransfer, usesRounds, legKey, legPairs, LIMITS, PlanningError, type CapacityUse, type LatLon, type LegMap, type Plan, type RouteLeg, type Scenario, type SiteLegs } from './model';
import { computeMeasures, DEFAULT_HORIZON_HOURS, type Measures } from './measures';
import { planScenario } from './scheduler';

/**
 * Offline comparison and fleet sensitivity (SPEC 5.6). Routes come only from a stored snapshot or from
 * straight-line estimates; this module has no way to reach a routing service.
 */

/** Only what scheduling needs: no geometry. Pairs without an entry are estimated. */
export type SnapshotLeg = ({ status: 'road'; distanceKm: number } | { status: 'unavailable' }) & { capturedAt: string; provider: string };
export interface RouteSnapshot { legs: Record<string, SnapshotLeg> }
export const emptySnapshot = (): RouteSnapshot => ({ legs: {} });

/** Date of the oldest stored leg, or null when nothing is stored. */
export const oldestCapture = (s: RouteSnapshot): string | null => Object.values(s.legs).map((l) => l.capturedAt).sort()[0] ?? null;
/** Same routing answer, regardless of when it was captured. */
const sameRoute = (a: SnapshotLeg, b: SnapshotLeg): boolean =>
  a.status === 'road' ? b.status === 'road' && a.distanceKm === b.distanceKm : b.status === 'unavailable';

export const pairKey = (a: LatLon, b: LatLon): string => `${a.lat.toFixed(6)},${a.lon.toFixed(6)}>${b.lat.toFixed(6)},${b.lon.toFixed(6)}`;

/** Directed pairs a plan may need: depot and hub origins to sites, and depot to hubs (SPEC 5.11). */
function pairs(s: Scenario): { originId: string; siteId: string; out: [LatLon, LatLon]; back: [LatLon, LatLon] }[] {
  const hubs = (s.hubs ?? []).map((x) => x.id);
  return legPairs(s, s.sites.map((x) => x.id), hubs, hubs, usesRounds(s)).map((p) => ({ originId: p.originId, siteId: p.destId, out: [p.from, p.to], back: [p.to, p.from] }));
}

/** Adds the road and no-route legs of a calculated plan to a snapshot (returns a new snapshot). */
export function captureRoutes(previous: RouteSnapshot, scenario: Scenario, legs: LegMap, capturedAt: string, provider: string): RouteSnapshot {
  const out: Record<string, SnapshotLeg> = { ...previous.legs };
  const add = (a: LatLon, b: LatLon, leg: RouteLeg): void => {
    // built-in graph routes are recalculated when needed, never stored
    if (leg.status !== 'estimate' && leg.source === 'graph') return;
    // a "no route" answer replaces an older distance even if the plan shows a hypothetical straight line
    if (leg.status === 'estimate' && !leg.noRoute) return;
    out[pairKey(a, b)] = leg.status === 'road' ? { status: 'road', distanceKm: leg.distanceKm, capturedAt, provider } : { status: 'unavailable', capturedAt, provider };
  };
  for (const p of pairs(scenario)) {
    // stored routes (OSRM) do not depend on the vehicle, so any speed's legs will do
    const found = distinctSpeeds(scenario, true).map((v) => legs.get(legKey(p.originId, p.siteId, v))).find((l) => l !== undefined);
    if (!found) continue;
    add(...p.out, found.outbound);
    add(...p.back, found.inbound);
  }
  return { legs: out };
}

/** The part of a snapshot that belongs to this scenario's coordinates. */
export function snapshotFor(scenario: Scenario, snapshot: RouteSnapshot): RouteSnapshot {
  const legs: Record<string, SnapshotLeg> = {};
  for (const p of pairs(scenario)) {
    for (const [a, b] of [p.out, p.back]) {
      const k = pairKey(a, b);
      const leg = snapshot.legs[k];
      if (leg) legs[k] = leg;
    }
  }
  return { legs };
}

export interface Provenance { road: number; estimate: number; unavailable: number }

/** `network` holds legs already calculated on the built-in road graph; they take the place of stored routes. */
export function legsFromSnapshot(scenario: Scenario, snapshot: RouteSnapshot, network?: LegMap): { legs: LegMap; provenance: Provenance } {
  const legs = new Map<string, SiteLegs>();
  const provenance: Provenance = { road: 0, estimate: 0, unavailable: 0 };
  const speeds = distinctSpeeds(scenario, true);
  if (network && scenario.settings.routingMode === 'road') {
    for (const p of pairs(scenario)) {
      let counted = false;
      for (const v of speeds) {
        const found = network.get(legKey(p.originId, p.siteId, v));
        if (!found) continue;
        legs.set(legKey(p.originId, p.siteId, v), found);
        if (!counted) for (const l of [found.outbound, found.inbound]) provenance[l.status]++;
        counted = true;
      }
    }
    return { legs, provenance };
  }
  const useRoad = scenario.settings.routingMode === 'road';
  const leg = (a: LatLon, b: LatLon): RouteLeg => {
    const stored = useRoad ? snapshot.legs[pairKey(a, b)] : undefined;
    if (stored?.status === 'road') {
      provenance.road++;
      // geometry is not stored; it is never used for allocation, scheduling or metrics
      return { status: 'road', geometry: [a, b], distanceKm: stored.distanceKm, source: 'osrm' };
    }
    if (stored?.status === 'unavailable') {
      provenance.unavailable++;
      return { status: 'unavailable', source: 'osrm', reason: 'stored route snapshot: no road route' };
    }
    provenance.estimate++;
    return estimateLeg(a, b, useRoad ? 'no stored road route' : 'estimate-only mode');
  };
  for (const p of pairs(scenario)) {
    const made = { outbound: leg(...p.out), inbound: leg(...p.back) };
    for (const v of speeds) legs.set(legKey(p.originId, p.siteId, v), made); // not speed dependent: one answer for all
  }
  return { legs, provenance };
}

export interface Summary {
  requested: CapacityUse; delivered: CapacityUse; unallocated: CapacityUse;
  trips: number; distanceKm: number; driveHours: number; operatingHours: number;
  /** null when nothing is delivered: no time is reported as if it were a success. */
  finalDeliveryHours: number | null;
  fleetCompletionHours: number | null;
  /** Operating hours / (fleet completion x active vehicles); null without trips. */
  vehicleUtilisation: number | null;
  massUtilisation: number | null;
  /** Waiting proxy, time to 90 % and worst-served site over the horizon (SPEC 5.10). */
  measures: Measures;
  sites: { siteId: string; itemId: string; requested: number; delivered: number }[];
}

export function summarise(scenario: Scenario, plan: Plan, horizonHours: number = DEFAULT_HORIZON_HOURS): Summary {
  const m = plan.metrics;
  const lines = scenario.sites.flatMap((s) => s.demand);
  const any = plan.trips.length > 0;
  const available = m.makespanHours * m.vehicles.length;
  return {
    requested: amounts(scenario, lines),
    delivered: amounts(scenario, plan.trips.filter((t) => !isTransfer(t)).flatMap((t) => t.load)),
    unallocated: amounts(scenario, plan.unallocated),
    trips: m.tripCount, distanceKm: m.totalDistanceKm, driveHours: m.totalDriveHours, operatingHours: m.totalOperatingHours,
    finalDeliveryHours: m.finalDeliveryHours,
    fleetCompletionHours: any ? m.makespanHours : null,
    vehicleUtilisation: any && available > 0 ? m.totalOperatingHours / available : null,
    massUtilisation: m.utilisation.mass.ratio,
    measures: computeMeasures(scenario, deliveryRecords(plan), horizonHours),
    sites: siteService(scenario, plan, { fraction: 1 }).flatMap((s) => s.items.map((i) => ({ siteId: s.siteId, itemId: i.itemId, requested: i.requested, delivered: i.delivered }))),
  };
}

export interface Difference { absolute: number | null; percent: number | null }
/** b - a. Percent only when the baseline is non-zero and both values exist. */
export function difference(a: number | null, b: number | null): Difference {
  if (a === null || b === null) return { absolute: null, percent: null };
  // sums taken in another order differ in the last digits; that is not a difference
  const d = Math.abs(b - a) <= 1e-9 * Math.max(1, Math.abs(a)) ? 0 : b - a;
  return { absolute: d, percent: a !== 0 ? (d / Math.abs(a)) * 100 : null };
}

export interface Side { scenario: Scenario; routes: RouteSnapshot; network?: LegMap }
export interface Evaluated { plan: Plan; summary: Summary; provenance: Provenance }
export type Evaluation = { ok: true; value: Evaluated } | { ok: false; error: string };

export function evaluateScenario(scenario: Scenario, routes: RouteSnapshot, network?: LegMap, horizonHours: number = DEFAULT_HORIZON_HOURS): Evaluation {
  try {
    const { legs, provenance } = legsFromSnapshot(scenario, routes, network);
    const plan = planScenario(scenario, legs, 0);
    return { ok: true, value: { plan, summary: summarise(scenario, plan, horizonHours), provenance } };
  } catch (e) {
    if (e instanceof PlanningError) return { ok: false, error: e.message };
    throw e;
  }
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const byId = <T extends { id: string }>(list: readonly T[]): T[] => [...list].sort((a, b) => (a.id < b.id ? -1 : 1));

/** Differences in assumptions that make a comparison something other than like-for-like. */
function assumptionNotes(a: Scenario, b: Scenario): string[] {
  const notes: string[] = [];
  if (a.settings.routingMode !== b.settings.routingMode) notes.push(`Routing mode differs (${a.settings.routingMode} vs ${b.settings.routingMode}).`);
  if (!same(a.depot?.location, b.depot?.location)) notes.push('Geography differs: the depot location is not the same.');
  const places = (s: Scenario): unknown => byId(s.sites).map((x) => [x.id, x.location]);
  if (!same(places(a), places(b))) notes.push('Geography differs: delivery sites or their locations are not the same.');
  const demand = (s: Scenario): unknown => byId(s.sites).map((x) => [x.id, [...x.demand].filter((d) => d.quantity > 0).sort((p, q) => (p.itemId < q.itemId ? -1 : 1))]);
  if (!same(demand(a), demand(b))) notes.push('Requested demand differs.');
  const cargo = (s: Scenario): unknown => byId(s.catalogue).map((i) => [i.id, i.massKg, i.volumeM3, i.palletSlots]);
  if (!same(cargo(a), cargo(b))) notes.push('Cargo unit definitions differ.');
  const fleet = (s: Scenario): unknown => byId(s.fleet).map((v) => [v.id, v.count, v.payloadKg, v.cargoVolumeM3, v.palletSlots, v.averageSpeedKmh, v.maxSpeedKmh]);
  if (!same(fleet(a), fleet(b))) notes.push('Fleet differs.');
  if (a.settings.loadMinutes !== b.settings.loadMinutes || a.settings.unloadMinutes !== b.settings.unloadMinutes) notes.push('Handling times differ.');
  const priorities = (s: Scenario): unknown => [byId(s.sites).map((x) => [x.id, x.priority]), byId(s.catalogue).map((i) => [i.id, i.priority])];
  if (!same(priorities(a), priorities(b))) notes.push('Priorities differ.');
  const conditions = (s: Scenario): unknown => (s.conditions ?? []).map((c) => JSON.stringify([c.kind, c.location, c.factor, c.bearingDeg])).sort();
  if (!same(conditions(a), conditions(b))) notes.push('Road conditions differ.');
  const closures = (s: Scenario): unknown => (s.closures ?? []).map((c) => (c.kind === 'road' ? [c.kind, c.location] : [c.kind, c.siteId])).map((c) => JSON.stringify(c)).sort();
  if (!same(closures(a), closures(b))) notes.push('Closures differ.');
  return notes;
}

export interface Comparison { baseline: Evaluation; other: Evaluation; notes: string[] }

/** Both sides read one merged set of stored routes, so identical geography gets identical distances. */
export function compareScenarios(a: Side, b: Side, horizonHours: number = DEFAULT_HORIZON_HOURS): Comparison {
  const merged: RouteSnapshot = { legs: { ...b.routes.legs, ...a.routes.legs } };
  const baseline = evaluateScenario(a.scenario, merged, a.network, horizonHours);
  const other = evaluateScenario(b.scenario, merged, b.network, horizonHours);
  const notes = assumptionNotes(a.scenario, b.scenario);
  const conflicting = Object.entries(a.routes.legs).filter(([k, leg]) => {
    const theirs = b.routes.legs[k];
    return theirs !== undefined && !sameRoute(leg, theirs);
  }).length;
  if (conflicting > 0) notes.push(`Stored road routes differ for ${conflicting} connection(s); the baseline's values are used for both.`);
  for (const [label, side, result] of [['Baseline', a, baseline], ['Comparison', b, other]] as const) {
    if (result.ok && side.scenario.settings.routingMode === 'road' && result.value.provenance.estimate > 0) {
      notes.push(side.network
        ? `${label}: ${result.value.provenance.estimate} leg(s) have no road route and use the hypothetical straight line you chose.`
        : `${label}: ${result.value.provenance.estimate} leg(s) have no stored road route and use straight-line estimates. Run Plan on that scenario and save it to store them.`);
    }
  }
  // whole units per site and item: summed mass or volume would differ by rounding with trip order
  const delivered = (s: Summary): unknown => s.sites.filter((x) => x.delivered > 0).map((x) => `${x.siteId}|${x.itemId}|${x.delivered}`).sort();
  if (baseline.ok && other.ok && !same(delivered(baseline.value.summary), delivered(other.value.summary))) {
    notes.push('The two plans deliver different amounts, so times and distances are not like-for-like.');
  }
  if (baseline.ok && other.ok) {
    const [x, y] = [baseline.value.summary.measures.requestedUnits, other.value.summary.measures.requestedUnits];
    if (x !== y) notes.push(`The scenarios request different amounts (${x} and ${y} units): the waiting proxy sums over requested units, so it is not like-for-like.`);
  }
  return { baseline, other, notes };
}

export const MAX_SENSITIVITY_STEPS = 21;

export interface SensitivityRow { count: number; result: Evaluation }

/** Replans with `from`..`to` vehicles of one type, using the same routes for every step. */
export function fleetSensitivity(scenario: Scenario, routes: RouteSnapshot, typeId: string, from: number, to: number, network?: LegMap, horizonHours: number = DEFAULT_HORIZON_HOURS): SensitivityRow[] {
  const type = scenario.fleet.find((v) => v.id === typeId);
  if (!type) throw new PlanningError('Unknown vehicle type');
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from) throw new PlanningError('Enter a whole-number range with 0 ≤ from ≤ to.');
  if (to - from + 1 > MAX_SENSITIVITY_STEPS) throw new PlanningError(`At most ${MAX_SENSITIVITY_STEPS} vehicle counts per analysis.`);
  const others = scenario.fleet.reduce((n, v) => n + (v.id === typeId ? 0 : v.count), 0);
  if (others + to > LIMITS.vehicles) throw new PlanningError(`At most ${LIMITS.vehicles} vehicles in total (${others} are of other types).`);
  const rows: SensitivityRow[] = [];
  for (let count = from; count <= to; count++) {
    const variant = { ...scenario, fleet: scenario.fleet.map((v) => (v.id === typeId ? { ...v, count } : v)) };
    rows.push({ count, result: evaluateScenario(variant, routes, network, horizonHours) });
  }
  return rows;
}
