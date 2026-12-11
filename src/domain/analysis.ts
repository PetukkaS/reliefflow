import { isTransfer, type CapacityUse, type CatalogueItem, type LoadLine, type Plan, type Scenario, type Site, type Trip, type UtilisationMetric } from './model';

/** Pure analysis of a plan's scheduled events (SPEC 5.5). Nothing here interpolates deliveries. */

export interface DeliveryRecord { hours: number; tripId: string; vehicleId: string; siteId: string; itemId: string; quantity: number }
export interface Filter { vehicleId?: string; siteId?: string; itemId?: string }
/** Units are only meaningful for one item; the other measures are physical totals. */
export type Measure = 'massKg' | 'volumeM3' | 'slots' | 'units';

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const catalogueMap = (s: Scenario): Map<string, CatalogueItem> => new Map(s.catalogue.map((i) => [i.id, i]));

/** One record per (trip, item), at the trip's unload completion; sorted by time, then trip id. */
export function deliveryRecords(plan: Plan): DeliveryRecord[] {
  const out: DeliveryRecord[] = [];
  for (const t of plan.trips) {
    if (isTransfer(t)) continue; // cargo unloaded at a hub is not delivered
    for (const l of t.load) out.push({ hours: t.phases.unload.endHours, tripId: t.id, vehicleId: t.vehicleInstanceId, siteId: t.siteId, itemId: l.itemId, quantity: l.quantity });
  }
  return out.sort((a, b) => a.hours - b.hours || cmp(a.tripId, b.tripId));
}

export function filterTrips(plan: Plan, f: Filter): Trip[] {
  return plan.trips.filter((t) => (!f.vehicleId || t.vehicleInstanceId === f.vehicleId) && (!f.siteId || t.siteId === f.siteId)
    && (!f.itemId || t.load.some((l) => l.itemId === f.itemId)));
}

export function amounts(scenario: Scenario, lines: readonly LoadLine[]): CapacityUse {
  const items = catalogueMap(scenario);
  const out = { massKg: 0, volumeM3: 0, slots: 0 };
  for (const l of lines) {
    const i = items.get(l.itemId);
    if (!i) continue;
    out.massKg += l.quantity * i.massKg;
    out.volumeM3 += l.quantity * i.volumeM3;
    out.slots += l.quantity * i.palletSlots;
  }
  return out;
}

const measureOf = (items: ReadonlyMap<string, CatalogueItem>, itemId: string, quantity: number, m: Measure): number => {
  if (m === 'units') return quantity;
  const i = items.get(itemId);
  if (!i) return 0;
  return quantity * (m === 'slots' ? i.palletSlots : i[m]);
};

export interface Series {
  /** Requested amount for the site/item filter; null when filtering by vehicle (demand belongs to no vehicle). */
  requested: number | null;
  unallocated: number | null;
  /** Cumulative delivered amount, one point per distinct delivery instant, starting at t=0. */
  points: { hours: number; delivered: number }[];
}

/** Cumulative delivered amount from recorded delivery events. `units` requires an item filter. */
export function deliverySeries(scenario: Scenario, plan: Plan, f: Filter, measure: Measure): Series {
  const items = catalogueMap(scenario);
  if (measure === 'units' && !f.itemId) throw new Error('Unit counts need a single cargo item.');
  const match = (siteId: string, itemId: string): boolean => (!f.siteId || siteId === f.siteId) && (!f.itemId || itemId === f.itemId);
  let requested = 0;
  for (const s of scenario.sites) for (const d of s.demand) if (match(s.id, d.itemId)) requested += measureOf(items, d.itemId, d.quantity, measure);
  let unallocated = 0;
  for (const u of plan.unallocated) if (match(u.siteId, u.itemId)) unallocated += measureOf(items, u.itemId, u.quantity, measure);
  const points = [{ hours: 0, delivered: 0 }];
  let total = 0;
  for (const r of deliveryRecords(plan)) {
    if (!match(r.siteId, r.itemId) || (f.vehicleId && r.vehicleId !== f.vehicleId)) continue;
    total += measureOf(items, r.itemId, r.quantity, measure);
    const last = points[points.length - 1] as { hours: number; delivered: number };
    if (last.hours === r.hours) last.delivered = total;
    else points.push({ hours: r.hours, delivered: total });
  }
  return { requested: f.vehicleId ? null : requested, unallocated: f.vehicleId ? null : unallocated, points };
}

export interface SiteService {
  siteId: string;
  /** Items with positive demand (after the item filter). */
  items: { itemId: string; requested: number; delivered: number; unallocated: number }[];
  firstDeliveryHours: number | null;
  /** Earliest time every requested item has reached the fraction of its own demand; null if never. */
  fractionHours: number | null;
  /** Time the whole requested demand is delivered; null if any of it is unallocated or nothing is requested. */
  completionHours: number | null;
}

/** Units needed to reach `fraction` of `requested` (whole units, at least one). */
export const unitsForFraction = (requested: number, fraction: number): number => Math.max(1, Math.ceil(requested * fraction - 1e-9));

export function siteService(scenario: Scenario, plan: Plan, options: { itemId?: string; fraction: number }): SiteService[] {
  const records = deliveryRecords(plan);
  const one = (site: Site): SiteService => {
    const demand = site.demand.filter((d) => d.quantity > 0 && (!options.itemId || d.itemId === options.itemId));
    const got = new Map<string, number>(demand.map((d) => [d.itemId, 0]));
    const targets = new Map(demand.map((d) => [d.itemId, unitsForFraction(d.quantity, options.fraction)]));
    let first: number | null = null;
    let atFraction: number | null = null;
    let completion: number | null = null;
    for (const r of records) {
      if (r.siteId !== site.id || !got.has(r.itemId)) continue;
      first ??= r.hours;
      got.set(r.itemId, (got.get(r.itemId) as number) + r.quantity);
      if (atFraction === null && demand.every((d) => (got.get(d.itemId) as number) >= (targets.get(d.itemId) as number))) atFraction = r.hours;
      if (completion === null && demand.every((d) => got.get(d.itemId) === d.quantity)) completion = r.hours;
    }
    return {
      siteId: site.id, firstDeliveryHours: first, fractionHours: atFraction, completionHours: completion,
      items: demand.map((d) => ({
        itemId: d.itemId, requested: d.quantity, delivered: got.get(d.itemId) as number,
        unallocated: plan.unallocated.filter((u) => u.siteId === site.id && u.itemId === d.itemId).reduce((n, u) => n + u.quantity, 0),
      })),
    };
  };
  return scenario.sites.map(one);
}

export type OverlayMode = 'first' | 'fraction' | 'complete' | 'fulfilled' | 'remaining' | 'item';
export type ServiceState = 'complete' | 'partial' | 'waiting' | 'never' | 'no-demand';
export interface OverlayEntry {
  siteId: string;
  /** State of the selected demand at the playback time ('never' = the plan delivers none of it). */
  state: ServiceState;
  /** Part of the selected demand is unallocated: this site can never be complete. */
  incomplete: boolean;
  /** Short marker label. */
  value: string;
  detail: string;
  /** 0..4, higher = worse; null when there is nothing to grade. */
  bin: number | null;
}

/** Fixed absolute thresholds so legends stay comparable between plans. */
export const TIME_BIN_HOURS = [1, 2, 4, 8] as const;
const timeBin = (hours: number): number => {
  const i = TIME_BIN_HOURS.findIndex((limit) => hours <= limit);
  return i < 0 ? TIME_BIN_HOURS.length : i;
};
const shareBin = (share: number): number => (share >= 1 ? 0 : share >= 0.75 ? 1 : share >= 0.5 ? 2 : share > 0 ? 3 : 4);

const clockLabel = (hours: number): string => {
  const min = Math.round(hours * 60);
  return `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`;
};

export interface OverlayOptions { mode: OverlayMode; timeSeconds: number; itemId?: string; fraction: number }

/**
 * Per-site values for the map. Time modes show the plan's scheduled value and whether it has been reached
 * at `timeSeconds`; amount modes show the state at `timeSeconds`. Pure function of its inputs, so seeking
 * in either direction is consistent. `item` mode requires itemId.
 */
export function overlayEntries(scenario: Scenario, plan: Plan, o: OverlayOptions): OverlayEntry[] {
  const itemId = o.itemId || undefined;
  const items = catalogueMap(scenario);
  const records = deliveryRecords(plan);
  const reached = (hours: number): boolean => hours * 3600 <= o.timeSeconds;
  // "complete" is a statement about the whole site, so it ignores the item filter
  const whole = new Map(siteService(scenario, plan, { fraction: 1 }).map((s) => [s.siteId, s]));
  return siteService(scenario, plan, { itemId, fraction: o.fraction }).map((s): OverlayEntry => {
    const incomplete = (whole.get(s.siteId) ?? s).items.some((i) => i.unallocated > 0);
    const base = { siteId: s.siteId, incomplete };
    if (s.items.length === 0 || (o.mode === 'item' && !itemId)) return { ...base, state: 'no-demand', value: '–', detail: 'No demand for this selection', bin: null };

    const now = new Map<string, number>();
    for (const r of records) {
      if (!reached(r.hours)) break;
      if (r.siteId === s.siteId) now.set(r.itemId, (now.get(r.itemId) ?? 0) + r.quantity);
    }
    const got = (id: string): number => now.get(id) ?? 0;
    const complete = s.items.every((i) => got(i.itemId) === i.requested);
    const any = s.items.some((i) => got(i.itemId) > 0);
    const deliversNothing = s.items.every((i) => i.delivered === 0);
    const state: ServiceState = complete ? 'complete' : any ? 'partial' : deliversNothing ? 'never' : 'waiting';
    const note = incomplete ? ' Some demand is unallocated and will not be delivered.' : '';

    if (o.mode === 'first' || o.mode === 'fraction' || o.mode === 'complete') {
      const hours = o.mode === 'first' ? s.firstDeliveryHours : o.mode === 'fraction' ? s.fractionHours : (whole.get(s.siteId) ?? s).completionHours;
      const what = o.mode === 'first' ? 'First delivery' : o.mode === 'fraction' ? `${Math.round(o.fraction * 100)} % of each item` : 'Complete';
      if (hours === null) return { ...base, state, value: 'never', detail: `${what}: not reached in this plan.${note}`, bin: TIME_BIN_HOURS.length };
      return { ...base, state, value: clockLabel(hours), detail: `${what} at ${clockLabel(hours)} (h:mm), ${reached(hours) ? 'reached' : 'not yet reached'}.${note}`, bin: timeBin(hours) };
    }
    if (o.mode === 'remaining') {
      if (itemId) {
        const i = s.items[0] as SiteService['items'][number];
        const left = i.requested - got(i.itemId);
        return { ...base, state, value: String(left), detail: `${left} ${items.get(i.itemId)?.unit ?? 'unit'}(s) still to deliver.${note}`, bin: shareBin(1 - left / i.requested) };
      }
      const left = amounts(scenario, s.items.map((i) => ({ itemId: i.itemId, quantity: i.requested - got(i.itemId) }))).massKg;
      const all = amounts(scenario, s.items.map((i) => ({ itemId: i.itemId, quantity: i.requested }))).massKg;
      return { ...base, state, value: `${(left / 1000).toFixed(1)} t`, detail: `${(left / 1000).toFixed(2)} tonnes (mass) still to deliver.${note}`, bin: shareBin(1 - left / all) };
    }
    // fulfilled / item: never combine unlike units, so the least-served item decides
    const share = Math.min(...s.items.map((i) => got(i.itemId) / i.requested));
    const first = s.items[0] as SiteService['items'][number];
    const value = o.mode === 'item' ? `${got(first.itemId)}/${first.requested}` : `${Math.floor(share * 100)}%`;
    const detail = o.mode === 'item'
      ? `${got(first.itemId)} of ${first.requested} ${items.get(first.itemId)?.unit ?? 'unit'}(s) available.${note}`
      : `Least-served item is ${Math.floor(share * 100)} % delivered.${note}`;
    return { ...base, state, value, detail, bin: shareBin(share) };
  });
}

/** Capacity utilisation of the selected trips (whole trip loads): sum used / sum known capacity. */
export function utilisationOf(trips: readonly Trip[]): { mass: UtilisationMetric; volume: UtilisationMetric; slots: UtilisationMetric } {
  const sum = (used: (t: Trip) => number, cap: (t: Trip) => number | null): UtilisationMetric => {
    let u = 0;
    let c = 0;
    for (const t of trips) {
      const limit = cap(t);
      if (limit === null) continue;
      u += used(t);
      c += limit;
    }
    return { used: u, capacity: c, ratio: c > 0 ? u / c : null };
  };
  return {
    mass: sum((t) => t.capacityUsed.massKg, (t) => t.capacityLimit.massKg),
    volume: sum((t) => t.capacityUsed.volumeM3, (t) => t.capacityLimit.volumeM3),
    slots: sum((t) => t.capacityUsed.slots, (t) => t.capacityLimit.slots),
  };
}
