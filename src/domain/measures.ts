import { deliveryRecords, type DeliveryRecord } from './analysis';
import type { Plan, Priority, Scenario } from './model';

/**
 * Service measures over a planning horizon (SPEC 5.10). All demand is known at t=0 and a unit counts as
 * delivered when its trip finishes unloading. The three measures are reported separately: no combined score,
 * no weights. The waiting proxy is a simple indicator, not a deprivation cost or a measure of harm.
 */

export const DEFAULT_HORIZON_HOURS = 24;
export const HORIZON_RANGE = { min: 1, max: 720 } as const;
/** Share of requested units that counts as "mostly served". */
export const SERVED_SHARE = 0.9;
export const PRIORITIES: readonly Priority[] = [1, 2, 3];

export type DeliveryEvent = Pick<DeliveryRecord, 'hours' | 'siteId' | 'itemId' | 'quantity'>;

export interface WaitingProxy {
  /** Requested units of this priority (every unit counts, delivered or not). */
  requested: number;
  /** Requested units of this priority delivered within the horizon. */
  delivered: number;
  /** Sum over requested units of min(delivery time, horizon); an undelivered unit counts the horizon. Unit-hours. */
  unitHours: number;
}
export interface TimeToShare {
  requested: number;
  /** Earliest time within the horizon at which SERVED_SHARE of the requested units had been delivered; null = not reached. */
  hours: number | null;
}
export interface WorstSite {
  siteId: string;
  requested: number;
  /** Units delivered within the horizon. */
  delivered: number;
  share: number;
  /** Time of the site's last delivery within the horizon; null when nothing arrived. */
  lastDeliveryHours: number | null;
}
export interface Measures {
  horizonHours: number;
  requestedUnits: number;
  deliveredUnits: number;
  proxy: { total: WaitingProxy; byPriority: Record<Priority, WaitingProxy> };
  time90: { all: TimeToShare; priority1: TimeToShare };
  /** null when nothing is requested. */
  worstSite: WorstSite | null;
}

export function validHorizon(hours: number): boolean {
  return Number.isFinite(hours) && hours >= HORIZON_RANGE.min && hours <= HORIZON_RANGE.max;
}

const unitPriority = (site: Priority, item: Priority): Priority => Math.min(site, item) as Priority;
const emptyProxy = (): WaitingProxy => ({ requested: 0, delivered: 0, unitHours: 0 });

/** Time at which `share` of `total` units had arrived, given arrivals sorted by time; null if never. */
function timeToShare(arrivals: readonly { hours: number; quantity: number }[], total: number, horizon: number): TimeToShare {
  if (total <= 0) return { requested: 0, hours: null };
  let got = 0;
  for (const a of arrivals) {
    if (a.hours > horizon) break;
    got += a.quantity;
    // integer comparison: 0.9 is not exact in binary
    if (got * 10 >= total * 9) return { requested: total, hours: a.hours };
  }
  return { requested: total, hours: null };
}

export function computeMeasures(scenario: Scenario, deliveries: readonly DeliveryEvent[], horizonHours: number): Measures {
  if (!validHorizon(horizonHours)) throw new RangeError(`The horizon must be ${HORIZON_RANGE.min} to ${HORIZON_RANGE.max} hours.`);
  const items = new Map(scenario.catalogue.map((i) => [i.id, i]));
  const events = [...deliveries].sort((a, b) => a.hours - b.hours || (a.siteId < b.siteId ? -1 : a.siteId > b.siteId ? 1 : 0) || (a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0));
  const byPriority: Record<Priority, WaitingProxy> = { 1: emptyProxy(), 2: emptyProxy(), 3: emptyProxy() };
  const arrivalsAll: { hours: number; quantity: number }[] = [];
  const arrivalsFirst: { hours: number; quantity: number }[] = [];
  const perSite = new Map<string, { requested: number; delivered: number; last: number | null }>();
  let requestedUnits = 0, deliveredUnits = 0;

  for (const site of scenario.sites) {
    const row = { requested: 0, delivered: 0, last: null as number | null };
    perSite.set(site.id, row);
    for (const line of site.demand) {
      const item = items.get(line.itemId);
      if (!item || line.quantity <= 0) continue;
      const priority = unitPriority(site.priority, item.priority);
      const bucket = byPriority[priority];
      bucket.requested += line.quantity;
      row.requested += line.quantity;
      requestedUnits += line.quantity;
      // deliveries of this site and item, never more than requested
      let left = line.quantity;
      for (const e of events) {
        if (e.siteId !== site.id || e.itemId !== line.itemId || left <= 0) continue;
        const q = Math.min(e.quantity, left);
        left -= q;
        bucket.unitHours += q * Math.min(e.hours, horizonHours);
        if (e.hours <= horizonHours) bucket.delivered += q;
        arrivalsAll.push({ hours: e.hours, quantity: q });
        if (priority === 1) arrivalsFirst.push({ hours: e.hours, quantity: q });
        if (e.hours <= horizonHours) { row.delivered += q; deliveredUnits += q; row.last = Math.max(row.last ?? 0, e.hours); }
      }
      bucket.unitHours += left * horizonHours; // never delivered
    }
  }

  let worst: WorstSite | null = null;
  for (const site of [...scenario.sites].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const row = perSite.get(site.id);
    if (!row || row.requested <= 0) continue;
    const share = row.delivered / row.requested;
    const cand: WorstSite = { siteId: site.id, requested: row.requested, delivered: row.delivered, share, lastDeliveryHours: row.last };
    // lowest delivered share, then the latest completion; a later site id never replaces an equal one
    if (!worst || cand.share < worst.share - 1e-12 || (Math.abs(cand.share - worst.share) <= 1e-12 && (cand.lastDeliveryHours ?? -1) > (worst.lastDeliveryHours ?? -1))) worst = cand;
  }

  const total = emptyProxy();
  for (const p of PRIORITIES) { total.requested += byPriority[p].requested; total.delivered += byPriority[p].delivered; total.unitHours += byPriority[p].unitHours; }
  arrivalsAll.sort((a, b) => a.hours - b.hours);
  arrivalsFirst.sort((a, b) => a.hours - b.hours);
  return {
    horizonHours, requestedUnits, deliveredUnits, proxy: { total, byPriority },
    time90: { all: timeToShare(arrivalsAll, total.requested, horizonHours), priority1: timeToShare(arrivalsFirst, byPriority[1].requested, horizonHours) },
    worstSite: worst,
  };
}

export const measuresOf = (scenario: Scenario, plan: Plan, horizonHours: number): Measures => computeMeasures(scenario, deliveryRecords(plan), horizonHours);
