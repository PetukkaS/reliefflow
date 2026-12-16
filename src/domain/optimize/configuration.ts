import type { AllocationPolicy, CandidateFacility, DemandLine, Hub, RoutingSettings, Scenario, Transfer, VehicleType } from '../model';
import { DEFAULT_ALLOCATION_POLICY, DEFAULT_ROUTING } from '../model';
import { SPLIT } from './costs';

/**
 * A network configuration (SPEC 5.15): which facilities are open, where the vehicles are based, where the stock lies,
 * and how deliveries are organised. `applyConfiguration` turns it into an ordinary scenario, so the normal planner,
 * comparison and resilience tools evaluate it unchanged and the user can open and edit it in the planning workspace.
 */
export interface FleetAssignment { typeId: string; /** Hub id, or null for the central depot. */ home: string | null; count: number }
export interface Configuration {
  id: string; label: string;
  /** Candidate facility ids that are open (existing ones included). */
  hubs: string[];
  fleet: FleetAssignment[];
  /** Finite-stock configurations: stock per home (depot id for the central depot) and item. Absent = unlimited central depot, hub stock as in the base scenario. */
  stock?: Record<string, Record<string, number>>;
  /** The fixed total of every item that `stock` places (finite-stock experiments). Must equal the scenario's own finite stock when it has one. */
  stockTotals?: Record<string, number>;
  /** Unlimited central depot only: initial stock of the hubs (not an inventory optimization; the depot never runs out). */
  hubStock?: Record<string, Record<string, number>>;
  transfers?: { hubId: string; itemId: string; quantity: number }[];
  policy: AllocationPolicy; routing: RoutingSettings;
  /** Comparators (the baseline, the depot-only design) are exempt from the hub count limits. */
  reference?: boolean;
  /** How the configuration was produced, in words (method, exact or heuristic). */
  provenance: string;
}

export const candidatesOf = (s: Scenario): CandidateFacility[] => s.design?.candidates ?? [];
const typeName = (v: VehicleType, hub: Hub | null): string => (hub ? `${v.name} (${hub.name})` : v.name);

/** The base scenario as a configuration: its own hubs, fleet homes, stock and settings. */
export function baselineConfiguration(base: Scenario): Configuration {
  return {
    id: 'baseline', label: 'Baseline (as scenario)', reference: true, hubs: (base.hubs ?? []).map((h) => h.id),
    fleet: base.fleet.map((v) => ({ typeId: v.id, home: v.home ?? null, count: v.count })),
    ...(base.depotStock ? { stockTotals: Object.fromEntries(base.catalogue.map((it) => [it.id, (base.depotStock?.find((l) => l.itemId === it.id)?.quantity ?? 0) + (base.hubs ?? []).reduce((n, h) => n + (h.stock.find((l) => l.itemId === it.id)?.quantity ?? 0), 0)])), stock: { [base.depot?.id ?? '']: Object.fromEntries(base.depotStock.map((l) => [l.itemId, l.quantity])), ...Object.fromEntries((base.hubs ?? []).map((h) => [h.id, Object.fromEntries(h.stock.map((l) => [l.itemId, l.quantity]))])) } } : {}),
    ...(base.transfers && base.transfers.length > 0 ? { transfers: base.transfers.map((t) => ({ hubId: t.hubId, itemId: t.itemId, quantity: t.quantity })) } : {}),
    policy: base.settings.allocationPolicy ?? DEFAULT_ALLOCATION_POLICY, routing: base.settings.routing ?? DEFAULT_ROUTING, provenance: 'The scenario as it is.',
  };
}

const lines = (m: Record<string, number> | undefined): DemandLine[] => Object.entries(m ?? {}).filter(([, q]) => q > 0).sort(([a], [b]) => (a < b ? -1 : 1)).map(([itemId, quantity]) => ({ itemId, quantity }));

/**
 * The scenario a configuration describes. Hubs come from the candidate list (or from the base hubs when a hub id has no
 * candidate), vehicle types are split by home (`id-at-home`; the share based at the depot keeps the original id).
 */
export function applyConfiguration(base: Scenario, c: Configuration): Scenario {
  const cands = new Map(candidatesOf(base).map((x) => [x.id, x]));
  const baseHubs = new Map((base.hubs ?? []).map((h) => [h.id, h]));
  const hubs: Hub[] = [];
  for (const id of c.hubs) {
    const cand = cands.get(id); const old = baseHubs.get(id);
    const location = cand?.location ?? old?.location;
    if (!location) throw new Error(`Unknown facility ${id}`);
    hubs.push({ id, name: cand?.name ?? old?.name ?? id, location, stock: c.stock ? lines(c.stock[id]) : c.hubStock ? lines(c.hubStock[id]) : (old?.stock ?? []) });
  }
  const hubById = new Map(hubs.map((h) => [h.id, h]));
  const fleet: VehicleType[] = [];
  for (const a of c.fleet) {
    if (a.count <= 0) continue;
    const t = base.fleet.find((v) => v.id === a.typeId);
    if (!t) throw new Error(`Unknown vehicle type ${a.typeId}`);
    const hub = a.home === null ? null : hubById.get(a.home);
    if (a.home !== null && !hub) throw new Error(`Vehicles of ${a.typeId} are based at ${a.home}, which is not open`);
    const { home: _home, ...rest } = t; void _home;
    const id = (a.home ?? null) === (t.home ?? null) ? t.id : `${t.id}${SPLIT}${hub ? hub.id : 'depot'}`;
    if (id.length > 64) throw new Error(`Vehicle type id ${id} is longer than 64 characters; use shorter ids.`);
    fleet.push({ ...rest, id, name: id === t.id ? t.name : typeName(t, hub ?? null), count: a.count, ...(hub ? { home: hub.id } : {}) });
  }
  const transfers: Transfer[] = (c.transfers ?? []).filter((t) => hubById.has(t.hubId)).map((t, i) => ({ id: `t${i + 1}`, hubId: t.hubId, itemId: t.itemId, quantity: t.quantity }));
  const { depotStock: _d, transfers: _t, hubs: _h, ...rest } = base; void _d; void _t; void _h;
  return {
    ...rest, fleet, hubs, transfers,
    ...(c.stock && base.depot ? { depotStock: lines(c.stock[base.depot.id]) } : {}),
    settings: { ...base.settings, allocationPolicy: c.policy, routing: c.routing },
  };
}

/** Hard checks of a configuration against its base: suitability, counts, budgets, storage, and conservation of vehicles and stock. */
export function configurationErrors(base: Scenario, c: Configuration): string[] {
  const errs: string[] = [];
  const design = base.design;
  const cands = new Map(candidatesOf(base).map((x) => [x.id, x]));
  for (const id of c.hubs) {
    const cand = cands.get(id);
    if (cand && !cand.suitable) errs.push(`Facility ${id} is marked unsuitable.`);
    if (!cand && !(base.hubs ?? []).some((h) => h.id === id)) errs.push(`Facility ${id} is neither a candidate nor a hub of the scenario.`);
  }
  for (const cand of cands.values()) if (cand.existing && cand.suitable && !c.hubs.includes(cand.id)) errs.push(`Existing facility ${cand.id} must stay open.`);
  const open = c.hubs.filter((id) => !cands.get(id)?.existing && cands.has(id));
  const hubCount = c.hubs.length;
  if (!c.reference && design?.maxHubs !== undefined && hubCount > design.maxHubs) errs.push(`${hubCount} hubs exceed the maximum of ${design.maxHubs}.`);
  if (!c.reference && design?.minHubs !== undefined && hubCount < design.minHubs) errs.push(`${hubCount} hubs are below the minimum of ${design.minHubs}.`);
  const cost = open.reduce((n, id) => n + (cands.get(id)?.cost ?? 0), 0);
  if (design?.budgets?.facility !== undefined && cost > design.budgets.facility + 1e-9) errs.push(`Facility cost ${cost} exceeds the budget ${design.budgets.facility}.`);
  for (const t of base.fleet) {
    const n = c.fleet.filter((a) => a.typeId === t.id).reduce((m, a) => m + a.count, 0);
    if (n !== t.count) errs.push(`Vehicle type ${t.id}: ${n} vehicles assigned, ${t.count} available.`);
  }
  for (const a of c.fleet) if (a.count < 0 || !Number.isInteger(a.count)) errs.push(`Vehicle type ${a.typeId}: invalid count ${a.count}.`);
  for (const a of c.fleet) if (a.home !== null && a.count > 0 && !c.hubs.includes(a.home)) errs.push(`Vehicles of ${a.typeId} are based at ${a.home}, which is not open.`);
  if (c.stock) {
    const total = (id: string): number => Object.values(c.stock ?? {}).reduce((n, row) => n + (row[id] ?? 0), 0);
    const baseTotal = (id: string): number => (base.depotStock?.find((l) => l.itemId === id)?.quantity ?? 0) + (base.hubs ?? []).reduce((n, h) => n + (h.stock.find((l) => l.itemId === id)?.quantity ?? 0), 0);
    for (const it of base.catalogue) {
      const expected = c.stockTotals?.[it.id] ?? baseTotal(it.id);
      if (base.depotStock !== undefined && expected !== baseTotal(it.id)) errs.push(`Item ${it.id}: the scenario holds ${baseTotal(it.id)} units, the configuration claims ${expected}.`);
      if (total(it.id) !== expected) errs.push(`Item ${it.id}: ${total(it.id)} units placed, ${expected} available.`);
    }
    for (const [home, row] of Object.entries(c.stock)) {
      if (home !== base.depot?.id && !c.hubs.includes(home)) errs.push(`Stock is placed at ${home}, which is not open.`);
      const st = cands.get(home)?.storage;
      if (st) {
        const used = base.catalogue.reduce((n, it) => { const q = row[it.id] ?? 0; return { m: n.m + q * it.massKg, v: n.v + q * it.volumeM3, s: n.s + q * it.palletSlots }; }, { m: 0, v: 0, s: 0 });
        if (used.m > st.massKg + 1e-6 || used.v > (st.volumeM3 ?? Infinity) + 1e-6 || used.s > (st.palletSlots ?? Infinity) + 1e-6) errs.push(`Storage limit of ${home} exceeded.`);
      }
    }
    const placed = base.catalogue.reduce((n, it) => n + Object.entries(c.stock ?? {}).filter(([h]) => h !== base.depot?.id).reduce((m, [, row]) => m + (row[it.id] ?? 0) * it.massKg, 0), 0);
    const budget = design?.budgets?.inventory;
    if (budget !== undefined && placed * (design?.prepositionCostPerKg ?? 0) > budget + 1e-9) errs.push('The pre-positioning cost exceeds the inventory budget.');
  }
  return errs;
}
