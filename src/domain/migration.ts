import { DEFAULT_PRIORITY, SCHEMA_VERSION, type CatalogueItem, type RoutingMode, type Scenario, type Site } from './model';

export type ScenarioV1 = Omit<Scenario, 'schemaVersion' | 'catalogue' | 'sites' | 'settings'> & {
  schemaVersion: 1; catalogue: Omit<CatalogueItem, 'priority'>[]; sites: Omit<Site, 'priority'>[]; settings: { routingMode: RoutingMode };
};

/**
 * v1 -> v2: zero handling time and equal (normal) priority everywhere, which reproduces v0.1 planning.
 * Pure; the input is not modified.
 */
export function migrateV1(old: ScenarioV1): Scenario {
  const s = structuredClone(old);
  return {
    ...s,
    schemaVersion: SCHEMA_VERSION,
    catalogue: s.catalogue.map((i) => ({ ...i, priority: DEFAULT_PRIORITY })),
    sites: s.sites.map((x) => ({ ...x, priority: DEFAULT_PRIORITY })),
    settings: { ...s.settings, loadMinutes: 0, unloadMinutes: 0 },
  };
}
