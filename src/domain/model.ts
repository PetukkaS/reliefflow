// Input and derived types. Units: kg, m3, km, hours, km/h, pallet slots. Coordinates WGS84 degrees.

export interface LatLon { lat: number; lon: number }
export interface Depot { id: string; name: string; location: LatLon }
export interface CatalogueItem { id: string; name: string; unit: string; massKg: number; volumeM3: number; palletSlots: number }
export interface DemandLine { itemId: string; quantity: number }
export interface Site { id: string; name: string; location: LatLon; demand: DemandLine[] }
export interface VehicleType {
  id: string; name: string; count: number; payloadKg: number;
  cargoVolumeM3: number | null; palletSlots: number | null; averageSpeedKmh: number;
}
export type RoutingMode = 'road' | 'estimate';
export interface Scenario {
  schemaVersion: 1; id: string; name: string; depot: Depot | null;
  catalogue: CatalogueItem[]; sites: Site[]; fleet: VehicleType[]; settings: { routingMode: RoutingMode };
}

export const LIMITS = {
  fileBytes: 1024 * 1024, sites: 50, catalogue: 100, fleet: 25, vehicles: 100,
  totalUnits: 10000, trips: 10000, demandLines: 100,
} as const;

// ---- derived ----
export type RouteLeg =
  | { status: 'road'; geometry: LatLon[]; distanceKm: number; source: 'osrm' }
  | { status: 'estimate'; geometry: LatLon[]; distanceKm: number; source: 'geodesic'; reason: string }
  | { status: 'unavailable'; source: 'osrm'; reason: string };

export interface SiteLegs { outbound: RouteLeg; inbound: RouteLeg }
export type LegMap = ReadonlyMap<string, SiteLegs>;

export interface VehicleInstance { id: string; typeId: string; index: number }
export interface LoadLine { itemId: string; quantity: number }
export interface CapacityUse { massKg: number; volumeM3: number; slots: number }
export interface CapacityLimit { massKg: number; volumeM3: number | null; slots: number | null }

export interface Trip {
  id: string; vehicleInstanceId: string; siteId: string; load: LoadLine[];
  outboundLeg: RouteLeg & { distanceKm: number }; returnLeg: RouteLeg & { distanceKm: number };
  distanceKm: number; driveHours: number; startHours: number; endHours: number;
  capacityUsed: CapacityUse; capacityLimit: CapacityLimit; speedKmh: number;
}
export interface Unallocated { siteId: string; itemId: string; quantity: number; reason: string }

export interface UtilisationMetric { used: number; capacity: number; ratio: number | null }
export interface VehicleSummary { instanceId: string; typeId: string; trips: number; driveHours: number; finishHours: number }
export interface SiteSummary { siteId: string; requested: number; delivered: number; unallocated: number }
export interface PlanMetrics {
  tripCount: number; totalDistanceKm: number; totalDriveHours: number; makespanHours: number;
  estimatedTrips: number; roadTrips: number; deliveredUnits: number; unallocatedUnits: number; deliveredMassKg: number;
  utilisation: { mass: UtilisationMetric; volume: UtilisationMetric; slots: UtilisationMetric };
  vehicles: VehicleSummary[]; sites: SiteSummary[];
}
export interface Plan {
  trips: Trip[]; unallocated: Unallocated[]; metrics: PlanMetrics; warnings: string[]; scenarioRevision: number;
}

export class PlanningError extends Error {}
