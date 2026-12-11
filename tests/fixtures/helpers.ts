import { legKey, type CatalogueItem, type LegMap, type RouteLeg, type Scenario, type SiteLegs, type VehicleType } from '../../src/domain/model';

export const item = (id: string, massKg: number, volumeM3: number, palletSlots = 0): CatalogueItem => ({ id, name: id, unit: 'unit', massKg, volumeM3, palletSlots, priority: 2 });
export const truck = (id: string, count: number, payloadKg: number, cargoVolumeM3: number | null, palletSlots: number | null, averageSpeedKmh = 50, maxSpeedKmh = 80): VehicleType =>
  ({ id, name: id, count, payloadKg, cargoVolumeM3, palletSlots, averageSpeedKmh, maxSpeedKmh });

export function scenario(over: Partial<Scenario> = {}): Scenario {
  return {
    schemaVersion: 5, id: 'test', name: 'Test', depot: { id: 'depot', name: 'Depot', location: { lat: 60, lon: 25 } },
    catalogue: [item('a', 100, 1)], sites: [{ id: 's1', name: 'S1', location: { lat: 60.1, lon: 25 }, demand: [{ itemId: 'a', quantity: 10 }], priority: 2 }],
    fleet: [truck('t', 1, 1000, 100, 100)], settings: { routingMode: 'estimate', loadMinutes: 0, unloadMinutes: 0 }, ...over,
  };
}

/** Road leg of a fixed distance along a straight line (geometry irrelevant for planning). */
export const roadLeg = (km: number): RouteLeg => ({ status: 'road', geometry: [{ lat: 0, lon: 0 }, { lat: 0, lon: 1 }], distanceKm: km, source: 'osrm' });
/** Legs from the test depot to each site, for the given vehicle maximum speeds (default: the helper truck's 80 km/h). */
export const legsFor = (siteIds: string[], km: number, speeds: number[] = [80], originId = 'depot'): LegMap =>
  new Map<string, SiteLegs>(siteIds.flatMap((id) => speeds.map((v) => [legKey(originId, id, v), { outbound: roadLeg(km), inbound: roadLeg(km) }] as [string, SiteLegs])));

export const withoutKey = <T extends object, K extends keyof T>(value: T, key: K): Omit<T, K> => {
  const copy = { ...value };
  delete copy[key];
  return copy;
};
