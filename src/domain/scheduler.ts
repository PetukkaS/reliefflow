import { buildCandidateLoad, limitOf, unitMisfit, type CandidateLoad } from './load-planner';
import { computeMetrics } from './metrics';
import {
  LIMITS, PlanningError,
  type CatalogueItem, type LegMap, type Plan, type RouteLeg, type Scenario, type Trip, type Unallocated, type VehicleInstance, type VehicleType,
} from './model';
import { planningReadiness, semanticErrors } from './validation';

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const EPS = 1e-12;

export function expandVehicles(fleet: readonly VehicleType[]): VehicleInstance[] {
  const out: VehicleInstance[] = [];
  for (const t of [...fleet].sort((a, b) => cmp(a.id, b.id))) {
    for (let i = 0; i < t.count; i++) out.push({ id: `${t.id}#${i + 1}`, typeId: t.id, index: i });
  }
  return out;
}

function legKm(leg: RouteLeg): number | null {
  return leg.status === 'unavailable' ? null : leg.distanceKm;
}

/** Reason a unit cannot be carried by any active vehicle type, or null when some type fits it. */
function infeasibleReason(item: CatalogueItem, active: readonly VehicleType[]): string | null {
  if (active.length === 0) return 'no active vehicles (all counts are zero)';
  const reasons = new Set<string>();
  for (const v of active) {
    const r = unitMisfit(item, v);
    if (r === null) return null;
    reasons.add(r);
  }
  const list = [...reasons].join('; ');
  return reasons.size > 1 ? `no single vehicle type fits one unit (${list})` : `a single unit ${list} on every vehicle type`;
}

interface Choice { type: VehicleType; instance: VehicleInstance; load: CandidateLoad; start: number; finish: number; hours: number }

function isBetter(c: Choice, best: Choice | null): boolean {
  if (best === null) return true;
  if (Math.abs(c.finish - best.finish) > EPS) return c.finish < best.finish;
  const dm = c.load.use.massKg - best.load.use.massKg;
  if (Math.abs(dm) > 1e-9) return dm > 0;
  if (c.load.units !== best.load.units) return c.load.units > best.load.units;
  return cmp(c.type.id, best.type.id) < 0;
}

/**
 * Deterministic heuristic (SPEC 5.1): per site (id order) repeatedly build one candidate load per
 * vehicle type and assign the one with the earliest predicted finish to that type's earliest-free
 * instance. Pure: the scenario is not mutated; routing data is supplied via `legs`.
 */
export function planScenario(scenario: Scenario, legs: LegMap, revision: number): Plan {
  const problems = [...planningReadiness(scenario), ...semanticErrors(scenario)];
  if (problems.length > 0) throw new PlanningError(problems.join(' '));

  const catalogue = new Map<string, CatalogueItem>(scenario.catalogue.map((i) => [i.id, i]));
  const active = scenario.fleet.filter((v) => v.count > 0).sort((a, b) => cmp(a.id, b.id));
  const instances = expandVehicles(scenario.fleet);
  const availability = new Map<string, number>(instances.map((i) => [i.id, 0]));
  const warnings: string[] = [];
  const unallocated: Unallocated[] = [];
  const trips: Trip[] = [];

  if (active.some((v) => v.cargoVolumeM3 === null)) warnings.push('Cargo volume is not modelled for some vehicle types; volume was not checked for them.');
  if (active.some((v) => v.palletSlots === null)) warnings.push('Pallet slots are not modelled for some vehicle types; slots were not checked for them.');

  for (const site of [...scenario.sites].sort((a, b) => cmp(a.id, b.id))) {
    const remaining = new Map<string, number>();
    for (const line of [...site.demand].sort((a, b) => cmp(a.itemId, b.itemId))) {
      if (line.quantity <= 0) continue;
      const item = catalogue.get(line.itemId);
      if (!item) throw new PlanningError(`Unknown item ${line.itemId}`);
      const why = infeasibleReason(item, active);
      if (why) unallocated.push({ siteId: site.id, itemId: line.itemId, quantity: line.quantity, reason: why });
      else remaining.set(line.itemId, line.quantity);
    }
    if (remaining.size === 0) continue;

    const siteLegs = legs.get(site.id);
    if (!siteLegs) throw new PlanningError(`No route data for site ${site.id}`);
    const outKm = legKm(siteLegs.outbound);
    const retKm = legKm(siteLegs.inbound);
    if (outKm === null || retKm === null) {
      for (const [itemId, quantity] of remaining) {
        unallocated.push({ siteId: site.id, itemId, quantity, reason: 'no road route (service reports no route)' });
      }
      continue;
    }
    const outLeg = siteLegs.outbound as Trip['outboundLeg'];
    const retLeg = siteLegs.inbound as Trip['returnLeg'];

    while (remaining.size > 0) {
      if (trips.length >= LIMITS.trips) throw new PlanningError('Trip limit exceeded');
      let best: Choice | null = null;
      for (const type of active) {
        const load = buildCandidateLoad(catalogue, remaining, type);
        if (!load) continue;
        // identical instances of a type: the earliest-free one (lowest index on ties) is always best
        const mine = instances.filter((i) => i.typeId === type.id);
        const instance = mine.reduce((p, c) => ((availability.get(c.id) ?? 0) < (availability.get(p.id) ?? 0) ? c : p));
        const start = availability.get(instance.id) ?? 0;
        const hours = (outKm + retKm) / type.averageSpeedKmh;
        const cand: Choice = { type, instance, load, start, finish: start + hours, hours };
        if (isBetter(cand, best)) best = cand;
      }
      if (!best) throw new PlanningError(`Invariant violated: no load fits for remaining demand at ${site.id}`);
      for (const line of best.load.lines) {
        const left = (remaining.get(line.itemId) ?? 0) - line.quantity;
        if (left < 0) throw new PlanningError('Invariant violated: over-allocation');
        if (left === 0) remaining.delete(line.itemId);
        else remaining.set(line.itemId, left);
      }
      availability.set(best.instance.id, best.finish);
      trips.push({
        id: `trip-${trips.length + 1}`, vehicleInstanceId: best.instance.id, siteId: site.id, load: best.load.lines,
        outboundLeg: outLeg, returnLeg: retLeg, distanceKm: outKm + retKm, driveHours: best.hours,
        startHours: best.start, endHours: best.finish, capacityUsed: best.load.use, capacityLimit: limitOf(best.type), speedKmh: best.type.averageSpeedKmh,
      });
    }
  }

  const metrics = computeMetrics(scenario, instances, trips, unallocated);
  if (metrics.estimatedTrips > 0) warnings.push(`${metrics.estimatedTrips} of ${trips.length} trips use straight-line estimates, not driving routes.`);
  if (unallocated.length > 0) warnings.push('Some demand is unallocated; the makespan covers assigned trips only.');
  const plan: Plan = { trips, unallocated, warnings, scenarioRevision: revision, metrics };
  checkInvariants(scenario, plan);
  return plan;
}

/** Conservation, capacity, non-overlap and unique-id checks. Throws PlanningError on violation. */
export function checkInvariants(scenario: Scenario, plan: Plan): void {
  const bal = new Map<string, number>();
  for (const s of scenario.sites) for (const d of s.demand) bal.set(`${s.id}|${d.itemId}`, d.quantity);
  for (const t of plan.trips) for (const l of t.load) bal.set(`${t.siteId}|${l.itemId}`, (bal.get(`${t.siteId}|${l.itemId}`) ?? 0) - l.quantity);
  for (const u of plan.unallocated) bal.set(`${u.siteId}|${u.itemId}`, (bal.get(`${u.siteId}|${u.itemId}`) ?? 0) - u.quantity);
  for (const [k, v] of bal) if (v !== 0) throw new PlanningError(`Invariant violated: conservation ${k} off by ${v}`);
  const ids = new Set<string>();
  const lastEnd = new Map<string, number>();
  for (const t of plan.trips) {
    if (ids.has(t.id)) throw new PlanningError('Invariant violated: duplicate trip id');
    ids.add(t.id);
    const items = new Map(scenario.catalogue.map((i) => [i.id, i]));
    const c = { massKg: 0, volumeM3: 0, slots: 0 };
    for (const line of t.load) { // recompute from the load lines, independent of the planner's own accounting
      const it = items.get(line.itemId);
      if (!it) throw new PlanningError('Invariant violated: unknown item in load');
      c.massKg += line.quantity * it.massKg; c.volumeM3 += line.quantity * it.volumeM3; c.slots += line.quantity * it.palletSlots;
    }
    const l = t.capacityLimit;
    if (c.massKg > l.massKg * (1 + 1e-9)) throw new PlanningError('Invariant violated: mass overload');
    if (l.volumeM3 !== null && c.volumeM3 > l.volumeM3 * (1 + 1e-9)) throw new PlanningError('Invariant violated: volume overload');
    if (l.slots !== null && c.slots > l.slots) throw new PlanningError('Invariant violated: slot overload');
    if (t.startHours < (lastEnd.get(t.vehicleInstanceId) ?? 0) - 1e-9) throw new PlanningError('Invariant violated: vehicle overlap');
    lastEnd.set(t.vehicleInstanceId, t.endHours);
    if (!Number.isFinite(t.endHours) || t.endHours < t.startHours) throw new PlanningError('Invariant violated: schedule');
  }
}
