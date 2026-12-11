import { buildCandidateLoad, limitOf, unitMisfit, type CandidateLoad } from './load-planner';
import { computeMetrics } from './metrics';
import {
  DEFAULT_PRIORITY, LIMITS, legHours, legKey, PHASE_KINDS, PlanningError,
  type CatalogueItem, type LegMap, type Plan, type Scenario, type Site, type SiteLegs, type Trip, type Unallocated, type VehicleInstance, type VehicleType,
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

interface Choice {
  type: VehicleType; instance: VehicleInstance; load: CandidateLoad; start: number; finish: number; hours: number; outHours: number; carriesTop: boolean;
  out: Trip['outboundLeg']; back: Trip['returnLeg'];
}
interface Pending { site: Site; remaining: Map<string, number> }

function isBetter(c: Choice, best: Choice | null): boolean {
  if (best === null) return true;
  if (c.carriesTop !== best.carriesTop) return c.carriesTop;
  if (Math.abs(c.finish - best.finish) > EPS) return c.finish < best.finish;
  const dm = c.load.use.massKg - best.load.use.massKg;
  if (Math.abs(dm) > 1e-9) return dm > 0;
  if (c.load.units !== best.load.units) return c.load.units > best.load.units;
  return cmp(c.type.id, best.type.id) < 0;
}

/**
 * Deterministic priority-aware greedy heuristic (SPEC 5.1 and 5.4): repeatedly take the most urgent site,
 * build one candidate load per vehicle type and assign, preferring loads that carry the site's most urgent
 * item level, the one whose vehicle returns earliest. With equal priorities sites are served in id order.
 * Pure: the scenario is not mutated; routing data is supplied via `legs`.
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

  const closedSites = new Set((scenario.closures ?? []).flatMap((c) => (c.kind === 'site' ? [c.siteId] : [])));
  const queue: Pending[] = [];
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

    const depotId = (scenario.depot as NonNullable<Scenario['depot']>).id;
    const legsOf = (type: VehicleType): SiteLegs | undefined => legs.get(legKey(depotId, site.id, type.maxSpeedKmh));
    const closed = closedSites.has(site.id);
    // whether a place can be reached does not depend on the vehicle, so any active type's legs tell
    const anyLegs = active.map(legsOf).find((l) => l !== undefined);
    if (!anyLegs && !closed) throw new PlanningError(`No route data for site ${site.id}`);
    const siteLegs = anyLegs;
    const blocked = siteLegs ? [siteLegs.outbound, siteLegs.inbound].find((l) => l.status === 'unavailable') : undefined;
    if (closed || !siteLegs || blocked) {
      const reason = closed ? 'connection to the site is closed (manual closure)' : `no road route (${blocked?.status === 'unavailable' ? blocked.reason : 'unavailable'})`;
      for (const [itemId, quantity] of remaining) unallocated.push({ siteId: site.id, itemId, quantity, reason });
      continue;
    }
    queue.push({ site, remaining });
  }

  const loadHours = scenario.settings.loadMinutes / 60;
  const unloadHours = scenario.settings.unloadMinutes / 60;
  const topPriority = (p: Pending): number => Math.min(...[...p.remaining.keys()].map((id) => catalogue.get(id)?.priority ?? DEFAULT_PRIORITY));
  // site priority, then the most urgent item still waiting there; ties keep queue order (site id)
  const urgency = (a: Pending, b: Pending): number => a.site.priority - b.site.priority || topPriority(a) - topPriority(b);

  const depotOf = scenario.depot as NonNullable<Scenario['depot']>;
  while (queue.length > 0) {
    if (trips.length >= LIMITS.trips) throw new PlanningError('Trip limit exceeded');
    const next = queue.reduce((first, p) => (urgency(p, first) < 0 ? p : first));
    const { site, remaining } = next;
    const top = topPriority(next);
    let best: Choice | null = null;
    for (const type of active) {
      const load = buildCandidateLoad(catalogue, remaining, type);
      if (!load) continue;
      const found = legs.get(legKey(depotOf.id, site.id, type.maxSpeedKmh));
      if (!found) throw new PlanningError(`No route data for site ${site.id} at ${type.maxSpeedKmh} km/h (vehicle type ${type.name})`);
      const out = found.outbound as Trip['outboundLeg'];
      const back = found.inbound as Trip['returnLeg'];
      // identical instances of a type: the earliest-free one (lowest index on ties) is always best
      const mine = instances.filter((i) => i.typeId === type.id);
      const instance = mine.reduce((p, c) => ((availability.get(c.id) ?? 0) < (availability.get(p.id) ?? 0) ? c : p));
      const start = availability.get(instance.id) ?? 0;
      const outHours = legHours(out, type.averageSpeedKmh);
      const hours = outHours + legHours(back, type.averageSpeedKmh);
      if (!Number.isFinite((start + loadHours + hours + unloadHours) * 3600)) {
        throw new PlanningError(`The driving time for vehicle type ${type.name} is too large to schedule; check its speeds.`);
      }
      const carriesTop = load.lines.some((line) => catalogue.get(line.itemId)?.priority === top);
      const cand: Choice = { type, instance, load, start, finish: start + (loadHours + hours + unloadHours), hours, outHours, carriesTop, out, back };
      if (isBetter(cand, best)) best = cand;
    }
    if (!best) throw new PlanningError(`Invariant violated: no load fits for remaining demand at ${site.id}`);
    for (const line of best.load.lines) {
      const left = (remaining.get(line.itemId) ?? 0) - line.quantity;
      if (left < 0) throw new PlanningError('Invariant violated: over-allocation');
      if (left === 0) remaining.delete(line.itemId);
      else remaining.set(line.itemId, left);
    }
    if (remaining.size === 0) queue.splice(queue.indexOf(next), 1);
    availability.set(best.instance.id, best.finish);
    const departs = best.start + loadHours;
    const { out, back } = best;
    const arrives = Math.min(best.finish, departs + best.outHours);
    const unloaded = Math.min(best.finish, arrives + unloadHours);
    trips.push({
      id: `trip-${trips.length + 1}`, vehicleInstanceId: best.instance.id, siteId: site.id, load: best.load.lines,
      outboundLeg: out, returnLeg: back, distanceKm: out.distanceKm + back.distanceKm, driveHours: best.hours, handlingHours: loadHours + unloadHours,
      startHours: best.start, endHours: best.finish,
      phases: {
        load: { startHours: best.start, endHours: departs }, outbound: { startHours: departs, endHours: arrives },
        unload: { startHours: arrives, endHours: unloaded }, return: { startHours: unloaded, endHours: best.finish },
      },
      capacityUsed: best.load.use, capacityLimit: limitOf(best.type),
      speedKmh: best.hours > 0 ? (out.distanceKm + back.distanceKm) / best.hours : best.type.averageSpeedKmh,
    });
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
    let clock = t.startHours;
    for (const kind of PHASE_KINDS) { // phases are contiguous and ordered within the trip
      const phase = t.phases[kind];
      if (phase.startHours !== clock || !(phase.endHours >= clock)) throw new PlanningError('Invariant violated: trip phases');
      clock = phase.endHours;
    }
    if (clock !== t.endHours) throw new PlanningError('Invariant violated: trip phases');
    if (!Number.isFinite(t.endHours) || t.endHours < t.startHours) throw new PlanningError('Invariant violated: schedule');
  }
}
