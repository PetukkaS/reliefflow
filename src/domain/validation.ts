import Ajv2020 from 'ajv/dist/2020.js';
import schemaV1 from '../../docs/schemas/scenario.schema.json';
import schemaV2 from '../../docs/schemas/scenario-v2.schema.json';
import schemaV3 from '../../docs/schemas/scenario-v3.schema.json';
import { migrateV1, migrateV2, type ScenarioV1, type ScenarioV2 } from './migration';
import { LIMITS, SCHEMA_VERSION, type Scenario } from './model';

const ajv = new Ajv2020({ allErrors: true, strict: false });
const validateV1 = ajv.compile(schemaV1);
const validateV2 = ajv.compile(schemaV2);
const validateV3 = ajv.compile(schemaV3);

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
  for (const d of findDuplicates((s.conditions ?? []).map((c) => c.id))) errs.push(`Duplicate road condition id: ${d}`);
  const closures = s.closures ?? [];
  for (const d of findDuplicates(closures.map((c) => c.id))) errs.push(`Duplicate closure id: ${d}`);
  for (const c of closures) if (c.kind === 'site' && !s.sites.some((x) => x.id === c.siteId)) errs.push(`Closure ${c.id}: unknown site ${c.siteId}`);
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
  const validator = version === 1 ? validateV1 : version === 2 ? validateV2 : validateV3;
  if (!validator(data)) return { ok: false, errors: schemaErrors(validator) };
  const scenario = version === 1 ? migrateV2(migrateV1(data as unknown as ScenarioV1))
    : version === 2 ? migrateV2(data as unknown as ScenarioV2)
    : (data as unknown as Scenario);
  const errors = semanticErrors(scenario);
  return errors.length > 0 ? { ok: false, errors } : { ok: true, scenario };
}

/** Parses JSON text with the file size limit applied first. */
export function parseScenarioText(text: string): ValidationResult {
  if (text.length > LIMITS.fileBytes) return { ok: false, errors: ['File is larger than 1 MiB'] };
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, errors: ['Not valid JSON'] };
  }
  const version = versionOf(data);
  if (version !== undefined && version !== 1 && version !== 2 && version !== SCHEMA_VERSION) {
    return { ok: false, errors: ['Unsupported schemaVersion (this app reads versions 1, 2 and 3)'] };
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
