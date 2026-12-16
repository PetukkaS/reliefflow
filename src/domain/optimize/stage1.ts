import type { AllocationPolicy, RoutingSettings, Scenario, Site } from '../model';
import { DEFAULT_ALLOCATION_POLICY, DEFAULT_ROUTING } from '../model';
import { type Configuration, type FleetAssignment, candidatesOf } from './configuration';
import { allocateFleet, centralizedFleet, fleetConserved, type FleetAllocation, type FleetProblem } from './fleet';
import { solveFacilityLocation, type FacilityObjective, type FacilitySolution } from './facility';
import { inventoryConserved, prepositionInventory, type InventoryProblem, type InventoryStrategy } from './inventory';

/**
 * Stage 1 of the two-stage workflow (SPEC 5.15): cheap approximations that propose configurations. The planner is not
 * run here; stage 2 plans the shortlist with the full planner and ranks it by the service it actually delivers.
 */
export interface TravelData {
  /** Sites in matrix column order, candidates in row order (row 0 is the depot). */
  siteIds: string[]; originIds: string[];
  /** Per vehicle speed (km/h): hours[origin][site], null = no road route. */
  hours: Record<number, (number | null)[][]>; km: Record<number, (number | null)[][]>;
}
export interface DesignOptions {
  objectives: FacilityObjective[];
  /** Total hub counts to try (forced existing ones included); default: from the design's limits. */
  counts?: number[];
  /** Finite stock: total per item is the scenario's finite stock, or `cover` times the demand when the depot is unlimited. Absent = unlimited depot. */
  finite?: { cover: number; strategies: InventoryStrategy[] };
  /** Unlimited depot only: initial hub stock as a share of the demand the hub serves, and whether the rest is resupplied by transfers. */
  legacyHubStockShare?: number; resupply?: boolean[];
  policies: AllocationPolicy[]; routings: RoutingSettings[];
  shortlist: number; seed: number; maxEvaluations: number;
}
export const DEFAULT_DESIGN_OPTIONS: DesignOptions = {
  objectives: ['weighted-time', 'max-time', 'coverage'], policies: ['earliest-completion'], routings: [DEFAULT_ROUTING], shortlist: 6, seed: 1, maxEvaluations: 24, legacyHubStockShare: 0.4, resupply: [false, true],
};
export interface Proposal { config: Configuration; proxyHours: number; proxyShare: number; facility: { objective: FacilityObjective; count: number; exact: boolean; method: string }[] }
export interface Stage1Result { proposals: Proposal[]; facility: { objective: FacilityObjective; count: number; solution: FacilitySolution }[]; notes: string[] }

export const siteMassKg = (s: Scenario, site: Site): number => site.demand.reduce((n, d) => n + d.quantity * (s.catalogue.find((i) => i.id === d.itemId)?.massKg ?? 0), 0);
const refSpeedOf = (s: Scenario): number => {
  const active = s.fleet.filter((v) => v.count > 0);
  return (active.sort((a, b) => b.count * b.payloadKg - a.count * a.payloadKg)[0] ?? s.fleet[0])?.maxSpeedKmh ?? 80;
};
const defaultCounts = (s: Scenario, n: number): number[] => {
  const d = s.design;
  const forced = candidatesOf(s).filter((c) => c.existing && c.suitable).length;
  const lo = Math.max(d?.minHubs ?? 0, forced);
  const hi = Math.min(d?.maxHubs ?? Math.min(6, n), n);
  const all: number[] = [];
  for (let k = lo; k <= hi; k++) all.push(k);
  if (all.length <= 5) return all;
  return [...new Set([0, 1, 2, 3, 4].map((i) => all[Math.round((i * (all.length - 1)) / 4)] as number))];
};

export function generateProposals(s: Scenario, travel: TravelData, o: DesignOptions): Stage1Result {
  const notes: string[] = [];
  const depot = s.depot;
  if (!depot) throw new Error('A depot is required.');
  const cands = candidatesOf(s).filter((c) => c.suitable);
  for (const c of candidatesOf(s)) if (!c.suitable) notes.push(`Candidate ${c.id} is marked unsuitable and was not considered.`);
  const sites = travel.siteIds.map((id) => s.sites.find((x) => x.id === id) as Site);
  const finite = o.finite !== undefined;
  const cover = o.finite?.cover ?? 1;
  const speed = refSpeedOf(s);
  const hoursRef = travel.hours[speed];
  const kmRef = travel.km[speed];
  if (!hoursRef || !kmRef) throw new Error(`No travel times for ${speed} km/h.`);
  // rows: depot first, then suitable candidates (matrix origins are in the same order)
  const rowOf = (id: string): number => travel.originIds.indexOf(id);
  const demandKg = sites.map((x) => siteMassKg(s, x));
  const facilityCands = [{ id: depot.id, cost: 0, capacity: null as number | null, forced: true }, ...cands.map((c) => ({ id: c.id, cost: c.existing ? 0 : c.cost, capacity: finite && c.storage ? c.storage.massKg : null, forced: c.existing }))];
  const rows = facilityCands.map((c) => rowOf(c.id));
  if (rows.some((r) => r < 0)) throw new Error('The travel data lacks a facility.');
  const matrix = { hours: rows.map((r) => hoursRef[r] as (number | null)[]), km: rows.map((r) => kmRef[r] as (number | null)[]) };
  const demands = sites.map((x, j) => ({ id: x.id, weight: (demandKg[j] ?? 0) * cover, priority: x.priority }));
  const counts = (o.counts ?? defaultCounts(s, cands.length)).map((k) => k + 1); // + the depot
  const facility: Stage1Result['facility'] = [];
  const sets = new Map<string, { hubs: string[]; assignment: Record<string, string | null>; origin: Proposal['facility'] }>();
  const hubsOnly = (ids: string[]): string[] => ids.filter((x) => x !== depot.id).sort();
  const addSet = (hubs: string[], assignment: Record<string, string | null>, how: Proposal['facility'][number]): void => {
    const key = hubs.join('|');
    const have = sets.get(key);
    if (have) have.origin.push(how); else sets.set(key, { hubs, assignment, origin: [how] });
  };
  addSet([], Object.fromEntries(sites.map((x) => [x.id, depot.id])), { objective: 'weighted-time', count: 1, exact: true, method: 'centralized: every site is served from the depot' });
  const ds = s.design;
  for (const objective of o.objectives) for (const count of counts) {
    if (count > facilityCands.length) continue;
    const solution = solveFacilityLocation({
      candidates: facilityCands, demands, matrix, objective, count, seed: o.seed,
      ...(ds?.service ? { coverageHours: ds.service.coverageHours, ...(ds.service.maxHours !== undefined ? { maxHours: ds.service.maxHours } : {}) } : {}),
      ...(ds?.service?.requiredShare !== undefined ? { requiredShare: ds.service.requiredShare } : {}),
      ...(ds?.budgets?.facility !== undefined ? { budget: ds.budgets.facility } : {}),
    });
    facility.push({ objective, count: count - 1, solution });
    if (!solution.feasible && solution.selected.length === 0) { notes.push(`${objective} with ${count - 1} hubs: ${solution.notes.join(' ') || 'no feasible selection'}`); continue; }
    addSet(hubsOnly(solution.selected), solution.assignment, { objective, count: count - 1, exact: solution.exact, method: solution.method });
    if (!solution.feasible) notes.push(`${objective} with ${count - 1} hubs does not meet the required service share (${solution.notes.join(' ')}).`);
  }
  const proposals: Proposal[] = [];
  const loadH = s.settings.loadMinutes / 60 + s.settings.unloadMinutes / 60;
  const baseTotals = new Map<string, number>();
  if (finite) {
    for (const it of s.catalogue) {
      const have = s.depotStock !== undefined ? (s.depotStock.find((l) => l.itemId === it.id)?.quantity ?? 0) + (s.hubs ?? []).reduce((n, h) => n + (h.stock.find((l) => l.itemId === it.id)?.quantity ?? 0), 0)
        : Math.ceil(cover * s.sites.reduce((n, x) => n + (x.demand.find((d) => d.itemId === it.id)?.quantity ?? 0), 0));
      baseTotals.set(it.id, have);
    }
  }
  for (const [key, set] of [...sets.entries()].sort(([a2], [b2]) => (a2 < b2 ? -1 : 1))) {
    const homes = [depot.id, ...set.hubs];
    const homeOfSite = (x: Site): string => set.assignment[x.id] ?? depot.id;
    const unassigned = sites.filter((x) => set.assignment[x.id] === null).map((x) => x.id);
    const demandAt = (h: string, itemId: string): number => sites.reduce((n, x) => n + (homeOfSite(x) === h ? (x.demand.find((d) => d.itemId === itemId)?.quantity ?? 0) : 0), 0);
    const meanOneWay = sites.reduce((n, x, j) => n + (demandKg[j] ?? 0) * ((hoursRef[rowOf(homeOfSite(x))] as (number | null)[])[j] ?? 0), 0) / Math.max(1, demandKg.reduce((a2, b2) => a2 + b2, 0));
    const how = set.origin.map((x) => `${x.objective}${x.count > 0 ? `, ${x.count} hubs` : ''} (${x.exact ? 'exact' : 'heuristic'})`).join('; ');

    // stock variants first: a hub can only dispatch what it holds, so the stock decides how much work each home can take
    interface Variant { suffix: string; tag: string; stock?: Record<string, Record<string, number>>; transfers?: Configuration['transfers']; /** Share of the demand served from each home, by stock. */ served: (h: string) => number; share: number; /** Mass the depot's vehicles must also carry to the hubs. */ carryKg: number }
    const variants: Variant[] = [];
    if (finite) {
      for (const strategy of o.finite?.strategies ?? ['proportional']) {
        const problem: InventoryProblem = {
          strategy,
          items: s.catalogue.map((it) => ({ id: it.id, massKg: it.massKg, volumeM3: it.volumeM3, palletSlots: it.palletSlots, priority: it.priority, total: baseTotals.get(it.id) ?? 0 })),
          homes: homes.map((h) => ({
            id: h, central: h === depot.id, storage: h === depot.id ? null : (candidatesOf(s).find((c) => c.id === h)?.storage ?? null),
            demand: Object.fromEntries(s.catalogue.map((it) => [it.id, demandAt(h, it.id)])), ...(h === depot.id ? {} : { minShare: 0.25 }),
          })),
        };
        const r = prepositionInventory(problem);
        if (!r.feasible || !inventoryConserved(problem, r)) { notes.push(`${set.hubs.length} hubs with ${strategy} stock: ${r.notes.join(' ') || 'not feasible'}`); continue; }
        const mass = (h: string): number => s.catalogue.reduce((n, it) => n + Math.min(demandAt(h, it.id), r.stock[h]?.[it.id] ?? 0) * it.massKg, 0);
        const units = (h: string): number => s.catalogue.reduce((n, it) => n + Math.min(demandAt(h, it.id), r.stock[h]?.[it.id] ?? 0), 0);
        const allUnits = Math.max(1, homes.reduce((n, h) => n + s.catalogue.reduce((m, it) => m + demandAt(h, it.id), 0), 0));
        variants.push({ suffix: strategy, tag: `${strategy} stock`, stock: r.stock, served: (h) => (h === depot.id ? 1 : mass(h) / Math.max(1e-9, homeMass(h))), share: homes.reduce((n, h) => n + units(h), 0) / allUnits, carryKg: 0 });
      }
    } else if (set.hubs.length > 0) {
      const share = o.legacyHubStockShare ?? 0.4;
      for (const resupply of o.resupply ?? [false]) {
        const stock: Record<string, Record<string, number>> = {};
        const transfers: NonNullable<Configuration['transfers']> = [];
        for (const h of set.hubs) {
          stock[h] = {};
          for (const it of s.catalogue) {
            const q = demandAt(h, it.id);
            const initial = Math.floor(q * share);
            if (initial > 0) (stock[h] as Record<string, number>)[it.id] = initial;
            if (resupply && q - initial > 0) transfers.push({ hubId: h, itemId: it.id, quantity: q - initial });
          }
        }
        variants.push({ suffix: resupply ? 'resupply' : 'stock', tag: resupply ? `hub stock ${Math.round(100 * share)} % plus resupply` : `hub stock ${Math.round(100 * share)} %`, stock, ...(transfers.length > 0 ? { transfers } : {}), served: (h) => (h === depot.id || resupply ? 1 : share), share: 1, carryKg: transfers.reduce((n, t) => n + t.quantity * (s.catalogue.find((i) => i.id === t.itemId)?.massKg ?? 0), 0) });
      }
    } else variants.push({ suffix: 'depot', tag: 'depot stock', served: () => 1, share: 1, carryKg: 0 });

    function homeMass(h: string): number { return sites.reduce((n, x, j) => n + (homeOfSite(x) === h ? (demandKg[j] ?? 0) : 0), 0); }

    for (const v of variants) {
      // mass each home can move: its own share of the assigned demand; what its stock cannot cover falls back on the depot
      const own = homes.map((h) => (h === depot.id ? 0 : homeMass(h) * v.served(h)));
      const massAt = homes.map((h, k) => (h === depot.id ? homeMass(h) + v.carryKg + homes.reduce((n, g, i) => n + (g === depot.id ? 0 : homeMass(g) - (own[i] ?? 0)), 0) : (own[k] ?? 0)));
      const fleetProblem: FleetProblem = {
        homes: homes.map((id, k) => ({ id, massKg: massAt[k] ?? 0 })),
        types: s.fleet.filter((x) => x.count > 0).map((x) => {
          const hrs = travel.hours[x.maxSpeedKmh] ?? hoursRef;
          const timesAt = (h: string): { w: number; t: number }[] => sites.flatMap((y, j) => { const t = (hrs[rowOf(h)] as (number | null)[])[j] ?? null; return homeOfSite(y) === h && t !== null ? [{ w: demandKg[j] ?? 0, t }] : []; });
          const avg = homes.map((h) => { const m = timesAt(h); const w = m.reduce((n, e) => n + e.w, 0); return m.length === 0 ? 0 : m.reduce((n, e) => n + e.w * e.t, 0) / Math.max(w, 1e-9); });
          const worst = homes.map((h) => Math.max(0, ...timesAt(h).map((e) => e.t)));
          return { id: x.id, count: x.count, payloadKg: x.payloadKg, allowed: homes.map((_, k) => x.maxDriveHours === undefined || (worst[k] ?? 0) <= x.maxDriveHours + 1e-9), tripHours: homes.map((_, k) => loadH + 2 * (avg[k] ?? 0)) };
        }),
      };
      const fleets: { name: string; alloc: FleetAllocation }[] = [];
      try { fleets.push({ name: 'centralized fleet', alloc: centralizedFleet(fleetProblem, depot.id) }); } catch { /* a type cannot be based at the depot: skip this variant */ }
      if (set.hubs.length > 0) { try { fleets.push({ name: 'fleet allocated to hubs', alloc: allocateFleet(fleetProblem) }); } catch (e) { notes.push(`${key || 'depot only'}: ${e instanceof Error ? e.message : 'fleet allocation failed'}`); } }
      for (const f of fleets) {
        if (!fleetConserved(fleetProblem, f.alloc)) throw new Error('Internal error: fleet allocation lost vehicles.');
        const fleet: FleetAssignment[] = fleetProblem.types.flatMap((t) => homes.map((h) => ({ typeId: t.id, home: h === depot.id ? null : h, count: f.alloc.counts[t.id]?.[h] ?? 0 })).filter((a) => a.count > 0));
        const id = `${set.hubs.length === 0 ? 'depot' : set.hubs.join('+')}/${f.name.startsWith('central') ? 'central' : 'alloc'}/${v.suffix}`;
        proposals.push({
          proxyHours: f.alloc.makespanHours + meanOneWay, proxyShare: v.share, facility: set.origin,
          config: {
            hubs: [...candidatesOf(s).filter((c) => c.existing && c.suitable).map((c) => c.id), ...set.hubs.filter((h) => !candidatesOf(s).some((c) => c.id === h && c.existing))].sort(), fleet,
            policy: s.settings.allocationPolicy ?? DEFAULT_ALLOCATION_POLICY, routing: s.settings.routing ?? DEFAULT_ROUTING,
            id, label: `${set.hubs.length === 0 ? 'Depot only' : set.hubs.map((hubId) => (candidatesOf(s).find((c) => c.id === hubId)?.name ?? hubId).split(' | ')[0]).join(' + ')} · ${f.name} · ${v.tag}`, ...(set.hubs.length === 0 ? { reference: true } : {}),
            ...(finite && v.stock ? { stock: v.stock, stockTotals: Object.fromEntries(baseTotals) } : {}), ...(!finite && v.stock ? { hubStock: v.stock } : {}), ...(v.transfers ? { transfers: v.transfers } : {}),
            provenance: `Stage 1: ${how}; ${f.name} (${f.alloc.method}); ${v.tag}${unassigned.length ? `; ${unassigned.length} sites have no road route to a selected facility` : ''}.`,
          },
        });
      }
    }
  }
  proposals.sort((a, b) => b.proxyShare - a.proxyShare || a.proxyHours - b.proxyHours || (a.config.id < b.config.id ? -1 : 1));
  return { proposals, facility, notes };
}
