import { buildCandidateLoad, limitOf, unitMisfit, type CandidateLoad } from './load-planner';
import { computeMetrics } from './metrics';
import {
  DEFAULT_ALLOCATION_POLICY, DEFAULT_PRIORITY, isTransfer, LIMITS, legHours, legKey, PHASE_KINDS, PlanningError,
  type AllocationPolicy, type Allocation, type CatalogueItem, type LegMap, type Plan, type Scenario, type Site, type Trip, type Unallocated, type VehicleInstance, type VehicleType,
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
  out: Trip['outboundLeg']; back: Trip['returnLeg']; source: string;
  /** The source holds (or will hold) enough of every item the site still needs; always true for the depot. */
  covers: boolean;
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
 * Stock of one hub and item over time (SPEC 5.11): the initial stock plus transfer arrivals (+) and load withdrawals (-),
 * each at the time it happens. A withdrawal is allowed only if the balance stays non-negative from then on.
 */
interface Ledger { initial: number; events: { t: number; q: number }[] }
/** Largest amount that can still be taken out at some time: the balance after every planned event. */
const eventualStock = (l: Ledger): number => l.events.reduce((n, e) => n + e.q, l.initial);
/** Earliest time >= t0 at which `q` units can be withdrawn and stay available; null when the hub never holds that much. O(E log E): sorted events, prefix balances, suffix minima. */
function earliestWithdrawal(l: Ledger, q: number, t0: number): number | null {
  const ev = [...l.events].sort((a, b) => a.t - b.t || b.q - a.q); // arrivals before withdrawals at equal times
  const bal: number[] = [];
  let run = l.initial;
  for (const e of ev) { run += e.q; bal.push(run); }
  const suffixMin: number[] = new Array<number>(ev.length + 1).fill(Infinity);
  for (let i = ev.length - 1; i >= 0; i--) suffixMin[i] = Math.min(bal[i] ?? Infinity, suffixMin[i + 1] ?? Infinity);
  const times = [t0, ...ev.filter((e) => e.q > 0 && e.t > t0).map((e) => e.t)];
  let i = 0; // index of the first event after the candidate time (times ascend)
  for (const t of times) {
    while (i < ev.length && (ev[i]?.t ?? Infinity) <= t) i++;
    const at = i === 0 ? l.initial : (bal[i - 1] ?? l.initial);
    if (Math.min(at, suffixMin[i] ?? Infinity) >= q) return t;
  }
  return null;
}

/**
 * Deterministic priority-aware greedy heuristic (SPEC 5.1, 5.4 and 5.11): manual transfers to hubs are scheduled first,
 * then repeatedly the most urgent site is taken and one candidate load per vehicle type is built. The source is the
 * one with the shortest one-way drive among those that can serve the site now (vehicles based at the depot, or at a hub with
 * stock); within it the load that carries the site's most urgent item level and whose vehicle returns earliest wins.
 * A hub load starts only after the stock is there. With equal priorities and no hubs sites are served in id order.
 * Pure: the scenario is not mutated; routing data is supplied via `legs`.
 */
export function planScenario(scenario: Scenario, legs: LegMap, revision: number): Plan {
  const problems = [...planningReadiness(scenario), ...semanticErrors(scenario)];
  if (problems.length > 0) throw new PlanningError(problems.join(' '));

  const depotOf = scenario.depot as NonNullable<Scenario['depot']>;
  const catalogue = new Map<string, CatalogueItem>(scenario.catalogue.map((i) => [i.id, i]));
  const hubs = new Map((scenario.hubs ?? []).map((x) => [x.id, x]));
  const active = scenario.fleet.filter((v) => v.count > 0).sort((a, b) => cmp(a.id, b.id));
  const instances = expandVehicles(scenario.fleet);
  const availability = new Map<string, number>(instances.map((i) => [i.id, 0]));
  const warnings: string[] = [];
  const unallocated: Unallocated[] = [];
  const trips: Trip[] = [];
  const homeOf = (type: VehicleType): string => type.home ?? depotOf.id;
  const nameOfSource = (id: string): string => (id === depotOf.id ? depotOf.name : hubs.get(id)?.name ?? id);

  const ledgers = new Map<string, Ledger>();
  for (const hub of hubs.values()) for (const line of hub.stock) ledgers.set(`${hub.id}|${line.itemId}`, { initial: line.quantity, events: [] });
  const ledger = (hubId: string, itemId: string): Ledger => {
    const k = `${hubId}|${itemId}`;
    let l = ledgers.get(k);
    if (!l) { l = { initial: 0, events: [] }; ledgers.set(k, l); }
    return l;
  };

  if (active.some((v) => v.cargoVolumeM3 === null)) warnings.push('Cargo volume is not modelled for some vehicle types; volume was not checked for them.');
  if (active.some((v) => v.palletSlots === null)) warnings.push('Pallet slots are not modelled for some vehicle types; slots were not checked for them.');

  /** Vehicle types that can drive from their home to `destId` within their drive-time limit, with the legs they would use. */
  const reach = (destId: string, depotOnly = false): { usable: { type: VehicleType; source: string; out: Trip['outboundLeg']; back: Trip['returnLeg'] }[]; blocked: string | null; tooFar: string[] } => {
    const usable: { type: VehicleType; source: string; out: Trip['outboundLeg']; back: Trip['returnLeg'] }[] = [];
    const tooFar: string[] = [];
    let blocked: string | null = null;
    for (const type of active) {
      if (depotOnly && type.home !== undefined) continue;
      const source = homeOf(type);
      const found = legs.get(legKey(source, destId, type.maxSpeedKmh));
      if (!found) throw new PlanningError(`No route data for ${hubs.has(destId) ? 'hub' : 'site'} ${destId} (from ${source} at ${type.maxSpeedKmh} km/h, vehicle type ${type.name})`);
      const unavailable = [found.outbound, found.inbound].find((l) => l.status === 'unavailable');
      if (unavailable) { blocked ??= unavailable.status === 'unavailable' ? unavailable.reason : 'unavailable'; continue; }
      const out = found.outbound as Trip['outboundLeg'];
      if (type.maxDriveHours !== undefined && legHours(out, type.averageSpeedKmh) > type.maxDriveHours * (1 + 1e-9)) { tooFar.push(type.name); continue; }
      usable.push({ type, source, out, back: found.inbound as Trip['returnLeg'] });
    }
    return { usable, blocked, tooFar };
  };

  const policy: AllocationPolicy = scenario.settings.allocationPolicy ?? DEFAULT_ALLOCATION_POLICY;
  const loadHours = scenario.settings.loadMinutes / 60;
  const unloadHours = scenario.settings.unloadMinutes / 60;

  /** One candidate trip of `type` from `source`, loading `load` at the earliest time its stock and vehicle allow. */
  const candidate = (type: VehicleType, source: string, load: CandidateLoad, out: Trip['outboundLeg'], back: Trip['returnLeg'], carriesTop: boolean, covers = true): Choice | null => {
    // identical instances of a type: the earliest-free one (lowest index on ties) is always best
    const mine = instances.filter((i) => i.typeId === type.id);
    const instance = mine.reduce((p, c) => ((availability.get(c.id) ?? 0) < (availability.get(p.id) ?? 0) ? c : p));
    let start = availability.get(instance.id) ?? 0;
    if (source !== depotOf.id) {
      for (const line of load.lines) {
        const t = earliestWithdrawal(ledger(source, line.itemId), line.quantity, start);
        if (t === null) return null; // cannot happen: the load was capped to the eventual stock
        start = Math.max(start, t);
      }
    }
    const outHours = legHours(out, type.averageSpeedKmh);
    const hours = outHours + legHours(back, type.averageSpeedKmh);
    if (!Number.isFinite((start + loadHours + hours + unloadHours) * 3600)) {
      throw new PlanningError(`The driving time for vehicle type ${type.name} is too large to schedule; check its speeds.`);
    }
    return { type, instance, load, start, finish: start + (loadHours + hours + unloadHours), hours, outHours, carriesTop, out, back, source, covers };
  };

  /** Mean time at which the vehicles based at a source are free: how much work it has already been given. */
  const busyOf = (source: string): number => {
    const own = instances.filter((i) => homeOf(active.find((t) => t.id === i.typeId) as VehicleType) === source);
    return own.length === 0 ? 0 : own.reduce((n, i) => n + (availability.get(i.id) ?? 0), 0) / own.length;
  };
  const fmtH = (x: number): string => `${x.toFixed(2)} h`;
  /** Source-level policies pick the source first, then the usual load; the others rank every candidate. */
  const SOURCE_LEVEL: ReadonlySet<AllocationPolicy> = new Set(['shortest-time', 'shortest-feasible', 'load-balanced']);
  /** Ranking value (lower is better) and its description, per policy (SPEC 5.12). */
  const keyOf = (c: Choice, policy: AllocationPolicy, sitePriority: number, sourceNearest: number): { key: number; text: string } => {
    const staticHours = loadHours + c.outHours + unloadHours;
    const mass = Math.max(c.load.use.massKg, 1e-9);
    switch (policy) {
      case 'shortest-time': case 'shortest-feasible': return { key: sourceNearest, text: `one-way drive ${fmtH(sourceNearest)}` };
      case 'load-balanced': { const v = busyOf(c.source) + sourceNearest; return { key: v, text: `busy until ${fmtH(busyOf(c.source))} on average plus one-way drive ${fmtH(sourceNearest)}` }; }
      case 'earliest-delivery': return { key: staticHours, text: `delivery ${fmtH(staticHours)} after loading starts, ignoring queues` };
      case 'earliest-completion': return { key: c.finish, text: `vehicle back at ${fmtH(c.finish)}` };
      case 'capacity-aware': return { key: c.finish / mass, text: `${fmtH(c.finish)} for ${Math.round(c.load.use.massKg)} kg` };
      case 'priority-weighted': {
        const alpha = (Math.min(Math.max(sitePriority, 1), 3) - 1) / 2; // priority 1: pure time; 3: time per kg
        return { key: c.finish / mass ** alpha, text: `${fmtH(c.finish)} for ${Math.round(c.load.use.massKg)} kg (time weight ${(1 - alpha).toFixed(1)})` };
      }
    }
  };
  /**
   * The best candidate under the allocation policy, with the reasons. The default policy is the v0.6 rule: the source
   * with the shortest one-way drive first, then the usual preference within it. Candidates already respect stock,
   * vehicle capacity, drive-time limits and (through `start`) vehicle availability, so none reserves a resource twice.
   */
  type Rank = { choice: Choice; key: number; text: string };
  /** Source-level policies compare the key only (ties by source id, as in v0.6); the others prefer the most urgent item first. */
  const beats = (a: Rank, b: Rank, policy: AllocationPolicy): boolean => {
    if (!SOURCE_LEVEL.has(policy) && a.choice.carriesTop !== b.choice.carriesTop) return a.choice.carriesTop;
    if (Math.abs(a.key - b.key) > EPS) return a.key < b.key;
    return SOURCE_LEVEL.has(policy) ? false : isBetter(a.choice, b.choice);
  };
  const pick = (choices: readonly Choice[], policy: AllocationPolicy, sitePriority: number, skipped: readonly { source: string; reason: string }[] = []): { best: Choice; allocation: Allocation } | null => {
    let pool = choices;
    let note = '';
    const dropped: { source: string; reason: string }[] = [];
    if (policy === 'shortest-feasible') {
      const covering = choices.filter((c) => c.covers);
      if (covering.length > 0) {
        pool = covering;
        for (const c of choices) if (!c.covers && !dropped.some((x) => x.source === c.source)) dropped.push({ source: c.source, reason: 'its stock does not cover the whole remaining demand' });
      } else note = ' (no source covers the whole demand; nearest source used)';
    }
    if (pool.length === 0) return null;
    const nearest = new Map<string, number>();
    for (const c of pool) nearest.set(c.source, Math.min(nearest.get(c.source) ?? Infinity, c.outHours));
    const ranked = new Map<string, Rank>(); // best candidate per source
    if (SOURCE_LEVEL.has(policy)) {
      const sources = [...nearest.keys()].sort((x, y) => cmp(x, y));
      const keys = new Map(sources.map((x) => [x, keyOf(pool.find((c) => c.source === x) as Choice, policy, sitePriority, nearest.get(x) as number)]));
      for (const x of sources) {
        let best: Choice | null = null;
        for (const c of pool) if (c.source === x && isBetter(c, best)) best = c;
        ranked.set(x, { choice: best as Choice, ...(keys.get(x) as { key: number; text: string }) });
      }
    } else {
      for (const c of pool) {
        const k = keyOf(c, policy, sitePriority, nearest.get(c.source) as number);
        const held = ranked.get(c.source);
        if (!held || beats({ choice: c, ...k }, held, policy)) ranked.set(c.source, { choice: c, ...k });
      }
    }
    const order = [...ranked.entries()].sort(([ax, a], [bx, b]) => (beats(a, b, policy) ? -1 : beats(b, a, policy) ? 1 : cmp(ax, bx)));
    const [bestSource, bestRank] = order[0] as [string, Rank];
    const alternatives = [
      ...order.slice(1).map(([x, r]) => ({ source: nameOfSource(x), reason: r.choice.carriesTop !== bestRank.choice.carriesTop ? 'does not carry the most urgent item' : `${r.text}, against ${bestRank.text}` })),
      ...[...dropped, ...skipped].map((x) => ({ source: nameOfSource(x.source), reason: x.reason })),
    ].slice(0, 6);
    return { best: bestRank.choice, allocation: { policy, source: nameOfSource(bestSource), reason: `${bestRank.text}${note}`, alternatives } };
  };

  /** Writes the trip and its stock movements. */
  const commit = (best: Choice, siteId: string, kind: 'delivery' | 'transfer', allocation?: Allocation): void => {
    availability.set(best.instance.id, best.finish);
    const departs = best.start + loadHours;
    const { out, back } = best;
    const arrives = Math.min(best.finish, departs + best.outHours);
    const unloaded = Math.min(best.finish, arrives + unloadHours);
    if (best.source !== depotOf.id) for (const line of best.load.lines) ledger(best.source, line.itemId).events.push({ t: best.start, q: -line.quantity });
    if (kind === 'transfer') for (const line of best.load.lines) ledger(siteId, line.itemId).events.push({ t: unloaded, q: line.quantity });
    trips.push({
      id: `trip-${trips.length + 1}`, vehicleInstanceId: best.instance.id, siteId, load: best.load.lines,
      ...(best.source === depotOf.id ? {} : { originId: best.source }), ...(kind === 'transfer' ? { kind } : {}), ...(allocation ? { allocation } : {}),
      outboundLeg: out, returnLeg: back, distanceKm: out.distanceKm + back.distanceKm, driveHours: best.hours, handlingHours: loadHours + unloadHours,
      startHours: best.start, endHours: best.finish,
      phases: {
        load: { startHours: best.start, endHours: departs }, outbound: { startHours: departs, endHours: arrives },
        unload: { startHours: arrives, endHours: unloaded }, return: { startHours: unloaded, endHours: best.finish },
      },
      capacityUsed: best.load.use, capacityLimit: limitOf(best.type),
      speedKmh: best.hours > 0 ? (out.distanceKm + back.distanceKm) / best.hours : best.type.averageSpeedKmh,
    });
  };

  // manual transfers depot -> hub come first: their arrivals make the hub stock that later loads depend on
  for (const transfer of [...(scenario.transfers ?? [])].sort((a, b) => cmp(a.id, b.id))) {
    const item = catalogue.get(transfer.itemId) as CatalogueItem;
    const hub = hubs.get(transfer.hubId) as NonNullable<ReturnType<typeof hubs.get>>;
    const { usable, blocked, tooFar } = reach(hub.id, true);
    const carriers = usable.filter((u) => u.source === depotOf.id && unitMisfit(item, u.type) === null);
    let left = transfer.quantity;
    while (left > 0 && carriers.length > 0) {
      if (trips.length >= LIMITS.trips) throw new PlanningError('Trip limit exceeded');
      const choices: Choice[] = [];
      for (const u of carriers) {
        const load = buildCandidateLoad(catalogue, new Map([[item.id, left]]), u.type);
        const c = load ? candidate(u.type, u.source, load, u.out, u.back, true) : null;
        if (c) choices.push(c);
      }
      const picked = pick(choices, 'shortest-time', 2);
      if (!picked) break;
      commit(picked.best, hub.id, 'transfer');
      left -= picked.best.load.units;
    }
    if (left > 0) {
      const why = usable.length === 0 ? (blocked ? `no road route (${blocked})` : `beyond the drive-time limit of ${tooFar.join(', ')}`)
        : carriers.length === 0 ? 'no vehicle based at the depot can carry one unit' : 'no vehicle available';
      warnings.push(`Transfer ${transfer.id}: ${left} of ${transfer.quantity} unit(s) of ${item.name} to ${hub.name} were not carried (${why}).`);
    }
  }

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

    const closed = closedSites.has(site.id);
    // whether a place can be reached does not depend on the vehicle load, so any active type's legs tell
    const reachable = closed ? null : reach(site.id);
    if (closed || !reachable || reachable.usable.length === 0) {
      const reason = closed ? 'connection to the site is closed (manual closure)'
        : reachable?.blocked ? `no road route (${reachable.blocked})`
        : `beyond the one-way drive-time limit of every vehicle that could reach it (${reachable?.tooFar.join(', ') ?? ''})`;
      for (const [itemId, quantity] of remaining) unallocated.push({ siteId: site.id, itemId, quantity, reason });
      continue;
    }
    // items no reachable vehicle type can carry (only possible when drive-time limits or road closures exclude the larger types)
    const usableTypes = reachable.usable.map((u) => u.type);
    for (const [itemId, quantity] of [...remaining]) {
      const why = infeasibleReason(catalogue.get(itemId) as CatalogueItem, usableTypes);
      if (why) { unallocated.push({ siteId: site.id, itemId, quantity, reason: `no vehicle with capacity that can reach the site: ${why}` }); remaining.delete(itemId); }
    }
    if (remaining.size > 0) queue.push({ site, remaining });
  }

  const topPriority = (p: Pending): number => Math.min(...[...p.remaining.keys()].map((id) => catalogue.get(id)?.priority ?? DEFAULT_PRIORITY));
  // site priority, then the most urgent item still waiting there; ties keep queue order (site id)
  const urgency = (a: Pending, b: Pending): number => a.site.priority - b.site.priority || topPriority(a) - topPriority(b);

  while (queue.length > 0) {
    if (trips.length >= LIMITS.trips) throw new PlanningError('Trip limit exceeded');
    const next = queue.reduce((first, p) => (urgency(p, first) < 0 ? p : first));
    const { site, remaining } = next;
    const top = topPriority(next);
    const choices: Choice[] = [];
    const skipped: { source: string; reason: string }[] = [];
    const { usable } = reach(site.id);
    for (const u of usable) {
      // a hub can give only what it holds or will receive; the rest of the demand waits for other sources
      let wanted: ReadonlyMap<string, number> = remaining;
      let covers = true;
      if (u.source !== depotOf.id) {
        const capped = new Map<string, number>();
        for (const [id, q] of remaining) { const have = Math.min(q, eventualStock(ledger(u.source, id))); if (have > 0) capped.set(id, have); if (have < q) covers = false; }
        wanted = capped;
      }
      const load = buildCandidateLoad(catalogue, wanted, u.type);
      if (!load) { if (!skipped.some((x) => x.source === u.source)) skipped.push({ source: u.source, reason: wanted.size === 0 ? 'no stock of the requested items' : `${u.type.name} cannot carry a unit` }); continue; }
      const carriesTop = load.lines.some((line) => catalogue.get(line.itemId)?.priority === top);
      const c = candidate(u.type, u.source, load, u.out, u.back, carriesTop, covers);
      if (c) choices.push(c);
    }
    const picked = pick(choices, policy, site.priority, skipped.filter((x) => !choices.some((c) => c.source === x.source)));
    const best = picked?.best ?? null;
    if (!best || !picked) {
      // nothing can be loaded for the rest: no source has the stock
      const where = [...new Set(usable.map((u) => u.source))].map(nameOfSource).join(', ');
      for (const [itemId, quantity] of remaining) unallocated.push({ siteId: site.id, itemId, quantity, reason: `no stock at ${where}` });
      queue.splice(queue.indexOf(next), 1);
      continue;
    }
    for (const line of best.load.lines) {
      const left = (remaining.get(line.itemId) ?? 0) - line.quantity;
      if (left < 0) throw new PlanningError('Invariant violated: over-allocation');
      if (left === 0) remaining.delete(line.itemId);
      else remaining.set(line.itemId, left);
    }
    if (remaining.size === 0) queue.splice(queue.indexOf(next), 1);
    commit(best, site.id, 'delivery', picked.allocation);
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
  for (const t of plan.trips) if (!isTransfer(t)) for (const l of t.load) bal.set(`${t.siteId}|${l.itemId}`, (bal.get(`${t.siteId}|${l.itemId}`) ?? 0) - l.quantity);
  for (const u of plan.unallocated) bal.set(`${u.siteId}|${u.itemId}`, (bal.get(`${u.siteId}|${u.itemId}`) ?? 0) - u.quantity);
  for (const [k, v] of bal) if (v !== 0) throw new PlanningError(`Invariant violated: conservation ${k} off by ${v}`);
  checkStock(scenario, plan);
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

export interface StockRow { hubId: string; itemId: string; initial: number; received: number; dispatched: number; remaining: number }

/** Stock movements per hub and item: what the hub started with, received by transfer, loaded onto vehicles, and has left. */
export function stockReport(scenario: Scenario, plan: Plan): StockRow[] {
  const rows = new Map<string, StockRow>();
  const row = (hubId: string, itemId: string): StockRow => {
    const k = `${hubId}|${itemId}`;
    let r = rows.get(k);
    if (!r) { r = { hubId, itemId, initial: 0, received: 0, dispatched: 0, remaining: 0 }; rows.set(k, r); }
    return r;
  };
  for (const hub of scenario.hubs ?? []) for (const l of hub.stock) row(hub.id, l.itemId).initial += l.quantity;
  for (const t of plan.trips) {
    for (const l of t.load) {
      if (isTransfer(t)) row(t.siteId, l.itemId).received += l.quantity;
      else if (t.originId !== undefined) row(t.originId, l.itemId).dispatched += l.quantity;
    }
  }
  for (const r of rows.values()) r.remaining = r.initial + r.received - r.dispatched;
  return [...rows.values()].sort((a, b) => cmp(a.hubId, b.hubId) || cmp(a.itemId, b.itemId));
}

/**
 * Hub stock is never negative at any time (arrivals at unload end, withdrawals at load start), nothing is created or lost
 * (initial + received - dispatched = remaining), and every trip starts and ends at the home of its vehicle's type.
 */
function checkStock(scenario: Scenario, plan: Plan): void {
  const events = new Map<string, { t: number; q: number }[]>();
  const push = (hubId: string, itemId: string, t: number, q: number): void => {
    const k = `${hubId}|${itemId}`;
    const list = events.get(k) ?? [];
    list.push({ t, q });
    events.set(k, list);
  };
  for (const t of plan.trips) {
    for (const l of t.load) {
      if (isTransfer(t)) push(t.siteId, l.itemId, t.phases.unload.endHours, l.quantity);
      else if (t.originId !== undefined) push(t.originId, l.itemId, t.startHours, -l.quantity);
    }
  }
  const initial = new Map<string, number>();
  for (const hub of scenario.hubs ?? []) for (const l of hub.stock) initial.set(`${hub.id}|${l.itemId}`, l.quantity);
  for (const [k, list] of events) {
    // arrivals before withdrawals at the same instant: cargo unloaded at t can be loaded at t
    list.sort((a, b) => a.t - b.t || b.q - a.q);
    let balance = initial.get(k) ?? 0;
    for (const e of list) {
      balance += e.q;
      if (balance < 0) throw new PlanningError(`Invariant violated: negative stock of ${k}`);
    }
  }
  const types = new Map(expandVehicles(scenario.fleet).map((i) => [i.id, scenario.fleet.find((v) => v.id === i.typeId)]));
  for (const t of plan.trips) {
    const home = types.get(t.vehicleInstanceId)?.home ?? scenario.depot?.id;
    if ((t.originId ?? scenario.depot?.id) !== home) throw new PlanningError('Invariant violated: a trip does not start at the home of its vehicle');
  }
  for (const r of stockReport(scenario, plan)) if (r.remaining < 0) throw new PlanningError(`Invariant violated: ${r.hubId} dispatched more ${r.itemId} than it held`);
}
