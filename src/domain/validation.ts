import Ajv2020 from 'ajv/dist/2020.js';
import schema from '../../docs/schemas/scenario.schema.json';
import { LIMITS, type Scenario } from './model';

const ajv = new Ajv2020({ allErrors: true, strict: false });
const validateSchema = ajv.compile(schema);

export type ValidationResult = { ok: true; scenario: Scenario } | { ok: false; errors: string[] };

function schemaErrors(): string[] {
  return (validateSchema.errors ?? []).slice(0, 10).map((e) => `${e.instancePath || '(root)'} ${e.message ?? 'invalid'}`);
}

function findDuplicates(ids: string[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const id of ids) (seen.has(id) ? dup : seen).add(id);
  return [...dup];
}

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

/** Validates unknown (imported or stored) data. Never throws on bad input. */
export function validateScenario(data: unknown): ValidationResult {
  if (!validateSchema(data)) return { ok: false, errors: schemaErrors() };
  const scenario = data as unknown as Scenario;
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
  if (typeof data === 'object' && data !== null && 'schemaVersion' in data && (data as { schemaVersion: unknown }).schemaVersion !== 1) {
    return { ok: false, errors: ['Unsupported schemaVersion (this app reads version 1)'] };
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
