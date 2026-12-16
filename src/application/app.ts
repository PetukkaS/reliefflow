import { captureRoutes, emptySnapshot, snapshotFor, type RouteSnapshot } from '../domain/comparison';
import { DEFAULT_HORIZON_HOURS, HORIZON_RANGE, validHorizon } from '../domain/measures';
import type { Closure, ConditionKind, LatLon, LegMap, NetworkDesign, Plan, RoadCondition, Scenario, SiteLegs, Uncertainty } from '../domain/model';
import { CONDITION_FACTOR_RANGE, DEFAULT_CONDITION_FACTOR, DEFAULT_PRIORITY, distinctSpeeds, legKey, LIMITS, PlanningError } from '../domain/model';
import { parseScenarioText, planningReadiness, unitRoom, validateScenario, vehicleRoom } from '../domain/validation';
import { createRoadNetworkProvider, type Located, type NetworkCall } from '../infrastructure/road-network';
import { createOsrmProvider, OSRM_PROVIDER_ID } from '../infrastructure/routing';
import { loadLibrary, loadStored, onLibraryChange, saveLibrary, saveStored, type SavedScenario } from '../infrastructure/persistence';
import { EXAMPLES, type ExampleKey } from './examples';
import { browserRoadNetwork, builtInLegs, OPEN_NETWORK, roadChanges, usesBuiltInNetwork } from './network';
import { regionFor } from './regions';
import { newRouteCache, runPlan, type RoutingStats } from './planner';

export type AppEvent = 'structure' | 'values' | 'plan' | 'selection' | 'status' | 'library' | 'horizon';
export type Placing = 'site' | 'depot' | 'hub' | 'closure' | 'condition' | null;
/** Settings of the road-condition tool; each click on a road adds a condition with these. */
export interface ConditionTool { kind: ConditionKind; factor: number }
export interface Message { kind: 'info' | 'error'; text: string }

export interface AppState {
  scenario: Scenario;
  revision: number;
  plan: Plan | null;
  stats: RoutingStats | null;
  busy: { done: number; total: number } | null;
  message: Message | null;
  selectedSiteId: string | null;
  selectedTripId: string | null;
  placing: Placing;
  conditionTool: ConditionTool;
  /** Planning horizon of the service measures (hours). A view setting, not part of the scenario file; not stored. */
  horizonHours: number;
  roadAcknowledged: boolean;
  unavailableAsEstimate: boolean;
  storageOk: boolean;
  /** Saved alternatives (copies; editing the current scenario does not change them). */
  library: SavedScenario[];
  /** Road legs from plans made in this session or stored with saved scenarios. */
  routes: RouteSnapshot;
  /** Built-in road legs on the open network (no closures, no conditions), for sites whose route they changed. */
  detours: Map<string, SiteLegs>;
  /** Which data the last plan's built-in road legs came from; null when it used none. */
  roadData: string | null;
}

const clone = <T>(x: T): T => structuredClone(x);

export function exampleScenario(key: ExampleKey = 'intro'): Scenario {
  const v = validateScenario(clone((EXAMPLES.find((e) => e.key === key) ?? EXAMPLES[0]).data));
  if (!v.ok) throw new PlanningError(`Bundled example is invalid: ${v.errors.join('; ')}`);
  return v.scenario;
}

export function blankScenario(): Scenario {
  const ex = exampleScenario();
  return {
    ...ex, id: 'new-scenario', name: 'New scenario', depot: null, sites: [],
    catalogue: ex.catalogue.map((i) => ({ ...i, priority: DEFAULT_PRIORITY })),
    settings: { routingMode: 'estimate', loadMinutes: 0, unloadMinutes: 0 },
  };
}

/** `id` if unused, else a shortened id with a number; stays within the 64-character id limit. */
function uniqueId(id: string, taken: readonly string[]): string {
  return taken.includes(id) ? freshId(id.slice(0, 56), taken) : id;
}

function freshId(prefix: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  for (let n = 1; n < 10000; n++) {
    const id = `${prefix}-${n}`;
    if (!used.has(id)) return id;
  }
  throw new PlanningError('Could not allocate an id');
}

export function createApp(options: { network?: NetworkCall } = {}) {
  const network = options.network ?? browserRoadNetwork(() => regionFor(state.scenario));
  const stored = loadStored();
  const library = loadLibrary();
  const initial = stored?.ok ? stored.scenario : exampleScenario();
  const state: AppState = {
    scenario: initial, revision: 1, plan: null, stats: null, busy: null, message: null,
    selectedSiteId: null, selectedTripId: null, placing: null, conditionTool: { kind: 'damaged', factor: DEFAULT_CONDITION_FACTOR.damaged }, horizonHours: DEFAULT_HORIZON_HOURS, roadAcknowledged: false, unavailableAsEstimate: false, storageOk: true,
    library: library.entries, detours: new Map(), roadData: null,
    routes: { legs: Object.assign({}, ...library.entries.map((e) => e.routes.legs)) as RouteSnapshot['legs'] },
  };
  if (stored && !stored.ok) state.message = { kind: 'error', text: 'Saved scenario was invalid and was ignored; the example was loaded.' };
  if (library.rejected > 0) state.message = { kind: 'error', text: `${library.rejected} saved scenario(s) could not be read and are not listed. The stored data was not deleted.` };

  const listeners = new Set<(e: AppEvent) => void>();
  const routeCache = newRouteCache();
  let controller: AbortController | null = null;

  const emit = (e: AppEvent): void => { for (const l of [...listeners]) l(e); };
  const say = (kind: Message['kind'], text: string): void => { state.message = { kind, text }; emit('status'); };
  const persist = (): void => {
    const ok = saveStored(state.scenario);
    if (ok !== state.storageOk) {
      state.storageOk = ok;
      if (!ok) say('error', 'Browser storage is unavailable; changes will not survive a reload. Use Export to keep your work.');
    }
  };

  function invalidate(kind: 'structure' | 'values'): void {
    state.revision++;
    if (controller) { controller.abort(); controller = null; state.busy = null; say('info', 'Planning cancelled because the scenario changed.'); }
    persist();
    emit(kind);
    if (state.plan) emit('plan'); // plan is now stale; listeners compare revisions
  }

  /** Returns false (after saying so) when the list could not be written; it is then kept in memory only. */
  const storeLibrary = (entries: SavedScenario[]): boolean => {
    state.library = entries;
    const ok = saveLibrary(entries);
    if (!ok) say('error', 'Saved scenarios could not be written to browser storage; they will be lost on reload. Use Export to keep them.');
    emit('library');
    return ok;
  };
  const entryOf = (id: string): SavedScenario | undefined => state.library.find((e) => e.scenario.id === id);
  const takenIds = (): string[] => state.library.map((e) => e.scenario.id);
  const closuresChanged = (list: Closure[]): void => {
    if (list.length > 0) state.scenario.closures = list;
    else delete state.scenario.closures;
    invalidate('structure');
  };
  const conditionsChanged = (list: RoadCondition[]): void => {
    if (list.length > 0) state.scenario.conditions = list;
    else delete state.scenario.conditions;
    invalidate('structure');
  };
  /** Adds a closure unless the limit is reached; returns whether it was added. */
  const addClosure = (make: (id: string) => Closure): boolean => {
    const list = state.scenario.closures ?? [];
    if (list.length >= LIMITS.closures) { say('error', `At most ${LIMITS.closures} closures are supported.`); return false; }
    closuresChanged([...list, make(freshId('closure', list.map((c) => c.id)))]);
    return true;
  };
  const addEntry = (scenario: Scenario, routes: RouteSnapshot): boolean => {
    if (state.library.length >= LIMITS.savedScenarios) { say('error', `At most ${LIMITS.savedScenarios} scenarios can be saved. Delete one first.`); return false; }
    return storeLibrary([...state.library, { scenario, routes }]);
  };

  /** A fresh scenario must not share its id with a saved one, or saving it would offer to replace that one. */
  const unsavedId = (s: Scenario): Scenario => ({ ...s, id: uniqueId(s.id, takenIds()) });
  onLibraryChange(() => {
    const latest = loadLibrary().entries;
    state.library = latest;
    state.routes = { legs: Object.assign({}, state.routes.legs, ...latest.map((e) => e.routes.legs)) as RouteSnapshot['legs'] };
    emit('library');
  });

  const app = {
    state,
    /** The built-in road network (map drawing and accessibility). */
    network,
    subscribe(fn: (e: AppEvent) => void): () => void { listeners.add(fn); return () => listeners.delete(fn); },
    say,
    clearMessage(): void { state.message = null; emit('status'); },
    /** Call after a UI field changed scenario values in place. */
    edited(kind: 'structure' | 'values' = 'values'): void { invalidate(kind); },
    /** The disruption model belongs to the scenario file but does not change any plan, so no plan becomes stale. */
    setUncertainty(u: Uncertainty | undefined): void { if (u) state.scenario.uncertainty = u; else delete state.scenario.uncertainty; persist(); },
    /** Network design inputs belong to the scenario file but do not change any plan, so no plan becomes stale. */
    setDesign(d: NetworkDesign | undefined): void { if (d) state.scenario.design = d; else delete state.scenario.design; persist(); },
    isStale(): boolean { return state.plan !== null && state.plan.scenarioRevision !== state.revision; },

    select(siteId: string | null, tripId: string | null = null): void { state.selectedSiteId = siteId; state.selectedTripId = tripId; emit('selection'); },
    setPlacing(p: Placing): void { state.placing = p; emit('status'); },

    addSite(loc: LatLon): void {
      const s = state.scenario;
      if (s.sites.length >= LIMITS.sites) return say('error', `At most ${LIMITS.sites} sites are supported.`);
      const id = freshId('site', [...s.sites.map((x) => x.id), ...(s.hubs ?? []).map((x) => x.id)]);
      s.sites.push({ id, name: `Site ${s.sites.length + 1}`, location: roundLoc(loc), demand: [], priority: DEFAULT_PRIORITY });
      state.selectedSiteId = id;
      invalidate('structure');
    },
    moveSite(id: string, loc: LatLon): void {
      const site = state.scenario.sites.find((x) => x.id === id);
      if (site) { site.location = roundLoc(loc); invalidate('values'); }
    },
    deleteSite(id: string): void {
      state.scenario.sites = state.scenario.sites.filter((x) => x.id !== id);
      if (state.selectedSiteId === id) state.selectedSiteId = null;
      closuresChanged((state.scenario.closures ?? []).filter((c) => c.kind !== 'site' || c.siteId !== id));
    },

    /** Closes the road nearest to `point` (no farther than `withinM`). Returns whether one was closed. */
    async closeRoad(point: LatLon, withinM = 100): Promise<boolean> {
      const scenario = state.scenario;
      try {
        const found = await network({ op: 'locate', point, withinM });
        if (scenario !== state.scenario) return false;
        if (!found) { say('error', `No road of the built-in network is close enough. Zoom in and pick a road inside the road data of this scenario (${regionFor(state.scenario).name}).`); return false; }
        const label = `${found.bridge ? 'Bridge' : 'Road'} closure${found.name ? `: ${found.name}` : ''}`.slice(0, 120);
        const added = addClosure((id) => ({ id, name: label, kind: 'road', location: roundLoc(found.point) }));
        if (added) say('info', `${label} added.${scenario.settings.routingMode === 'road' ? ' Press Plan.' : ' It only affects road network routing.'}`);
        return added;
      } catch (e) {
        say('error', `The road network could not be loaded (${e instanceof Error ? e.message : 'error'}).`);
        return false;
      }
    },
    closeConnection(siteId: string): void {
      const site = state.scenario.sites.find((x) => x.id === siteId);
      if (!site || state.scenario.closures?.some((c) => c.kind === 'site' && c.siteId === siteId)) return;
      addClosure((id) => ({ id, name: `Connection closed: ${site.name}`.slice(0, 120), kind: 'site', siteId }));
    },
    /** Replaces all closures (used by the case study). */
    setClosures(list: readonly Closure[]): void { closuresChanged(structuredClone([...list])); },
    removeClosure(id: string): void { closuresChanged((state.scenario.closures ?? []).filter((c) => c.id !== id)); },
    clearClosures(): void { closuresChanged([]); },

    /** Sets the horizon of the service measures; an invalid value is refused with a message. */
    setHorizon(hours: number): void {
      if (!validHorizon(hours)) return say('error', `The horizon must be ${HORIZON_RANGE.min} to ${HORIZON_RANGE.max} hours.`);
      state.horizonHours = hours;
      emit('horizon');
    },
    setConditionTool(patch: Partial<ConditionTool>): void {
      const t = { ...state.conditionTool, ...patch };
      if (patch.kind !== undefined && patch.factor === undefined) t.factor = DEFAULT_CONDITION_FACTOR[t.kind];
      state.conditionTool = { kind: t.kind, factor: clampFactor(t.factor) };
      emit('status');
    },
    /** The road nearest to `point` (within `withinM`), or null with a message. */
    async locateRoad(point: LatLon, withinM = 100): Promise<Located | null> {
      try {
        const found = await network({ op: 'locate', point, withinM });
        if (!found) say('error', `No road of the built-in network is close enough. Zoom in and pick a road inside the road data of this scenario (${regionFor(state.scenario).name}).`);
        return found;
      } catch (e) {
        say('error', `The road network could not be loaded (${e instanceof Error ? e.message : 'error'}).`);
        return null;
      }
    },
    /** Adds a condition with the tool's kind and factor on the located road; `bearingDeg` null = both directions. */
    addCondition(found: Located, bearingDeg: number | null): boolean {
      const list = state.scenario.conditions ?? [];
      if (list.length >= LIMITS.conditions) { say('error', `At most ${LIMITS.conditions} road conditions are supported.`); return false; }
      const { kind, factor } = state.conditionTool;
      const label = `${kind === 'damaged' ? 'Damaged' : 'Congested'}${found.name ? `: ${found.name}` : ' road'}`.slice(0, 120);
      const made: RoadCondition = { id: freshId('condition', list.map((c) => c.id)), name: label, kind, location: roundLoc(found.point), factor, bearingDeg: bearingDeg === null ? null : Math.round(bearingDeg) % 360 };
      conditionsChanged([...list, made]);
      say('info', `${label} added (speed × ${factor}).${state.scenario.settings.routingMode === 'road' ? ' Press Plan.' : ' It only affects road network routing.'}`);
      return true;
    },
    /** Changes the kind or speed factor of a condition. */
    updateCondition(id: string, patch: { kind?: ConditionKind; factor?: number }): void {
      const list = state.scenario.conditions ?? [];
      const old = list.find((c) => c.id === id);
      if (!old) return;
      const kind = patch.kind ?? old.kind;
      const name = patch.kind ? old.name.replace(/^(Damaged|Congested)/, kind === 'damaged' ? 'Damaged' : 'Congested') : old.name;
      conditionsChanged(list.map((c) => (c.id === id ? { ...c, kind, name, factor: patch.factor === undefined ? c.factor : clampFactor(patch.factor) } : c)));
    },
    removeCondition(id: string): void { conditionsChanged((state.scenario.conditions ?? []).filter((c) => c.id !== id)); },
    clearConditions(): void { conditionsChanged([]); },
    /** Replaces all conditions (used by the case study). */
    setConditions(list: readonly RoadCondition[]): void { conditionsChanged(structuredClone([...list])); },
    setDepot(loc: LatLon): void {
      const s = state.scenario;
      s.depot = s.depot ? { ...s.depot, location: roundLoc(loc) } : { id: 'depot-01', name: 'Depot', location: roundLoc(loc) };
      invalidate('structure');
    },
    deleteDepot(): void { state.scenario.depot = null; invalidate('structure'); },

    addHub(loc: LatLon): void {
      const s = state.scenario;
      const hubs = s.hubs ?? [];
      if (hubs.length >= LIMITS.hubs) return say('error', `At most ${LIMITS.hubs} hubs are supported.`);
      const id = freshId('hub', [...hubs.map((x) => x.id), ...s.sites.map((x) => x.id), ...(s.depot ? [s.depot.id] : [])]);
      s.hubs = [...hubs, { id, name: `Hub ${hubs.length + 1}`, location: roundLoc(loc), stock: [] }];
      invalidate('structure');
    },
    moveHub(id: string, loc: LatLon): void {
      const hub = state.scenario.hubs?.find((x) => x.id === id);
      if (hub) { hub.location = roundLoc(loc); invalidate('values'); }
    },
    /** Deleting a hub also clears the vehicle bases and transfers that pointed at it. */
    deleteHub(id: string): void {
      const s = state.scenario;
      const rest = (s.hubs ?? []).filter((x) => x.id !== id);
      if (rest.length > 0) s.hubs = rest; else delete s.hubs;
      for (const v of s.fleet) if (v.home === id) delete v.home;
      const kept = (s.transfers ?? []).filter((t) => t.hubId !== id);
      if (kept.length > 0) s.transfers = kept; else delete s.transfers;
      invalidate('structure');
    },
    addHubStock(hubId: string): void {
      const s = state.scenario;
      const hub = s.hubs?.find((x) => x.id === hubId);
      if (!hub) return;
      const free = s.catalogue.find((i) => !hub.stock.some((l) => l.itemId === i.id));
      if (!free) return say('error', 'Every catalogue item already has a stock line at this hub.');
      hub.stock.push({ itemId: free.id, quantity: 1 });
      invalidate('structure');
    },
    removeHubStock(hubId: string, itemId: string): void {
      const hub = state.scenario.hubs?.find((x) => x.id === hubId);
      if (hub) { hub.stock = hub.stock.filter((l) => l.itemId !== itemId); invalidate('structure'); }
    },
    addTransfer(): void {
      const s = state.scenario;
      const list = s.transfers ?? [];
      if (list.length >= LIMITS.transfers) return say('error', `At most ${LIMITS.transfers} transfers are supported.`);
      const hub = s.hubs?.[0];
      const item = s.catalogue[0];
      if (!hub || !item) return say('error', 'Add a hub and a cargo item before adding a transfer.');
      s.transfers = [...list, { id: freshId('transfer', list.map((t) => t.id)), hubId: hub.id, itemId: item.id, quantity: 1 }];
      invalidate('structure');
    },
    removeTransfer(id: string): void {
      const kept = (state.scenario.transfers ?? []).filter((t) => t.id !== id);
      if (kept.length > 0) state.scenario.transfers = kept; else delete state.scenario.transfers;
      invalidate('structure');
    },

    addItem(): void {
      const s = state.scenario;
      if (s.catalogue.length >= LIMITS.catalogue) return say('error', `At most ${LIMITS.catalogue} catalogue items are supported.`);
      s.catalogue.push({ id: freshId('item', s.catalogue.map((x) => x.id)), name: 'New item', unit: 'unit', massKg: 10, volumeM3: 0.1, palletSlots: 0, priority: DEFAULT_PRIORITY });
      invalidate('structure');
    },
    /** Deletion of an item that sites still request is prevented (R-03). */
    deleteItem(id: string): void {
      const users = [
        ...state.scenario.sites.filter((x) => x.demand.some((d) => d.itemId === id)).map((x) => x.name),
        ...(state.scenario.hubs ?? []).filter((x) => x.stock.some((l) => l.itemId === id)).map((x) => x.name),
        ...(state.scenario.transfers ?? []).filter((t) => t.itemId === id).map((t) => `transfer ${t.id}`),
      ];
      if (users.length > 0) return say('error', `Cannot delete: still requested by ${users.slice(0, 3).join(', ')}${users.length > 3 ? '…' : ''}. Remove those demand, stock or transfer lines first.`);
      state.scenario.catalogue = state.scenario.catalogue.filter((x) => x.id !== id);
      invalidate('structure');
    },
    addVehicle(): void {
      const s = state.scenario;
      if (s.fleet.length >= LIMITS.fleet) return say('error', `At most ${LIMITS.fleet} fleet types are supported.`);
      s.fleet.push({ id: freshId('vehicle', s.fleet.map((x) => x.id)), name: 'New vehicle type', count: Math.min(1, vehicleRoom(s)), payloadKg: 1000, cargoVolumeM3: null, palletSlots: null, averageSpeedKmh: 50, maxSpeedKmh: 80 });
      invalidate('structure');
    },
    deleteVehicle(id: string): void { state.scenario.fleet = state.scenario.fleet.filter((x) => x.id !== id); invalidate('structure'); },
    addDemand(siteId: string): void {
      const site = state.scenario.sites.find((x) => x.id === siteId);
      if (!site) return;
      if (site.demand.length >= LIMITS.demandLines) return say('error', `At most ${LIMITS.demandLines} demand lines per site.`);
      const free = state.scenario.catalogue.find((i) => !site.demand.some((d) => d.itemId === i.id));
      if (!free) return say('error', 'Every catalogue item already has a demand line for this site.');
      site.demand.push({ itemId: free.id, quantity: Math.min(1, unitRoom(state.scenario)) });
      invalidate('structure');
    },
    removeDemand(siteId: string, itemId: string): void {
      const site = state.scenario.sites.find((x) => x.id === siteId);
      if (site) { site.demand = site.demand.filter((d) => d.itemId !== itemId); invalidate('structure'); }
    },

    replaceScenario(s: Scenario): void {
      state.scenario = s; state.selectedSiteId = null; state.selectedTripId = null; state.placing = null; state.plan = null; state.stats = null;
      state.detours = new Map(); state.roadData = null;
      invalidate('structure');
      emit('plan');
    },
    loadExample(key: ExampleKey): void { app.replaceScenario(unsavedId(exampleScenario(key))); say('info', 'Example scenario loaded.'); },
    newScenario(): void { app.replaceScenario(unsavedId(blankScenario())); say('info', 'New scenario started. Add a depot and sites.'); },

    savedEntry: entryOf,
    /** The current scenario as one side of a comparison. */
    currentSide(): SavedScenario { return { scenario: state.scenario, routes: snapshotFor(state.scenario, state.routes) }; },
    /** Saves a copy of the current scenario. 'update' replaces the entry with the same id; 'copy' adds one. */
    saveCurrent(name: string, how: 'update' | 'copy'): void {
      const label = name.trim().slice(0, 120);
      if (!label) return say('error', 'Enter a name for the scenario.');
      const existing = entryOf(state.scenario.id);
      const scenario = clone(state.scenario);
      scenario.name = label;
      const routes = snapshotFor(scenario, state.routes);
      const update = how === 'update' && existing !== undefined;
      if (!update) scenario.id = uniqueId(scenario.id, takenIds());
      // never store something that would be rejected when it is read back
      const check = validateScenario(clone(scenario));
      if (!check.ok) return say('error', `Not saved: ${check.errors.slice(0, 3).join('; ')}`);
      const stored = update
        ? storeLibrary(state.library.map((e) => (e === existing ? { scenario: clone(scenario), routes } : e)))
        : addEntry(clone(scenario), routes);
      if (!stored) return;
      // the editor now refers to the saved entry; planning inputs are unchanged, so a plan stays valid
      state.scenario.id = scenario.id;
      state.scenario.name = label;
      persist();
      emit('structure');
      emit('plan');
      say('info', `Saved “${label}”.`);
    },
    duplicateSaved(id: string): void {
      const source = entryOf(id);
      if (!source) return;
      const copy = clone(source);
      copy.scenario.id = uniqueId(copy.scenario.id, takenIds());
      copy.scenario.name = `${copy.scenario.name.slice(0, 113)} (copy)`;
      if (addEntry(copy.scenario, copy.routes)) say('info', `Created “${copy.scenario.name}”.`);
    },
    deleteSaved(id: string): void { storeLibrary(state.library.filter((e) => e.scenario.id !== id)); },
    /** Loads a copy of a saved scenario into the editor. */
    openSaved(id: string): void {
      const e = entryOf(id);
      if (!e) return;
      state.routes = { legs: { ...state.routes.legs, ...e.routes.legs } };
      app.replaceScenario(clone(e.scenario));
      say('info', `Opened “${e.scenario.name}”. Press Plan to calculate.`);
    },
    /** Adds an imported file to the saved list without replacing the editor. Returns errors on failure. */
    importToLibrary(text: string): string[] | null {
      const r = parseScenarioText(text);
      if (!r.ok) return r.errors;
      r.scenario.id = uniqueId(r.scenario.id, takenIds());
      if (addEntry(r.scenario, emptySnapshot())) say('info', `Added “${r.scenario.name}” to saved scenarios.`);
      return null;
    },
    /** Returns error list on failure; current state is preserved. */
    importText(text: string): string[] | null {
      const r = parseScenarioText(text);
      if (!r.ok) return r.errors;
      app.replaceScenario(r.scenario);
      say('info', `Imported “${r.scenario.name}”. Press Plan to recalculate.`);
      return null;
    },

    cancelPlan(): void {
      if (controller) { controller.abort(); controller = null; state.busy = null; say('info', 'Planning cancelled.'); }
    },
    async plan(): Promise<void> {
      if (state.busy) return;
      const problems = planningReadiness(state.scenario);
      if (problems.length > 0) return say('error', problems.join(' '));
      const builtIn = usesBuiltInNetwork(state.scenario);
      const external = state.scenario.settings.routingMode === 'road' && !builtIn;
      if (external && !state.roadAcknowledged) return say('error', 'Road routing requires acknowledging that coordinates are sent to the routing service.');
      const snapshot = clone(state.scenario);
      const revision = state.revision;
      const ctl = new AbortController();
      controller = ctl;
      state.busy = { done: 0, total: 0 };
      emit('status');
      try {
        const changes = roadChanges(snapshot);
        const outcome = await runPlan(snapshot, revision, {
          provider: builtIn ? createRoadNetworkProvider(network, changes.closures, changes.conditions) : external ? createOsrmProvider() : null,
          cache: routeCache, signal: ctl.signal, unavailableAsEstimate: state.unavailableAsEstimate,
          onProgress: (done, total) => { if (controller !== ctl) return; state.busy = { done, total }; emit('status'); }, // a cancelled plan must not show progress again
        });
        const detours = new Map<string, SiteLegs>();
        let roadData: string | null = null;
        if (builtIn) {
          const meta = await network({ op: 'meta' });
          roadData = `OpenStreetMap extract of ${meta.snapshot.slice(0, 10)}, passenger-car profile`;
          if (changes.closures.length > 0 || changes.conditions.length > 0) {
            const open = await builtInLegs(network, snapshot, OPEN_NETWORK, state.unavailableAsEstimate);
            const speed = distinctSpeeds(snapshot, false)[0];
            if (snapshot.depot && speed !== undefined) {
              for (const [siteId, legs] of changedLegs(open, outcome.legs, snapshot.depot.id, speed)) detours.set(siteId, legs);
            }
          }
          if (changes.closures.length > 0) {
            const unused = (await network({ op: 'closures', closures: changes.closures })).filter((x) => x.lines.length === 0).length;
            if (unused > 0) outcome.stats.notes.push(`${unused} road closure(s) are not near any road of the network and have no effect.`);
          }
          if (changes.conditions.length > 0) {
            const unused = (await network({ op: 'conditions', conditions: changes.conditions })).filter((x) => x.parts.length === 0).length;
            if (unused > 0) outcome.stats.notes.push(`${unused} road condition(s) are not near any road of the network, or point against a one-way road, and have no effect.`);
          }
        } else {
          if (changes.closures.length > 0) outcome.stats.notes.push('Road closures are ignored by straight-line estimates. Choose the road network to apply them.');
          if (changes.conditions.length > 0) outcome.stats.notes.push('Road conditions are ignored by straight-line estimates. Choose the road network to apply them.');
        }
        if (ctl.signal.aborted || revision !== state.revision) return;
        state.plan = outcome.plan; state.stats = outcome.stats; state.selectedTripId = null;
        state.detours = detours; state.roadData = roadData;
        state.routes = captureRoutes(state.routes, snapshot, outcome.legs, new Date().toISOString(), OSRM_PROVIDER_ID);
        state.message = { kind: 'info', text: `Plan ready: ${outcome.plan.trips.length} trips.` };
        emit('plan');
      } catch (e) {
        if (e instanceof DOMException && e.name === 'AbortError') return;
        say('error', e instanceof PlanningError ? `Cannot plan: ${e.message}` : 'Planning failed unexpectedly. See the browser console.');
        if (!(e instanceof PlanningError)) console.error(e);
      } finally {
        if (controller === ctl) { controller = null; state.busy = null; emit('status'); }
      }
    },
  };
  return app;
}

export type App = ReturnType<typeof createApp>;

/** Open-network legs (at one vehicle speed) for the sites whose distance, time or availability differs in `after`. */
function changedLegs(before: LegMap, after: LegMap, originId: string, speedKmh: number): [string, SiteLegs][] {
  const km = (l: SiteLegs['outbound']): number => (l.status === 'unavailable' ? -1 : l.distanceKm);
  const hours = (l: SiteLegs['outbound']): number => (l.status === 'road' ? l.hours ?? 0 : 0);
  const out: [string, SiteLegs][] = [];
  for (const [key, b] of before) {
    const [origin, siteId, speed] = key.split('|');
    if (origin !== originId || Number(speed) !== speedKmh || siteId === undefined) continue;
    const a = after.get(legKey(originId, siteId, speedKmh));
    if (a === undefined) continue;
    const moved = (x: SiteLegs['outbound'], y: SiteLegs['outbound']): boolean => Math.abs(km(x) - km(y)) > 0.05 || Math.abs(hours(x) - hours(y)) > 1 / 360;
    if (moved(a.outbound, b.outbound) || moved(a.inbound, b.inbound)) out.push([siteId, b]);
  }
  return out;
}

const clampFactor = (x: number): number => Math.round(Math.min(CONDITION_FACTOR_RANGE.max, Math.max(CONDITION_FACTOR_RANGE.min, Number.isFinite(x) ? x : DEFAULT_CONDITION_FACTOR.damaged)) * 100) / 100;

function roundLoc(l: LatLon): LatLon {
  const r = (x: number): number => Math.round(x * 1e6) / 1e6;
  return { lat: r(Math.max(-90, Math.min(90, l.lat))), lon: r(Math.max(-180, Math.min(180, l.lon))) };
}
