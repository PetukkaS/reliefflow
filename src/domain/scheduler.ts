import { buildCandidateLoad, limitOf, unitMisfit, type CandidateLoad } from './load-planner';
import { bestInsertion, improveRoutes, savingsRoutes, type ImproveStats, type Route } from './vrp';
import { computeMetrics } from './metrics';
import {
  DEFAULT_ALLOCATION_POLICY, DEFAULT_PRIORITY, DEFAULT_ROUTING, isTransfer, LIMITS, legHours, legKey, PHASE_KINDS, PlanningError,
  type AllocationPolicy, type Allocation, type CapacityUse, type CatalogueItem, type LegMap, type LoadLine, type Plan, type Scenario, type Site, type Trip, type Unallocated, type VehicleInstance, type VehicleType,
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
  // finite central stock (SPEC 5.15): the depot then behaves like a hub that nothing replenishes; absent = unlimited
  const finiteDepot = scenario.depotStock !== undefined;
  for (const line of scenario.depotStock ?? []) ledgers.set(`${depotOf.id}|${line.itemId}`, { initial: line.quantity, events: [] });
  const stocked = (source: string): boolean => source !== depotOf.id || finiteDepot;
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
    if (stocked(source)) {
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

  /** One round: a vehicle loads once at the source, serves the stops in order and returns. A single stop is the v0.6 trip. */
  interface RoundSpec {
    instanceId: string; type: VehicleType; source: string; kind: 'delivery' | 'transfer';
    stops: { siteId: string; load: LoadLine[] }[]; allocation?: Allocation;
  }
  const rounds: RoundSpec[] = [];
  const routing = scenario.settings.routing ?? DEFAULT_ROUTING;
  const multiStop = routing.strategy !== 'single' && routing.maxStops > 1;
  const ZERO_LEG: Trip['returnLeg'] = { status: 'road', geometry: [], distanceKm: 0, source: 'graph', hours: 0 };
  const useOf = (lines: readonly LoadLine[]): CapacityUse => {
    const u = { massKg: 0, volumeM3: 0, slots: 0 };
    for (const l of lines) { const it = catalogue.get(l.itemId) as CatalogueItem; u.massKg += l.quantity * it.massKg; u.volumeM3 += l.quantity * it.volumeM3; u.slots += l.quantity * it.palletSlots; }
    return u;
  };
  const merge = (lists: readonly (readonly LoadLine[])[]): LoadLine[] => {
    const m = new Map<string, number>();
    for (const list of lists) for (const l of list) m.set(l.itemId, (m.get(l.itemId) ?? 0) + l.quantity);
    return [...m].map(([itemId, quantity]) => ({ itemId, quantity }));
  };
  /** Directed leg between two places of one round (source or sites), for the vehicle's speed; null when no road route exists. */
  const legBetween = (a: string, b: string, type: VehicleType): Trip['outboundLeg'] | null => {
    const direct = legs.get(legKey(a, b, type.maxSpeedKmh));
    const reverse = legs.get(legKey(b, a, type.maxSpeedKmh));
    const leg = direct ? direct.outbound : reverse ? reverse.inbound : undefined;
    if (!leg) throw new PlanningError(`No route data between ${a} and ${b} (vehicle type ${type.name}); rounds need legs between sites.`);
    return leg.status === 'unavailable' ? null : (leg as Trip['outboundLeg']);
  };
  const costOf = (type: VehicleType) => (a: string, b: string): number => {
    if (a === b) return 0; // candidate moves may put one site twice in a route; `canHold` refuses those
    const leg = legBetween(a, b, type);
    return leg ? legHours(leg, type.averageSpeedKmh) : Infinity;
  };

  /** Writes the round's trips, one per stop, and its stock movements; starts when the vehicle and the stock allow. */
  const commitRound = (spec: RoundSpec): void => {
    const { type, source } = spec;
    const total = merge(spec.stops.map((x) => x.load));
    let start = availability.get(spec.instanceId) ?? 0;
    if (stocked(source)) {
      for (const line of total) {
        const t = earliestWithdrawal(ledger(source, line.itemId), line.quantity, start);
        if (t === null) throw new PlanningError(`Hub ${source} never holds ${line.quantity} of ${line.itemId}`);
        start = Math.max(start, t);
      }
    }
    const outs = spec.stops.map((x, i) => legBetween(i === 0 ? source : (spec.stops[i - 1] as { siteId: string }).siteId, x.siteId, type) as Trip['outboundLeg']);
    const back = legBetween((spec.stops[spec.stops.length - 1] as { siteId: string }).siteId, source, type) as Trip['returnLeg'];
    const n = spec.stops.length;
    let driveTotal = 0;
    for (const o of outs) driveTotal += legHours(o, type.averageSpeedKmh);
    driveTotal += legHours(back, type.averageSpeedKmh);
    if (n === 1) driveTotal = legHours(outs[0] as Trip['outboundLeg'], type.averageSpeedKmh) + legHours(back, type.averageSpeedKmh); // same sum as v0.6
    const finish = start + (loadHours + driveTotal + n * unloadHours);
    if (!Number.isFinite(finish * 3600)) throw new PlanningError(`The driving time for vehicle type ${type.name} is too large to schedule; check its speeds.`);
    availability.set(spec.instanceId, finish);
    if (stocked(source)) for (const line of total) ledger(source, line.itemId).events.push({ t: start, q: -line.quantity });
    const roundId = `round-${rounds.indexOf(spec) + 1}`;
    let clock = start;
    let remaining = total;
    for (const [i, stop] of spec.stops.entries()) {
      const out = outs[i] as Trip['outboundLeg'];
      const outHours = legHours(out, type.averageSpeedKmh);
      const last = i === n - 1;
      const departs = clock + (i === 0 ? loadHours : 0);
      const arrives = Math.min(finish, departs + outHours);
      const unloaded = Math.min(finish, arrives + unloadHours);
      const legBack = last ? back : ZERO_LEG;
      const backHours = last ? legHours(back, type.averageSpeedKmh) : 0;
      const end = last ? finish : unloaded;
      if (spec.kind === 'transfer') for (const line of stop.load) ledger(stop.siteId, line.itemId).events.push({ t: unloaded, q: line.quantity });
      const drive = n === 1 ? driveTotal : outHours + backHours;
      const onboard = remaining;
      trips.push({
        id: `trip-${trips.length + 1}`, vehicleInstanceId: spec.instanceId, siteId: stop.siteId, load: stop.load,
        ...(source === depotOf.id ? {} : { originId: source }), ...(spec.kind === 'transfer' ? { kind: 'transfer' as const } : {}), ...(spec.allocation && i === 0 ? { allocation: spec.allocation } : {}),
        ...(n > 1 ? { round: { id: roundId, index: i, count: n, fromId: i === 0 ? source : (spec.stops[i - 1] as { siteId: string }).siteId, onboard } } : {}),
        outboundLeg: out, returnLeg: legBack, distanceKm: out.distanceKm + legBack.distanceKm, driveHours: drive, handlingHours: (i === 0 ? loadHours : 0) + unloadHours,
        startHours: clock, endHours: end,
        phases: {
          load: { startHours: clock, endHours: departs }, outbound: { startHours: departs, endHours: arrives },
          unload: { startHours: arrives, endHours: unloaded }, return: { startHours: unloaded, endHours: end },
        },
        capacityUsed: n === 1 ? useOf(stop.load) : useOf(onboard), capacityLimit: limitOf(type),
        speedKmh: drive > 0 ? (out.distanceKm + legBack.distanceKm) / drive : type.averageSpeedKmh,
      });
      remaining = merge([remaining.map((l) => ({ itemId: l.itemId, quantity: l.quantity - (stop.load.find((x) => x.itemId === l.itemId)?.quantity ?? 0) })).filter((l) => l.quantity > 0)]);
      clock = unloaded;
    }
  };
  /** v0.6 trip writer: the best candidate as a round of one stop. */
  const commit = (best: Choice, siteId: string, kind: 'delivery' | 'transfer', allocation?: Allocation): void => {
    const spec: RoundSpec = { instanceId: best.instance.id, type: best.type, source: best.source, kind, stops: [{ siteId, load: best.load.lines }], ...(allocation ? { allocation } : {}) };
    rounds.push(spec);
    commitRound(spec);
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
        const load = buildCandidateLoad(catalogue, new Map([[item.id, finiteDepot ? Math.min(left, eventualStock(ledger(depotOf.id, item.id))) : left]]), u.type);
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
  /** Round time (hours, loading once, driving and unloading at every stop) and driving distance of a stop sequence; null if a leg has no route. */
  const roundStats = (type: VehicleType, source: string, ids: readonly string[]): { hours: number; km: number } | null => {
    let at = source;
    let hours = loadHours + ids.length * unloadHours;
    let km = 0;
    for (const id of [...ids, source]) {
      const leg = legBetween(at, id, type);
      if (!leg) return null;
      hours += legHours(leg, type.averageSpeedKmh);
      km += leg.distanceKm;
      at = id;
    }
    return { hours, km };
  };
  const roundOk = (type: VehicleType, source: string, ids: readonly string[]): boolean => {
    if (ids.length > routing.maxStops) return false;
    const st = roundStats(type, source, ids);
    if (!st) return false;
    if (routing.maxRoundHours !== undefined && st.hours > routing.maxRoundHours * (1 + 1e-9)) return false;
    if (routing.maxRoundKm !== undefined && st.km > routing.maxRoundKm * (1 + 1e-9)) return false;
    return true;
  };
  const fitsVehicle = (type: VehicleType, use: CapacityUse): boolean => {
    const l = limitOf(type);
    return use.massKg <= l.massKg * (1 + 1e-9) && (l.volumeM3 === null || use.volumeM3 <= l.volumeM3 * (1 + 1e-9)) && (l.slots === null || use.slots <= l.slots);
  };
  const WEIGHT: Record<number, number> = { 1: 0.5, 2: 1, 3: 2 };

  /**
   * Adds stops to the round that starts with the seed stop (SPEC 5.13): other waiting sites that the same vehicle can
   * reach from the same source, with the stock still unreserved at a hub and the capacity still unused. The last stop may
   * receive a partial delivery (split delivery). Mutates `spec` and the waiting demand.
   */
  const extendRound = (spec: RoundSpec, seed: Pending): void => {
    const { type, source } = spec;
    const stockLeft = (itemId: string, taken: ReadonlyMap<string, number>): number => (!stocked(source) ? Infinity : eventualStock(ledger(source, itemId)) - (taken.get(itemId) ?? 0));
    const takenOf = (): Map<string, number> => new Map(merge(spec.stops.map((x) => x.load)).map((l) => [l.itemId, l.quantity]));
    const admit = (p: Pending, base: CapacityUse, taken: ReadonlyMap<string, number>): CandidateLoad | null => {
      const wanted = new Map<string, number>();
      for (const [id, q] of p.remaining) { const have = Math.min(q, stockLeft(id, taken)); if (have > 0) wanted.set(id, have); }
      return wanted.size === 0 ? null : buildCandidateLoad(catalogue, wanted, type, base);
    };
    const eligible = (): Pending[] => queue.filter((p) => p !== seed && p.remaining.size > 0
      && reach(p.site.id).usable.some((u) => u.type.id === type.id && u.source === source)).sort((a, b) => cmp(a.site.id, b.site.id));
    const add = (p: Pending, load: CandidateLoad, pos: number): void => {
      spec.stops.splice(pos, 0, { siteId: p.site.id, load: load.lines });
      for (const line of load.lines) {
        const left = (p.remaining.get(line.itemId) ?? 0) - line.quantity;
        if (left < 0) throw new PlanningError('Invariant violated: over-allocation');
        if (left === 0) p.remaining.delete(line.itemId); else p.remaining.set(line.itemId, left);
      }
      if (p.remaining.size === 0) queue.splice(queue.indexOf(p), 1);
    };
    const ids = (): string[] => spec.stops.map((x) => x.siteId);
    const cost = costOf(type);
    const strategy = routing.strategy;

    if (strategy === 'nearest-neighbour') {
      for (;;) {
        let best: { p: Pending; load: CandidateLoad; h: number } | null = null;
        const taken = takenOf();
        const used = useOf(merge(spec.stops.map((x) => x.load)));
        for (const p of eligible()) {
          const load = admit(p, used, taken);
          if (!load || !roundOk(type, source, [...ids(), p.site.id])) continue;
          const h = cost(ids()[ids().length - 1] as string, p.site.id);
          if (best === null || h < best.h - 1e-12) best = { p, load, h };
        }
        if (!best) break;
        add(best.p, best.load, spec.stops.length);
      }
    } else if (strategy === 'cheapest-insertion' || strategy === 'priority-insertion') {
      for (;;) {
        let best: { p: Pending; load: CandidateLoad; pos: number; key: number } | null = null;
        const taken = takenOf();
        const used = useOf(merge(spec.stops.map((x) => x.load)));
        for (const p of eligible()) {
          const load = admit(p, used, taken);
          if (!load) continue;
          const ins = bestInsertion(source, ids(), p.site.id, cost, (seq) => roundOk(type, source, seq));
          if (!ins) continue;
          const key = ins.delta * (strategy === 'priority-insertion' ? (WEIGHT[p.site.priority] ?? 1) : 1);
          if (best === null || key < best.key - 1e-12) best = { p, load, pos: ins.pos, key };
        }
        if (!best) break;
        add(best.p, best.load, best.pos);
      }
    } else if (strategy === 'savings') {
      const seedLoad = merge([spec.stops[0]?.load ?? []]);
      const taken0 = takenOf();
      const loads = new Map<string, CandidateLoad>();
      const base = useOf(seedLoad);
      for (const p of eligible()) {
        const load = admit(p, { massKg: 0, volumeM3: 0, slots: 0 }, taken0);
        const full = load && [...p.remaining].every(([id, q]) => (load.lines.find((l) => l.itemId === id)?.quantity ?? 0) === q); // whole-site deliveries only
        if (load && full && fitsVehicle(type, { massKg: base.massKg + load.use.massKg, volumeM3: base.volumeM3 + load.use.volumeM3, slots: base.slots + load.use.slots })) loads.set(p.site.id, load);
      }
      const fits = (stopIds: readonly string[]): boolean => {
        const parts = stopIds.map((id) => (id === seed.site.id ? seedLoad : (loads.get(id) as CandidateLoad).lines));
        const total = merge(parts);
        return fitsVehicle(type, useOf(total)) && total.every((l) => l.quantity <= stockLeft(l.itemId, new Map())) && roundOk(type, source, stopIds);
      };
      const routes = savingsRoutes(source, [seed.site.id, ...loads.keys()], cost, fits);
      const mine = routes.find((r) => r.includes(seed.site.id)) ?? [seed.site.id];
      const sequence = mine.map((id) => ({ siteId: id, load: id === seed.site.id ? (spec.stops[0] as { load: LoadLine[] }).load : (loads.get(id) as CandidateLoad).lines }));
      for (const x of mine) if (x !== seed.site.id) add(queue.find((p) => p.site.id === x) as Pending, loads.get(x) as CandidateLoad, spec.stops.length);
      spec.stops = sequence; // the savings order, with the same loads
    }
  };

  /** Reorders and exchanges stops after construction, then replays the schedule; kept only if it is no worse. */
  let improvement: ImproveStats | null = null;
  const improve = (): void => {
    const deliveries = rounds.filter((r) => r.kind === 'delivery');
    if (deliveries.length === 0) return;
    const before = computeMetrics(scenario, instances, trips, unallocated);
    const savedTrips = trips.slice();
    const savedAvail = new Map(availability);
    const savedEvents = new Map([...ledgers].map(([k, l]) => [k, l.events.slice()]));
    const savedRounds = rounds.slice(); // specs are never mutated after commit; rebuilt ones are new objects
    const routes: Route<{ id: string; load: LoadLine[] }>[] = deliveries.map((r) => ({ depot: r.source, stops: r.stops.map((x) => ({ id: x.siteId, load: x.load })) }));
    const holds = (ri: number, stops: readonly { id: string; load: LoadLine[] }[]): boolean => {
      const r = deliveries[ri] as RoundSpec;
      if (stops.length === 0) return true;
      const total = merge(stops.map((x) => x.load));
      if (!fitsVehicle(r.type, useOf(total))) return false;
      const ids = stops.map((x) => x.id);
      if (new Set(ids).size !== ids.length) return false; // one stop per site in a round
      try { return roundOk(r.type, r.source, ids); } catch { return false; }
    };
    const result = improveRoutes(routes, (ri) => costOf((deliveries[ri] as RoundSpec).type), holds, 50);
    improvement = result.stats;
    const moves = result.stats.twoOpt + result.stats.relocate + result.stats.exchange + result.stats.interRelocate + result.stats.interExchange;
    if (moves === 0) return;
    const rebuilt = rebuild(deliveries, result.routes);
    const restore = (): void => {
      trips.length = 0; trips.push(...savedTrips);
      for (const [k, v] of savedAvail) availability.set(k, v);
      for (const [k, l] of ledgers) l.events = savedEvents.get(k) ?? [];
      rounds.length = 0; rounds.push(...savedRounds);
    };
    try {
      trips.length = 0;
      for (const k of availability.keys()) availability.set(k, 0);
      for (const l of ledgers.values()) l.events = [];
      const order: RoundSpec[] = [];
      for (const r of savedRounds) { const used = r.kind === 'transfer' ? r : rebuilt.get(r); if (used) order.push(used); }
      rounds.length = 0; rounds.push(...order);
      for (const r of order) commitRound(r);
      const after = computeMetrics(scenario, instances, trips, unallocated);
      const better = after.makespanHours < before.makespanHours - 1e-9 || (after.makespanHours <= before.makespanHours + 1e-9 && after.totalDriveHours < before.totalDriveHours - 1e-9);
      if (!better) { restore(); improvement = { ...result.stats, passes: -result.stats.passes }; }
    } catch (e) {
      restore();
      if (!(e instanceof PlanningError)) throw e;
    }
  };
  /** Maps the improved routes back to round specs (same vehicle, source and allocation; stops replaced); emptied rounds are dropped. */
  const rebuild = (deliveries: readonly RoundSpec[], routes: readonly Route<{ id: string; load: LoadLine[] }>[]): Map<RoundSpec, RoundSpec> => {
    const out = new Map<RoundSpec, RoundSpec>();
    for (const [i, r] of deliveries.entries()) {
      const route = routes[i];
      if (route && route.stops.length > 0) out.set(r, { ...r, stops: route.stops.map((x) => ({ siteId: x.id, load: x.load })) });
    }
    return out;
  };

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
      if (stocked(u.source)) {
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
    const spec: RoundSpec = { instanceId: best.instance.id, type: best.type, source: best.source, kind: 'delivery', stops: [{ siteId: site.id, load: best.load.lines }], allocation: picked.allocation };
    rounds.push(spec);
    if (multiStop) extendRound(spec, next);
    commitRound(spec);
  }
  if (multiStop && routing.improve) improve();

  const metrics = computeMetrics(scenario, instances, trips, unallocated);
  if (metrics.estimatedTrips > 0) warnings.push(`${metrics.estimatedTrips} of ${trips.length} trips use straight-line estimates, not driving routes.`);
  if (unallocated.length > 0) warnings.push('Some demand is unallocated; the makespan covers assigned trips only.');
  const plan: Plan = { trips, unallocated, warnings, scenarioRevision: revision, metrics, ...(improvement ? { improvement } : {}) };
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
  checkRounds(plan);
  const ids = new Set<string>();
  const lastEnd = new Map<string, number>();
  for (const t of plan.trips) {
    if (ids.has(t.id)) throw new PlanningError('Invariant violated: duplicate trip id');
    ids.add(t.id);
    const items = new Map(scenario.catalogue.map((i) => [i.id, i]));
    const c = { massKg: 0, volumeM3: 0, slots: 0 };
    // a round loads once: the vehicle carries everything not yet delivered when it leaves for this stop
    for (const line of t.round?.onboard ?? t.load) { // recompute from the load lines, independent of the planner's own accounting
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

/** Round structure: chained trips of one vehicle and source, and the load state at every stop (SPEC 5.13). */
function checkRounds(plan: Plan): void {
  const groups = new Map<string, Trip[]>();
  for (const t of plan.trips) if (t.round) groups.set(t.round.id, [...(groups.get(t.round.id) ?? []), t]);
  for (const [id, list] of groups) {
    list.sort((a, b) => (a.round?.index ?? 0) - (b.round?.index ?? 0));
    const first = list[0] as Trip;
    if (list.length !== first.round?.count || list.some((t, i) => t.round?.index !== i || t.round?.count !== list.length)) throw new PlanningError(`Invariant violated: round ${id} is incomplete`);
    const carried = new Map<string, number>(first.round?.onboard.map((l) => [l.itemId, l.quantity]));
    for (const [i, t] of list.entries()) {
      if (t.vehicleInstanceId !== first.vehicleInstanceId || t.originId !== first.originId) throw new PlanningError(`Invariant violated: round ${id} changes vehicle or source`);
      if (i > 0 && (t.startHours !== (list[i - 1] as Trip).endHours || t.round?.fromId !== (list[i - 1] as Trip).siteId)) throw new PlanningError(`Invariant violated: round ${id} is not chained`);
      const onboard = new Map(t.round?.onboard.map((l) => [l.itemId, l.quantity]));
      for (const [item, q] of carried) if ((onboard.get(item) ?? 0) !== q) throw new PlanningError(`Invariant violated: load state of round ${id} at stop ${i + 1}`);
      if (onboard.size !== carried.size) throw new PlanningError(`Invariant violated: load state of round ${id} at stop ${i + 1}`);
      for (const l of t.load) {
        const left = (carried.get(l.itemId) ?? 0) - l.quantity;
        if (left < 0) throw new PlanningError(`Invariant violated: round ${id} delivers more ${l.itemId} than it carries`);
        if (left === 0) carried.delete(l.itemId); else carried.set(l.itemId, left);
      }
    }
    if (carried.size > 0) throw new PlanningError(`Invariant violated: round ${id} returns with cargo`);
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
  const central = scenario.depotStock !== undefined ? scenario.depot?.id : undefined;
  for (const l of scenario.depotStock ?? []) if (central !== undefined) row(central, l.itemId).initial += l.quantity;
  for (const t of plan.trips) {
    for (const l of t.load) {
      const from = t.originId ?? central;
      if (isTransfer(t)) { row(t.siteId, l.itemId).received += l.quantity; if (central !== undefined) row(from ?? central, l.itemId).dispatched += l.quantity; }
      else if (from !== undefined) row(from, l.itemId).dispatched += l.quantity;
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
  const central = scenario.depotStock !== undefined ? scenario.depot?.id : undefined;
  const events = new Map<string, { t: number; q: number }[]>();
  const push = (hubId: string, itemId: string, t: number, q: number): void => {
    const k = `${hubId}|${itemId}`;
    const list = events.get(k) ?? [];
    list.push({ t, q });
    events.set(k, list);
  };
  for (const t of plan.trips) {
    for (const l of t.load) if (isTransfer(t)) push(t.siteId, l.itemId, t.phases.unload.endHours, l.quantity);
    // the whole round load leaves the source when the round starts (its first stop)
    const from = t.originId ?? central;
    if (from !== undefined && (t.round === undefined || t.round.index === 0)) for (const l of t.round?.onboard ?? t.load) push(from, l.itemId, t.startHours, -l.quantity);
  }
  const initial = new Map<string, number>();
  for (const hub of scenario.hubs ?? []) for (const l of hub.stock) initial.set(`${hub.id}|${l.itemId}`, l.quantity);
  for (const l of scenario.depotStock ?? []) if (central !== undefined) initial.set(`${central}|${l.itemId}`, l.quantity);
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
