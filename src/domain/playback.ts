import { haversineKm } from './geo';
import { isTransfer, type LatLon, type Plan, type RouteLeg } from './model';

/** Pure, deterministic evaluation of an immutable plan at an arbitrary simulated time (SPEC 5.3). */

export interface PathIndex { points: LatLon[]; cum: number[]; total: number }
export interface TripPlayback {
  tripId: string; siteId: string; start: number; depart: number; arrive: number; delivered: number; end: number;
  outbound: PathIndex | null; inbound: PathIndex | null;
}
export interface VehiclePlayback { id: string; typeId: string; /** Where the vehicle waits: its hub, or the depot when absent. */ home?: LatLon; trips: TripPlayback[] }
export interface DeliveryEvent { t: number; tripId: string; siteId: string; itemId: string; quantity: number }
export interface PlaybackModel {
  endSeconds: number; depot: LatLon; vehicles: VehiclePlayback[]; deliveries: DeliveryEvent[]; tripCount: number; unusableLegs: number;
}

export type VehicleStatus = 'idle' | 'waiting' | 'loading' | 'outbound' | 'delivering' | 'returning' | 'finished' | 'no-geometry';
export interface VehicleState { id: string; typeId: string; status: VehicleStatus; tripId: string | null; siteId: string | null; position: LatLon | null }
export interface PlaybackFrame {
  timeSeconds: number; vehicles: VehicleState[]; deliveredBySite: Map<string, number>; deliveredTrips: number;
}

export function buildPath(points: readonly LatLon[]): PathIndex | null {
  if (points.length < 2) return null;
  const cum = [0];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1] as LatLon;
    const b = points[i] as LatLon;
    cum.push((cum[i - 1] as number) + haversineKm(a, b));
  }
  return { points: [...points], cum, total: cum[cum.length - 1] as number };
}

/** Point at fraction f (0..1) of the path length (not vertex index). Zero-length paths return the start. */
export function pointAt(path: PathIndex, f: number): LatLon {
  const first = path.points[0] as LatLon;
  const last = path.points[path.points.length - 1] as LatLon;
  if (!(f > 0) || path.total <= 0) return first;
  if (f >= 1) return last;
  const target = f * path.total;
  let lo = 0;
  let hi = path.cum.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if ((path.cum[mid] as number) <= target) lo = mid;
    else hi = mid;
  }
  const a = path.points[lo] as LatLon;
  const b = path.points[hi] as LatLon;
  const span = (path.cum[hi] as number) - (path.cum[lo] as number);
  const u = span > 0 ? (target - (path.cum[lo] as number)) / span : 0;
  return { lat: a.lat + (b.lat - a.lat) * u, lon: a.lon + (b.lon - a.lon) * u };
}


/** `vehicles[].home` is the hub a vehicle is based at; without it the vehicle starts and ends at the depot. Transfers move vehicles but are not deliveries. */
export function buildPlayback(plan: Plan, depot: LatLon, vehicles: readonly { id: string; typeId: string; home?: LatLon }[]): PlaybackModel {
  const byVehicle = new Map<string, TripPlayback[]>(vehicles.map((v) => [v.id, []]));
  const deliveries: DeliveryEvent[] = [];
  let unusable = 0;
  let end = 0;
  // trips to one site share a leg's geometry; index it once however many trips drive it
  const paths = new Map<LatLon[], PathIndex | null>();
  const legPath = (leg: RouteLeg): PathIndex | null => {
    if (leg.status === 'unavailable') return null;
    let path = paths.get(leg.geometry);
    if (path === undefined) { path = buildPath(leg.geometry); paths.set(leg.geometry, path); }
    return path;
  };
  for (const t of plan.trips) {
    const start = t.startHours * 3600;
    const tripEnd = t.endHours * 3600;
    const depart = t.phases.load.endHours * 3600;
    const arrive = t.phases.outbound.endHours * 3600;
    const delivered = t.phases.unload.endHours * 3600;
    const outbound = legPath(t.outboundLeg);
    const inbound = legPath(t.returnLeg);
    if (!outbound) unusable++;
    if (!inbound && t.returnLeg.distanceKm > 0) unusable++; // a chained stop has no return leg of its own
    byVehicle.get(t.vehicleInstanceId)?.push({ tripId: t.id, siteId: t.siteId, start, depart, arrive, delivered, end: tripEnd, outbound, inbound });
    if (!isTransfer(t)) for (const l of t.load) deliveries.push({ t: delivered, tripId: t.id, siteId: t.siteId, itemId: l.itemId, quantity: l.quantity });
    end = Math.max(end, tripEnd);
  }
  deliveries.sort((a, b) => a.t - b.t || (a.tripId < b.tripId ? -1 : a.tripId > b.tripId ? 1 : 0));
  return {
    endSeconds: end, depot, deliveries, tripCount: plan.trips.filter((t) => !isTransfer(t)).length, unusableLegs: unusable,
    vehicles: vehicles.map((v) => ({ id: v.id, typeId: v.typeId, ...(v.home ? { home: v.home } : {}), trips: (byVehicle.get(v.id) ?? []).sort((a, b) => a.start - b.start) })),
  };
}

function fraction(t: number, t0: number, t1: number): number {
  return t1 > t0 ? Math.min(1, Math.max(0, (t - t0) / (t1 - t0))) : 1;
}

function vehicleState(v: VehiclePlayback, t: number, depotAt: LatLon): VehicleState {
  const depot = v.home ?? depotAt;
  const base = { id: v.id, typeId: v.typeId };
  if (v.trips.length === 0) return { ...base, status: 'idle', tripId: null, siteId: null, position: depot };
  for (let i = 0; i < v.trips.length; i++) {
    const trip = v.trips[i] as TripPlayback;
    const ref = { tripId: trip.tripId, siteId: trip.siteId };
    if (t < trip.start) return { ...base, status: 'waiting', tripId: null, siteId: null, position: depot };
    if (t < trip.depart) return { ...base, ...ref, status: 'loading', position: depot };
    if (t < trip.arrive) {
      const position = trip.outbound ? pointAt(trip.outbound, fraction(t, trip.depart, trip.arrive)) : null;
      return { ...base, ...ref, status: trip.outbound ? 'outbound' : 'no-geometry', position };
    }
    if (t < trip.delivered || t === trip.delivered) {
      // unloading; cargo counts as delivered at the (inclusive) unload completion instant
      return { ...base, ...ref, status: 'delivering', position: trip.outbound ? pointAt(trip.outbound, 1) : null };
    }
    if (t < trip.end) {
      const position = trip.inbound ? pointAt(trip.inbound, fraction(t, trip.delivered, trip.end)) : null;
      return { ...base, ...ref, status: trip.inbound ? 'returning' : 'no-geometry', position };
    }
    const next = v.trips[i + 1];
    if (next && t < next.start) return { ...base, status: 'waiting', tripId: null, siteId: null, position: depot };
    if (!next) return { ...base, status: 'finished', tripId: null, siteId: null, position: depot };
  }
  return { ...base, status: 'finished', tripId: null, siteId: null, position: depot };
}

export function evaluate(model: PlaybackModel, timeSeconds: number): PlaybackFrame {
  const t = Math.min(model.endSeconds, Math.max(0, Number.isFinite(timeSeconds) ? timeSeconds : 0));
  const deliveredBySite = new Map<string, number>();
  let trips = 0;
  let lastTrip = '';
  // events are sorted by time (then trip id); stop at the first future event (inclusive completion)
  for (const e of model.deliveries) {
    if (e.t > t) break;
    deliveredBySite.set(e.siteId, (deliveredBySite.get(e.siteId) ?? 0) + e.quantity);
    if (e.tripId !== lastTrip) { trips++; lastTrip = e.tripId; }
  }
  return { timeSeconds: t, vehicles: model.vehicles.map((v) => vehicleState(v, t, model.depot)), deliveredBySite, deliveredTrips: trips };
}
