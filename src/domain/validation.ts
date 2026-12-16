import Ajv2020 from 'ajv/dist/2020.js';
import schemaV1 from '../../docs/schemas/scenario.schema.json';
import schemaV2 from '../../docs/schemas/scenario-v2.schema.json';
import schemaV3 from '../../docs/schemas/scenario-v3.schema.json';
import schemaV4 from '../../docs/schemas/scenario-v4.schema.json';
import schemaV5 from '../../docs/schemas/scenario-v5.schema.json';
import { migrateV1, migrateV2, migrateV3, migrateV4, type ScenarioV1, type ScenarioV2, type ScenarioV3, type ScenarioV4 } from './migration';
import { LIMITS, ROAD_NETWORK_IDS, SCHEMA_VERSION, type Scenario } from './model';
import { SPLIT } from './optimize/costs';

const ajv = new Ajv2020({ allErrors: true, strict: false });
const validateV1 = ajv.compile(schemaV1);
const validateV2 = ajv.compile(schemaV2);
const validateV3 = ajv.compile(schemaV3);
const validateV4 = ajv.compile(schemaV4);
const validateV5 = ajv.compile(schemaV5);

export type ValidationResult = { ok: true; scenario: Scenario } | { ok: false; errors: string[] };

function schemaErrors(validator: typeof validateV1): string[] {
  return (validator.errors ?? []).slice(0, 10).map((e) => `${e.instancePath || '(root)'} ${e.message ?? 'invalid'}`);
}

function findDuplicates(ids: string[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const id of ids) (seen.has(id) ? dup : seen).add(id);
  return [...dup];
}

/** Requested units and vehicles still available under the scenario-wide limits. */
export const unitRoom = (s: Scenario): number => LIMITS.totalUnits - s.sites.reduce((n, x) => n + x.demand.reduce((m, d) => m + d.quantity, 0), 0);
export const vehicleRoom = (s: Scenario): number => LIMITS.vehicles - s.fleet.reduce((n, v) => n + v.count, 0);

/** Semantic checks beyond the JSON Schema: unique ids, references, safe totals, vehicle limit. */
export function semanticErrors(s: Scenario): string[] {
  const errs: string[] = [];
  for (const [label, ids] of [
    ['catalogue', s.catalogue.map((i) => i.id)],
    ['site', s.sites.map((x) => x.id)],
    ['fleet', s.fleet.map((v) => v.id)],
  ] as const) {
    for (const d of findDuplicates(ids)) errs.push(`Duplicate ${label} id: ${d}`);
  }
  if (s.depot && s.sites.some((x) => x.id === s.depot?.id)) errs.push(`Depot id clashes with a site id: ${s.depot.id}`);
  const hubs = s.hubs ?? [];
  for (const d of findDuplicates(hubs.map((x) => x.id))) errs.push(`Duplicate hub id: ${d}`);
  // legs are keyed by origin and destination id, so depot, hubs and sites share one namespace
  for (const hub of hubs) {
    if (hub.id === s.depot?.id || s.sites.some((x) => x.id === hub.id)) errs.push(`Hub id clashes with the depot or a site: ${hub.id}`);
    for (const d of findDuplicates(hub.stock.map((l) => l.itemId))) errs.push(`Hub ${hub.id}: duplicate stock line for ${d}`);
    for (const l of hub.stock) if (!s.catalogue.some((i) => i.id === l.itemId)) errs.push(`Hub ${hub.id}: unknown item ${l.itemId}`);
  }
  for (const v of s.fleet) if (v.home !== undefined && !hubs.some((x) => x.id === v.home)) errs.push(`Vehicle type ${v.id}: unknown home hub ${v.home}`);
  const transfers = s.transfers ?? [];
  for (const d of findDuplicates(transfers.map((t) => t.id))) errs.push(`Duplicate transfer id: ${d}`);
  for (const t of transfers) {
    if (!hubs.some((x) => x.id === t.hubId)) errs.push(`Transfer ${t.id}: unknown hub ${t.hubId}`);
    if (!s.catalogue.some((i) => i.id === t.itemId)) errs.push(`Transfer ${t.id}: unknown item ${t.itemId}`);
  }
  for (const d of findDuplicates((s.conditions ?? []).map((c) => c.id))) errs.push(`Duplicate road condition id: ${d}`);
  const closures = s.closures ?? [];
  for (const d of findDuplicates(closures.map((c) => c.id))) errs.push(`Duplicate closure id: ${d}`);
  for (const c of closures) if (c.kind === 'site' && !s.sites.some((x) => x.id === c.siteId)) errs.push(`Closure ${c.id}: unknown site ${c.siteId}`);
  if (s.roadNetwork !== undefined && !(ROAD_NETWORK_IDS as readonly string[]).includes(s.roadNetwork)) errs.push(`Unknown road network package: ${s.roadNetwork}`);
  const items0 = new Set(s.catalogue.map((i) => i.id));
  for (const d of findDuplicates((s.depotStock ?? []).map((l) => l.itemId))) errs.push(`Depot stock: duplicate line for ${d}`);
  for (const l of s.depotStock ?? []) if (!items0.has(l.itemId)) errs.push(`Depot stock: unknown item ${l.itemId}`);
  if (s.design) {
    const cs = s.design.candidates;
    for (const d of findDuplicates(cs.map((c) => c.id))) errs.push(`Duplicate candidate facility id: ${d}`);
    for (const c of cs) if (c.id === s.depot?.id || s.sites.some((x) => x.id === c.id)) errs.push(`Candidate facility id clashes with the depot or a site: ${c.id}`);
    for (const c of s.design.vehicleCosts ?? []) if (!s.fleet.some((v) => v.id === c.typeId || v.id.startsWith(c.typeId + SPLIT))) errs.push(`Vehicle cost: unknown vehicle type ${c.typeId}`);
    for (const r of s.design.regions ?? []) for (const id of r.siteIds) if (!s.sites.some((x) => x.id === id)) errs.push(`Region ${r.id}: unknown site ${id}`);
    const { minHubs, maxHubs } = s.design;
    if (minHubs !== undefined && maxHubs !== undefined && minHubs > maxHubs) errs.push('Design: the minimum number of hubs is above the maximum');
  }
  const u = s.uncertainty;
  if (u) {
    for (const d of findDuplicates((u.critical ?? []).map((c) => c.id))) errs.push(`Duplicate critical link id: ${d}`);
    for (const d of findDuplicates((u.zones ?? []).map((z) => z.id))) errs.push(`Duplicate zone id: ${d}`);
    if (u.regionalSpeed && u.regionalSpeed.factorMin > u.regionalSpeed.factorMax) errs.push('Regional speed: the lowest factor is above the highest');
  }
  const items = new Set(s.catalogue.map((i) => i.id));
  let total = 0;
  for (const site of s.sites) {
    const lineIds = site.demand.map((d) => d.itemId);
    for (const d of findDuplicates(lineIds)) errs.push(`Site ${site.id}: duplicate demand line for ${d}`);
    for (const line of site.demand) {
      if (!items.has(line.itemId)) errs.push(`Site ${site.id}: unknown item ${line.itemId}`);
      total += line.quantity;
    }
  }
  if (total > LIMITS.totalUnits) errs.push(`Total requested units ${total} exceeds limit ${LIMITS.totalUnits}`);
  const vehicles = s.fleet.reduce((n, v) => n + v.count, 0);
  if (vehicles > LIMITS.vehicles) errs.push(`Total vehicles ${vehicles} exceeds limit ${LIMITS.vehicles}`);
  return errs;
}

const versionOf = (data: unknown): unknown =>
  (typeof data === 'object' && data !== null && 'schemaVersion' in data ? (data as { schemaVersion: unknown }).schemaVersion : undefined);

/**
 * Validates unknown (imported or stored) data. Version 1 and 2 input is checked against its own contract and then
 * migrated; the returned scenario is always the current version. Never throws on bad input.
 */
export function validateScenario(data: unknown): ValidationResult {
  const version = versionOf(data);
  const validator = version === 1 ? validateV1 : version === 2 ? validateV2 : version === 3 ? validateV3 : version === 4 ? validateV4 : validateV5;
  if (!validator(data)) return { ok: false, errors: schemaErrors(validator) };
  const scenario = version === 1 ? migrateV4(migrateV3(migrateV2(migrateV1(data as unknown as ScenarioV1))))
    : version === 2 ? migrateV4(migrateV3(migrateV2(data as unknown as ScenarioV2)))
    : version === 3 ? migrateV4(migrateV3(data as unknown as ScenarioV3))
    : version === 4 ? migrateV4(data as unknown as ScenarioV4)
    : (data as unknown as Scenario);
  const errors = semanticErrors(scenario);
  return errors.length > 0 ? { ok: false, errors } : { ok: true, scenario };
}

/** Parses JSON text with the file size limit applied first. */
export function parseScenarioText(text: string): ValidationResult {
  if (text.length > LIMITS.fileBytes) return { ok: false, errors: ['File is larger than 2 MiB'] };
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, errors: ['Not valid JSON'] };
  }
  const version = versionOf(data);
  if (version !== undefined && version !== 1 && version !== 2 && version !== 3 && version !== 4 && version !== SCHEMA_VERSION) {
    return { ok: false, errors: ['Unsupported schemaVersion (this app reads versions 1 to 5)'] };
  }
  return validateScenario(data);
}

/** Problems that stop planning (draft scenarios may still be saved and edited). */
export function planningReadiness(s: Scenario): string[] {
  const errs: string[] = [];
  if (!s.depot) errs.push('Add a depot (exactly one is required to plan).');
  if (s.sites.length === 0) errs.push('Add at least one delivery site.');
  return errs;
}
