import { isTransfer, type PlanMetrics, type Scenario, type Trip, type Unallocated, type UtilisationMetric, type VehicleInstance } from './model';

const ratio = (used: number, capacity: number): UtilisationMetric => ({ used, capacity, ratio: capacity > 0 ? used / capacity : null });

/** Aggregate utilisation = sum used / sum known capacity over actual trips; unmodelled or zero => null ratio. */
export function computeMetrics(scenario: Scenario, instances: readonly VehicleInstance[], trips: readonly Trip[], unallocated: readonly Unallocated[]): PlanMetrics {
  const items = new Map(scenario.catalogue.map((i) => [i.id, i]));
  let mass = 0, massCap = 0, vol = 0, volCap = 0, slots = 0, slotCap = 0;
  let km = 0, hours = 0, handling = 0, makespan = 0, finalDelivery: number | null = null, est = 0, road = 0, delivered = 0, deliveredMass = 0;
  for (const t of trips) {
    mass += t.capacityUsed.massKg; massCap += t.capacityLimit.massKg;
    if (t.capacityLimit.volumeM3 !== null) { vol += t.capacityUsed.volumeM3; volCap += t.capacityLimit.volumeM3; }
    if (t.capacityLimit.slots !== null) { slots += t.capacityUsed.slots; slotCap += t.capacityLimit.slots; }
    km += t.distanceKm; hours += t.driveHours; handling += t.handlingHours; makespan = Math.max(makespan, t.endHours);
    // cargo unloaded at a hub is not delivered: only trips to sites count towards delivery
    if (!isTransfer(t)) finalDelivery = Math.max(finalDelivery ?? 0, t.phases.unload.endHours);
    if (t.outboundLeg.status === 'road' && t.returnLeg.status === 'road') road++; else est++;
    if (!isTransfer(t)) for (const l of t.load) { delivered += l.quantity; deliveredMass += l.quantity * (items.get(l.itemId)?.massKg ?? 0); }
  }
  const vehicles = instances.map((i) => {
    const mine = trips.filter((t) => t.vehicleInstanceId === i.id);
    return {
      instanceId: i.id, typeId: i.typeId, trips: mine.length,
      driveHours: mine.reduce((s, t) => s + t.driveHours, 0), handlingHours: mine.reduce((s, t) => s + t.handlingHours, 0), finishHours: mine.reduce((m, t) => Math.max(m, t.endHours), 0),
    };
  });
  const sites = scenario.sites.map((s) => {
    const requested = s.demand.reduce((n, d) => n + d.quantity, 0);
    const del = trips.filter((t) => !isTransfer(t) && t.siteId === s.id).reduce((n, t) => n + t.load.reduce((m, l) => m + l.quantity, 0), 0);
    return { siteId: s.id, requested, delivered: del, unallocated: unallocated.filter((u) => u.siteId === s.id).reduce((n, u) => n + u.quantity, 0) };
  });
  return {
    tripCount: trips.length, totalDistanceKm: km, totalDriveHours: hours, totalHandlingHours: handling, totalOperatingHours: hours + handling,
    finalDeliveryHours: finalDelivery, makespanHours: makespan, estimatedTrips: est, roadTrips: road,
    deliveredUnits: delivered, unallocatedUnits: unallocated.reduce((n, u) => n + u.quantity, 0), deliveredMassKg: deliveredMass,
    utilisation: { mass: ratio(mass, massCap), volume: ratio(vol, volCap), slots: ratio(slots, slotCap) }, vehicles, sites,
  };
}
