// Input and derived types. Units: kg, m3, km, hours, km/h, pallet slots. Coordinates WGS84 degrees.

export interface LatLon { lat: number; lon: number }
/** 1 = high, 2 = normal, 3 = low. */
export type Priority = 1 | 2 | 3;
export const DEFAULT_PRIORITY: Priority = 2;
export interface Depot { id: string; name: string; location: LatLon }
export interface CatalogueItem { id: string; name: string; unit: string; massKg: number; volumeM3: number; palletSlots: number; priority: Priority }
export interface DemandLine { itemId: string; quantity: number }
export interface Site { id: string; name: string; location: LatLon; demand: DemandLine[]; priority: Priority }
export interface VehicleType {
  id: string; name: string; count: number; payloadKg: number;
  cargoVolumeM3: number | null; palletSlots: number | null;
  /** Used for estimate and OSRM legs (distance / average speed). */
  averageSpeedKmh: number;
  /** Used for built-in road legs: the vehicle drives at the road speed, but never faster than this. */
  maxSpeedKmh: number;
}
/** Value given to vehicle types of files written before schema 3. An assumption, not a measurement. */
export const MIGRATED_MAX_SPEED_KMH = 80;
export type RoutingMode = 'road' | 'estimate';
export const SCHEMA_VERSION = 3;
/** Handling durations apply once per trip, whatever the load size. */
export interface Settings { routingMode: RoutingMode; loadMinutes: number; unloadMinutes: number }
/**
 * A manual disruption. 'road' closes the road section at a point (road-network routing only);
 * 'site' closes the connection to one delivery site in every routing mode.
 */
export type Closure =
  | { id: string; name: string; kind: 'road'; location: LatLon }
  | { id: string; name: string; kind: 'site'; siteId: string };
/**
 * A slowed road section (built-in road network only). `factor` is the share of the normal speed that remains
 * (0.05 to 1); `bearingDeg` is the compass heading of the one affected direction of travel, or null for both.
 */
export type ConditionKind = 'damaged' | 'congested';
export interface RoadCondition { id: string; name: string; kind: ConditionKind; location: LatLon; factor: number; bearingDeg: number | null }
/** Starting factors offered in the editor. Assumptions for exercises, not measurements. */
export const DEFAULT_CONDITION_FACTOR: Record<ConditionKind, number> = { damaged: 0.3, congested: 0.4 };
export const CONDITION_FACTOR_RANGE = { min: 0.05, max: 1 } as const;
export interface Scenario {
  schemaVersion: typeof SCHEMA_VERSION; id: string; name: string; depot: Depot | null;
  catalogue: CatalogueItem[]; sites: Site[]; fleet: VehicleType[]; settings: Settings;
  closures?: Closure[];
  conditions?: RoadCondition[];
}

export const LIMITS = {
  fileBytes: 1024 * 1024, sites: 50, catalogue: 100, fleet: 25, vehicles: 100,
  totalUnits: 10000, trips: 10000, demandLines: 100, handlingMinutes: 1440, savedScenarios: 20, closures: 50, conditions: 50,
} as const;

// ---- derived ----
/** 'graph' = the built-in road graph; 'osrm' = an external OSRM server. */
export type RouteSource = 'graph' | 'osrm';
export type RouteLeg =
  /**
   * accessKm: straight-line gap between the places and the nearest road, not included in distanceKm.
   * hours: driving time on the built-in network for the vehicle speed the leg was calculated for (road speeds,
   * conditions); absent for OSRM and estimate legs, which are timed as distance / average speed.
   */
  | { status: 'road'; geometry: LatLon[]; distanceKm: number; source: RouteSource; accessKm?: number; hours?: number }
  /** noRoute: the router reported no road route and the user chose a hypothetical straight line. */
  | { status: 'estimate'; geometry: LatLon[]; distanceKm: number; source: 'geodesic'; reason: string; noRoute?: boolean }
  | { status: 'unavailable'; source: RouteSource; reason: string };

export interface SiteLegs { outbound: RouteLeg; inbound: RouteLeg }
/** Legs from an origin (the depot) to a site and back depend on the vehicle's maximum speed on the built-in network. */
export type LegMap = ReadonlyMap<string, SiteLegs>;
export const legKey = (originId: string, siteId: string, maxSpeedKmh: number): string => `${originId}|${siteId}|${maxSpeedKmh}`;
/** Distinct maximum speeds (km/h) of the vehicle types that matter (only those in use unless `all`), ascending. */
export const distinctSpeeds = (s: Scenario, all: boolean): number[] =>
  [...new Set(s.fleet.filter((v) => all || v.count > 0).map((v) => v.maxSpeedKmh))].sort((a, b) => a - b);
/** Driving time of one leg for a vehicle type: the network's own time when the leg has one, else distance / average speed. */
export const legHours = (leg: RouteLeg & { distanceKm: number }, averageSpeedKmh: number): number =>
  leg.status === 'road' && leg.hours !== undefined ? leg.hours : leg.distanceKm / averageSpeedKmh;

export interface VehicleInstance { id: string; typeId: string; index: number }
export interface LoadLine { itemId: string; quantity: number }
export interface CapacityUse { massKg: number; volumeM3: number; slots: number }
export interface CapacityLimit { massKg: number; volumeM3: number | null; slots: number | null }

/** Scheduled phases of one round trip, in execution order. Zero-duration phases are kept. */
export const PHASE_KINDS = ['load', 'outbound', 'unload', 'return'] as const;
export type PhaseKind = (typeof PHASE_KINDS)[number];
export interface Phase { startHours: number; endHours: number }
/** Cargo counts as delivered at phases.unload.endHours. */
export type TripPhases = Record<PhaseKind, Phase>;

export interface Trip {
  id: string; vehicleInstanceId: string; siteId: string; load: LoadLine[];
  outboundLeg: RouteLeg & { distanceKm: number }; returnLeg: RouteLeg & { distanceKm: number };
  distanceKm: number; driveHours: number; handlingHours: number; startHours: number; endHours: number; phases: TripPhases;
  capacityUsed: CapacityUse; capacityLimit: CapacityLimit;
  /** Effective average speed of the trip: driven distance / driving time. */
  speedKmh: number;
}
export interface Unallocated { siteId: string; itemId: string; quantity: number; reason: string }

export interface UtilisationMetric { used: number; capacity: number; ratio: number | null }
export interface VehicleSummary { instanceId: string; typeId: string; trips: number; driveHours: number; handlingHours: number; finishHours: number }
export interface SiteSummary { siteId: string; requested: number; delivered: number; unallocated: number }
export interface PlanMetrics {
  tripCount: number; totalDistanceKm: number; totalDriveHours: number; totalHandlingHours: number;
  /** Driving plus handling, summed over trips. */
  totalOperatingHours: number;
  /** Last unload completion; null when nothing is delivered. */
  finalDeliveryHours: number | null;
  /** Fleet completion including returns. */
  makespanHours: number;
  estimatedTrips: number; roadTrips: number; deliveredUnits: number; unallocatedUnits: number; deliveredMassKg: number;
  utilisation: { mass: UtilisationMetric; volume: UtilisationMetric; slots: UtilisationMetric };
  vehicles: VehicleSummary[]; sites: SiteSummary[];
}
export interface Plan {
  trips: Trip[]; unallocated: Unallocated[]; metrics: PlanMetrics; warnings: string[]; scenarioRevision: number;
}

export class PlanningError extends Error {}
