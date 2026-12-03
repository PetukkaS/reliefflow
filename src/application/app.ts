import { captureRoutes, emptySnapshot, snapshotFor, type RouteSnapshot } from '../domain/comparison';
import type { LatLon, Plan, Scenario } from '../domain/model';
import { DEFAULT_PRIORITY, LIMITS, PlanningError } from '../domain/model';
import { parseScenarioText, planningReadiness, validateScenario } from '../domain/validation';
import { createOsrmProvider, OSRM_PROVIDER_ID, roadRoutingAllowed } from '../infrastructure/routing';
import { loadLibrary, loadStored, onLibraryChange, saveLibrary, saveStored, type SavedScenario } from '../infrastructure/persistence';
import { EXAMPLES, type ExampleKey } from './examples';
import { newRouteCache, runPlan, type RoutingStats } from './planner';

export type AppEvent = 'structure' | 'values' | 'plan' | 'selection' | 'status' | 'library';
export type Placing = 'site' | 'depot' | null;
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
  roadAcknowledged: boolean;
  unavailableAsEstimate: boolean;
  storageOk: boolean;
  /** Saved alternatives (copies; editing the current scenario does not change them). */
  library: SavedScenario[];
  /** Road legs from plans made in this session or stored with saved scenarios. */
  routes: RouteSnapshot;
}

const clone = <T>(x: T): T => structuredClone(x);

export function exampleScenario(key: ExampleKey = 'flood'): Scenario {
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

export function createApp() {
  const stored = loadStored();
  const library = loadLibrary();
  const initial = stored?.ok ? stored.scenario : exampleScenario();
  const state: AppState = {
    scenario: initial, revision: 1, plan: null, stats: null, busy: null, message: null,
    selectedSiteId: null, selectedTripId: null, placing: null, roadAcknowledged: false, unavailableAsEstimate: false, storageOk: true,
    library: library.entries,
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
    subscribe(fn: (e: AppEvent) => void): () => void { listeners.add(fn); return () => listeners.delete(fn); },
    say,
    clearMessage(): void { state.message = null; emit('status'); },
    /** Call after a UI field changed scenario values in place. */
    edited(kind: 'structure' | 'values' = 'values'): void { invalidate(kind); },
    isStale(): boolean { return state.plan !== null && state.plan.scenarioRevision !== state.revision; },

    select(siteId: string | null, tripId: string | null = null): void { state.selectedSiteId = siteId; state.selectedTripId = tripId; emit('selection'); },
    setPlacing(p: Placing): void { state.placing = p; emit('status'); },

    addSite(loc: LatLon): void {
      const s = state.scenario;
      if (s.sites.length >= LIMITS.sites) return say('error', `At most ${LIMITS.sites} sites are supported.`);
      const id = freshId('site', s.sites.map((x) => x.id));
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
      invalidate('structure');
    },
    setDepot(loc: LatLon): void {
      const s = state.scenario;
      s.depot = s.depot ? { ...s.depot, location: roundLoc(loc) } : { id: 'depot-01', name: 'Depot', location: roundLoc(loc) };
      invalidate('structure');
    },
    deleteDepot(): void { state.scenario.depot = null; invalidate('structure'); },

    addItem(): void {
      const s = state.scenario;
      if (s.catalogue.length >= LIMITS.catalogue) return say('error', `At most ${LIMITS.catalogue} catalogue items are supported.`);
      s.catalogue.push({ id: freshId('item', s.catalogue.map((x) => x.id)), name: 'New item', unit: 'unit', massKg: 10, volumeM3: 0.1, palletSlots: 0, priority: DEFAULT_PRIORITY });
      invalidate('structure');
    },
    /** Deletion of an item that sites still request is prevented (R-03). */
    deleteItem(id: string): void {
      const users = state.scenario.sites.filter((x) => x.demand.some((d) => d.itemId === id)).map((x) => x.name);
      if (users.length > 0) return say('error', `Cannot delete: still requested by ${users.slice(0, 3).join(', ')}${users.length > 3 ? '…' : ''}. Remove those demand lines first.`);
      state.scenario.catalogue = state.scenario.catalogue.filter((x) => x.id !== id);
      invalidate('structure');
    },
    addVehicle(): void {
      const s = state.scenario;
      if (s.fleet.length >= LIMITS.fleet) return say('error', `At most ${LIMITS.fleet} fleet types are supported.`);
      s.fleet.push({ id: freshId('vehicle', s.fleet.map((x) => x.id)), name: 'New vehicle type', count: 1, payloadKg: 1000, cargoVolumeM3: null, palletSlots: null, averageSpeedKmh: 50 });
      invalidate('structure');
    },
    deleteVehicle(id: string): void { state.scenario.fleet = state.scenario.fleet.filter((x) => x.id !== id); invalidate('structure'); },
    addDemand(siteId: string): void {
      const site = state.scenario.sites.find((x) => x.id === siteId);
      if (!site) return;
      if (site.demand.length >= LIMITS.demandLines) return say('error', `At most ${LIMITS.demandLines} demand lines per site.`);
      const free = state.scenario.catalogue.find((i) => !site.demand.some((d) => d.itemId === i.id));
      if (!free) return say('error', 'Every catalogue item already has a demand line for this site.');
      site.demand.push({ itemId: free.id, quantity: 1 });
      invalidate('structure');
    },
    removeDemand(siteId: string, itemId: string): void {
      const site = state.scenario.sites.find((x) => x.id === siteId);
      if (site) { site.demand = site.demand.filter((d) => d.itemId !== itemId); invalidate('structure'); }
    },

    replaceScenario(s: Scenario): void {
      state.scenario = s; state.selectedSiteId = null; state.selectedTripId = null; state.placing = null; state.plan = null; state.stats = null;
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
      const wantsRoad = state.scenario.settings.routingMode === 'road';
      const road = wantsRoad && roadRoutingAllowed();
      if (road && !state.roadAcknowledged) return say('error', 'Road routing requires acknowledging that coordinates are sent to the routing service.');
      const snapshot = clone(state.scenario);
      const revision = state.revision;
      const ctl = new AbortController();
      controller = ctl;
      state.busy = { done: 0, total: 0 };
      emit('status');
      try {
        const outcome = await runPlan(snapshot, revision, {
          provider: road ? createOsrmProvider() : null, cache: routeCache, signal: ctl.signal, unavailableAsEstimate: state.unavailableAsEstimate,
          onProgress: (done, total) => { state.busy = { done, total }; emit('status'); },
        });
        if (ctl.signal.aborted || revision !== state.revision) return;
        if (wantsRoad && !road) outcome.stats.notes.push('Live road routing is disabled on this site. All legs are straight-line estimates.');
        state.plan = outcome.plan; state.stats = outcome.stats; state.selectedTripId = null;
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

function roundLoc(l: LatLon): LatLon {
  const r = (x: number): number => Math.round(x * 1e6) / 1e6;
  return { lat: r(Math.max(-90, Math.min(90, l.lat))), lon: r(Math.max(-180, Math.min(180, l.lon))) };
}
