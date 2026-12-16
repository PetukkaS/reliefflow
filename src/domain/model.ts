// Input and derived types. Units: kg, m3, km, hours, km/h, pallet slots. Coordinates WGS84 degrees.

export interface LatLon { lat: number; lon: number }
/** 1 = high, 2 = normal, 3 = low. */
export type Priority = 1 | 2 | 3;
export const DEFAULT_PRIORITY: Priority = 2;
export interface Depot { id: string; name: string; location: LatLon }
export interface CatalogueItem { id: string; name: string; unit: string; massKg: number; volumeM3: number; palletSlots: number; priority: Priority }
/** A pre-stocked distribution hub. The main depot is unlimited; a hub holds only the stock listed here plus what transfers bring. */
export interface Hub { id: string; name: string; location: LatLon; stock: DemandLine[] }
/** A manual truck resupply: `quantity` units of one item go from the depot to a hub. Carried by vehicles based at the depot. */
export interface Transfer { id: string; hubId: string; itemId: string; quantity: number }
export interface DemandLine { itemId: string; quantity: number }
export interface Site { id: string; name: string; location: LatLon; demand: DemandLine[]; priority: Priority }
export interface VehicleType {
  id: string; name: string; count: number; payloadKg: number;
  cargoVolumeM3: number | null; palletSlots: number | null;
  /** Used for estimate and OSRM legs (distance / average speed). */
  averageSpeedKmh: number;
  /** Used for built-in road legs: the vehicle drives at the road speed, but never faster than this. */
  maxSpeedKmh: number;
  /** Id of the hub the vehicles are based at and return to; absent = the main depot. Split a type in two to base it in two places. */
  home?: string;
  /** Longest one-way drive (hours, on the current road conditions) a vehicle of this type may take to a site; absent = no limit. */
  maxDriveHours?: number;
}
/** Value given to vehicle types of files written before schema 3. An assumption, not a measurement. */
export const MIGRATED_MAX_SPEED_KMH = 80;
export type RoutingMode = 'road' | 'estimate';
export const SCHEMA_VERSION = 5;
/** Handling durations apply once per trip, whatever the load size. */
/**
 * How a site's source and vehicle are chosen (SPEC 5.12). 'shortest-time' is the v0.6 rule and stays the default
 * so older scenarios plan as before.
 */
export const ALLOCATION_POLICIES = ['shortest-time', 'shortest-feasible', 'earliest-delivery', 'earliest-completion', 'capacity-aware', 'priority-weighted', 'load-balanced'] as const;
export type AllocationPolicy = (typeof ALLOCATION_POLICIES)[number];
export const DEFAULT_ALLOCATION_POLICY: AllocationPolicy = 'shortest-time';
/**
 * How stops are combined into delivery rounds (SPEC 5.13). 'single' is one destination per trip (v0.6) and the default.
 * Rounds load everything at the source, visit up to `maxStops` sites in sequence, then return home.
 */
export const ROUTING_STRATEGIES = ['single', 'nearest-neighbour', 'savings', 'cheapest-insertion', 'priority-insertion'] as const;
export type RoutingStrategy = (typeof ROUTING_STRATEGIES)[number];
export interface RoutingSettings {
  strategy: RoutingStrategy; maxStops: number;
  /** Longest round: load, all driving and unloading (hours); absent = no limit. */
  maxRoundHours?: number;
  /** Longest driving distance of one round (km); absent = no limit. */
  maxRoundKm?: number;
  /** Apply 2-opt, relocation and exchange (inside and between rounds) after construction. */
  improve: boolean;
}
export const DEFAULT_ROUTING: RoutingSettings = { strategy: 'single', maxStops: 1, improve: false };
/** Rounds with more than one stop are possible, so legs between sites are needed. */
export const usesRounds = (s: Pick<Scenario, 'settings'>): boolean => (s.settings.routing?.strategy ?? 'single') !== 'single' && (s.settings.routing?.maxStops ?? 1) > 1;
export interface Settings { routingMode: RoutingMode; loadMinutes: number; unloadMinutes: number; allocationPolicy?: AllocationPolicy; routing?: RoutingSettings }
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
/**
 * Random disruption model for the Monte Carlo simulation (SPEC 5.14). Every part is optional; the draws depend only on
 * the two seeds, the realization index and the names of the things drawn, so a run is reproducible whatever the number
 * of workers and matched across configurations. `scenarioSeed` fixes the structure of the scenario (generated zones),
 * `simulationSeed` the realizations.
 */
export interface Zone { id: string; name: string; centre: LatLon; radiusKm: number; probability: number; effect: 'close' | 'slow'; share: number; factor: number }
export interface Uncertainty {
  scenarioSeed: number; simulationSeed: number; realizations: number;
  /** Independent failures of road sections of about `sectionKm` along the routes the plans use, and of bridges. */
  links?: { sectionKm: number; probability: number; bridgeProbability: number };
  /** Named links (for example one bridge) with their own failure probability. */
  critical?: { id: string; name: string; location: LatLon; probability: number }[];
  /** Correlated failure: one draw per zone, then each section in the zone closes with probability `share` (or slows by `factor`). */
  zones?: Zone[];
  randomZones?: { count: number; radiusKm: number; probability: number; effect: 'close' | 'slow'; share: number; factor: number };
  /** Region-wide speed reduction: all driving times divided by a factor drawn uniformly from the range. */
  regionalSpeed?: { probability: number; factorMin: number; factorMax: number };
  /** Lognormal noise (sigma, log scale) on each leg's driving time; on handling times; on each demand line. */
  travelTime?: { sigma: number };
  handling?: { sigma: number };
  demand?: { sigma: number };
  vehicles?: { probability: number };
  hubStock?: { probability: number; loss: number };
  facilities?: { siteProbability: number; hubProbability: number };
}
export const DEFAULT_UNCERTAINTY: Uncertainty = { scenarioSeed: 1, simulationSeed: 1, realizations: 50, links: { sectionKm: 10, probability: 0.02, bridgeProbability: 0.05 } };
export const SIMULATION_LIMITS = { realizations: 500, links: 400 } as const;

/**
 * Network design inputs (SPEC 5.15). Locations come from the map; costs and storage limits are illustrative assumptions
 * of the exercise, not data. A candidate with the id of a hub describes that hub; `existing` ones stay in every design.
 */
export interface CandidateFacility {
  id: string; name: string; location: LatLon; existing: boolean;
  /** false = never chosen (for example a flood-prone or inaccessible site). */
  suitable: boolean;
  /** Establishment cost in illustrative units. */
  cost: number;
  /** Storage limits; absent = unlimited. */
  storage?: { massKg: number; volumeM3?: number; palletSlots?: number };
}
export interface VehicleCost { typeId: string; fixed: number; perKm: number; perHour: number }
export interface ServiceRegion { id: string; name: string; siteIds: string[]; minShare: number }
export interface NetworkDesign {
  candidates: CandidateFacility[];
  vehicleCosts?: VehicleCost[];
  budgets?: { facility?: number; transport?: number; inventory?: number };
  /** Cost per kg of stock positioned outside the central depot (illustrative). */
  prepositionCostPerKg?: number;
  /** `coverageHours`: a site counts as covered within this drive time; `maxHours`: longest drive a design may use; `requiredShare`: covered share of demand. */
  service?: { coverageHours: number; maxHours?: number; requiredShare?: number };
  minHubs?: number; maxHubs?: number;
  /** Regional service requirements: the delivered share of the listed sites within the horizon must reach `minShare`. */
  regions?: ServiceRegion[];
  note?: string;
}

/** Ids of the bundled regional road network packages (application/regions.ts holds their files and extents). */
export const ROAD_NETWORK_IDS = ['southeast-finland', 'central-nepal', 'beira-corridor'] as const;

export interface Scenario {
  schemaVersion: typeof SCHEMA_VERSION; id: string; name: string; depot: Depot | null;
  catalogue: CatalogueItem[]; sites: Site[]; fleet: VehicleType[]; settings: Settings;
  closures?: Closure[];
  conditions?: RoadCondition[];
  hubs?: Hub[];
  transfers?: Transfer[];
  /** Finite central stock (SPEC 5.15). Absent = the depot holds unlimited stock (every earlier scenario). */
  depotStock?: DemandLine[];
  uncertainty?: Uncertainty;
  /** Network optimization inputs (SPEC 5.15): candidate facilities, costs and requirements. Ignored by the planner. */
  design?: NetworkDesign;
  /** Id of the regional road network package this scenario is planned on (SPEC 5.16); absent = the Southeast Finland graph. */
  roadNetwork?: string;
}

export const LIMITS = {
  fileBytes: 2 * 1024 * 1024, sites: 100, catalogue: 100, fleet: 40, vehicles: 200,
  totalUnits: 40000, trips: 10000, demandLines: 100, stops: 20, handlingMinutes: 1440, savedScenarios: 20, closures: 100, conditions: 100, hubs: 20, transfers: 60,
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
/** A place trips can start from: the depot, or a hub where vehicles are based. */
export const homeIdOf = (s: Scenario, type: Pick<VehicleType, 'home'>): string => type.home ?? s.depot?.id ?? '';
export interface LegPair { originId: string; destId: string; from: LatLon; to: LatLon }
/** The sites a round may visit in sequence need legs between them as well (SPEC 5.13). */
/**
 * Directed origin-destination pairs whose legs a plan may need: depot to sites, each listed hub to the sites,
 * and depot to each listed hub (transfers). Without hubs this is the depot-to-site list of earlier versions, in the same order.
 */
export function legPairs(s: Scenario, siteIds: readonly string[], originHubIds: readonly string[], transferHubIds: readonly string[], betweenSites = false): LegPair[] {
  const depot = s.depot;
  if (!depot) return [];
  const out: LegPair[] = [];
  const sites = siteIds.flatMap((id) => s.sites.filter((x) => x.id === id));
  for (const x of sites) out.push({ originId: depot.id, destId: x.id, from: depot.location, to: x.location });
  for (const hub of (s.hubs ?? []).filter((x) => originHubIds.includes(x.id))) {
    for (const x of sites) out.push({ originId: hub.id, destId: x.id, from: hub.location, to: x.location });
  }
  for (const hub of (s.hubs ?? []).filter((x) => transferHubIds.includes(x.id))) out.push({ originId: depot.id, destId: hub.id, from: depot.location, to: hub.location });
  if (betweenSites) {
    const ordered = [...sites].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    for (const [i, a] of ordered.entries()) for (const b of ordered.slice(i + 1)) out.push({ originId: a.id, destId: b.id, from: a.location, to: b.location });
  }
  return out;
}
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
  /** `siteId` is the destination: a site for a delivery, a hub for a transfer. */
  id: string; vehicleInstanceId: string; siteId: string; load: LoadLine[];
  /** Where the trip starts and ends (depot or hub id). Absent in plans made before v0.6: the depot. */
  originId?: string;
  /** 'transfer' = cargo moved from the depot to a hub; it is not final delivery. Absent = delivery. */
  kind?: 'delivery' | 'transfer';
  outboundLeg: RouteLeg & { distanceKm: number }; returnLeg: RouteLeg & { distanceKm: number };
  distanceKm: number; driveHours: number; handlingHours: number; startHours: number; endHours: number; phases: TripPhases;
  capacityUsed: CapacityUse; capacityLimit: CapacityLimit;
  /** Effective average speed of the trip: driven distance / driving time. */
  speedKmh: number;
  /** Why this source was chosen (deliveries only). */
  allocation?: Allocation;
  /**
   * Present on the stops of a multi-stop round (absent = a round of one stop). The trips of a round share `id`, are
   * ordered by `index` and chain in time: stop k+1 starts when stop k finishes unloading. `onboard` is the load on the
   * vehicle when it leaves `fromId` for this stop: everything not yet delivered, so cargo delivered earlier no longer
   * takes capacity. Loading happens once, before stop 0; the return leg belongs to the last stop.
   */
  round?: { id: string; index: number; count: number; fromId: string; onboard: LoadLine[] };
}
/** Why a delivery trip uses its source and vehicle under the allocation policy, and why up to six alternatives lost. */
export interface Allocation { policy: AllocationPolicy; source: string; reason: string; alternatives: { source: string; reason: string }[] }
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
  /** Moves the local search applied (a negative `passes` means its result was discarded as no better). Absent when not run. */
  improvement?: { twoOpt: number; relocate: number; exchange: number; interRelocate: number; interExchange: number; passes: number };
}

export const isTransfer = (t: Pick<Trip, 'kind'>): boolean => t.kind === 'transfer';

export class PlanningError extends Error {}
