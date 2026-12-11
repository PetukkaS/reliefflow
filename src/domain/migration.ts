import { DEFAULT_PRIORITY, MIGRATED_MAX_SPEED_KMH, SCHEMA_VERSION, type CatalogueItem, type RoutingMode, type Scenario, type Site, type VehicleType } from './model';

export type ScenarioV4 = Omit<Scenario, 'schemaVersion'> & { schemaVersion: 4 };
export type ScenarioV3 = Omit<Scenario, 'schemaVersion' | 'hubs' | 'transfers'> & { schemaVersion: 3 };
export type ScenarioV2 = Omit<Scenario, 'schemaVersion' | 'fleet' | 'conditions' | 'hubs' | 'transfers'> & { schemaVersion: 2; fleet: Omit<VehicleType, 'maxSpeedKmh'>[] };
export type ScenarioV1 = Omit<ScenarioV2, 'schemaVersion' | 'catalogue' | 'sites' | 'settings'> & {
  schemaVersion: 1; catalogue: Omit<CatalogueItem, 'priority'>[]; sites: Omit<Site, 'priority'>[]; settings: { routingMode: RoutingMode };
};

/**
 * v1 -> v2: zero handling time and equal (normal) priority everywhere, which reproduces v0.1 planning.
 * Pure; the input is not modified.
 */
export function migrateV1(old: ScenarioV1): ScenarioV2 {
  const s = structuredClone(old);
  return {
    ...s,
    schemaVersion: 2,
    catalogue: s.catalogue.map((i) => ({ ...i, priority: DEFAULT_PRIORITY })),
    sites: s.sites.map((x) => ({ ...x, priority: DEFAULT_PRIORITY })),
    settings: { ...s.settings, loadMinutes: 0, unloadMinutes: 0 },
  };
}

/**
 * v2 -> v3: every vehicle type gets a maximum speed of 80 km/h (an assumption; the UI and changelog say so).
 * It applies on the built-in road network only, where road speeds now decide the travel time. Pure.
 */
export function migrateV2(old: ScenarioV2): ScenarioV3 {
  const s = structuredClone(old);
  return { ...s, schemaVersion: 3, fleet: s.fleet.map((v) => ({ ...v, maxSpeedKmh: MIGRATED_MAX_SPEED_KMH })) };
}

/** v3 -> v4: no data changes; hubs, transfers, home bases and drive-time limits are optional and absent, so planning is unchanged. Pure. */
export function migrateV3(old: ScenarioV3): ScenarioV4 {
  return { ...structuredClone(old), schemaVersion: 4 };
}

/** v4 -> v5: no data changes; the allocation policy is absent and means the v0.6 rule (shortest one-way time), so planning is unchanged. Pure. */
export function migrateV4(old: ScenarioV4): Scenario {
  return { ...structuredClone(old), schemaVersion: SCHEMA_VERSION };
}
