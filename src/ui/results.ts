import type { App } from '../application/app';
import { measuresOf } from '../domain/measures';
import { stockReport } from '../domain/scheduler';
import { isTransfer, type Plan, type RouteLeg, type Scenario } from '../domain/model';
import type { PlaybackFrame, VehicleStatus } from '../domain/playback';
import { clear, h } from './dom';
import { fmtHours, fmtKm, fmtNum, fmtPct } from './format';
import { measuresBlock } from './measures-view';
import { kpi, PRIORITY_TEXT, table, utilisationBar } from './widgets';

const STATUS_TEXT: Record<VehicleStatus, string> = {
  idle: 'Idle at depot (no trips)', waiting: 'Waiting at depot', loading: 'Loading at depot', outbound: 'Driving outbound', delivering: 'Unloading at site',
  returning: 'Returning to depot', finished: 'Finished, at depot', 'no-geometry': 'No geometry for this leg',
};

const legText = (l: RouteLeg): string => (l.status === 'road' ? (l.source === 'graph' ? 'road network' : 'road (OSRM)') : l.status === 'estimate' ? 'estimate (straight line)' : 'unavailable');

export interface ResultsView { updateLive(frame: PlaybackFrame | null): void }

export function createResults(root: HTMLElement, app: App): ResultsView {
  let liveVehicles: Map<string, HTMLElement> = new Map();
  let liveSites: Map<string, HTMLElement> = new Map();

  const name = {
    site: (s: Scenario, id: string): string => s.sites.find((x) => x.id === id)?.name ?? s.hubs?.find((x) => x.id === id)?.name ?? (s.depot?.id === id ? s.depot.name : id),
    item: (s: Scenario, id: string): string => s.catalogue.find((x) => x.id === id)?.name ?? id,
  };

  function render(): void {
    clear(root);
    liveVehicles = new Map(); liveSites = new Map();
    const { plan, scenario, busy, stats } = app.state;
    root.append(h('h2', { class: 'panel-title' }, 'Plan results'));
    if (busy) {
      root.append(h('div', { class: 'notice' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), `Resolving routes… ${busy.done}/${busy.total || '?'}`));
    }
    if (!plan) {
      root.append(h('div', { class: 'empty' }, h('p', {}, 'No plan yet.'), h('p', { class: 'muted' }, 'Edit the example if you like, then press Plan. The default estimate-only mode makes no routing requests.')), explain());
      return;
    }
    const stale = app.isStale();
    if (stale) root.append(h('div', { class: 'notice warn', role: 'status' }, 'Out of date: the scenario changed after this plan was calculated. Press Plan to update. Playback is disabled.'));
    const m = plan.metrics;
    const roadNote = m.estimatedTrips > 0 ? `${m.estimatedTrips} trip(s) estimated` : 'all road routes';
    const wrap = h('div', { class: stale ? 'stale' : '' });
    wrap.append(
      h('div', { class: 'kpis' },
        kpi('Fleet completion', fmtHours(m.makespanHours), 'last vehicle back'),
        kpi('Final delivery', m.finalDeliveryHours === null ? 'none' : fmtHours(m.finalDeliveryHours), m.unallocatedUnits > 0 ? 'assigned trips only' : 'last unload done'),
        kpi('Trips', String(m.tripCount), `${m.roadTrips} road · ${m.estimatedTrips} estimated`),
        kpi('Distance', fmtKm(m.totalDistanceKm), roadNote),
        kpi('Drive time', fmtHours(m.totalDriveHours), 'sum over trips'),
        kpi('Operating time', fmtHours(m.totalOperatingHours), `incl. ${fmtHours(m.totalHandlingHours)} handling`),
        kpi('Delivered', `${fmtNum(m.deliveredUnits)} units`, `${fmtNum(m.deliveredMassKg)} kg`),
        kpi('Unallocated', `${fmtNum(m.unallocatedUnits)} units`, m.unallocatedUnits > 0 ? 'see reasons below' : 'none')));
    if (!stale) wrap.append(measuresBlock(app, measuresOf(scenario, plan, app.state.horizonHours), (id) => name.site(scenario, id)));
    if (stats && stats.notes.length > 0) for (const n of stats.notes) wrap.append(h('div', { class: 'notice warn' }, n));
    if (plan.warnings.length) wrap.append(h('ul', { class: 'warnings', 'aria-label': 'Warnings' }, ...plan.warnings.map((w) => h('li', {}, '⚠ ' + w))));
    if (stats) {
      const legs = `${stats.roadLegs} road leg(s), ${stats.estimateLegs} estimated, ${stats.unavailableLegs} unavailable.`;
      wrap.append(h('p', { class: 'muted small' }, app.state.roadData
        ? `Routing: built-in road network, no requests; ${legs} ${app.state.roadData}, data © OpenStreetMap contributors (ODbL). Not truck routing.`
        : `Routing: ${stats.requests} service request(s), ${stats.cacheHits} cached, ${legs}${stats.roadLegs > 0 ? ' Road routes: OSRM demo server, data © OpenStreetMap contributors (ODbL).' : ''}`));
    }
    if (app.state.detours.size > 0) wrap.append(h('h3', {}, 'Routes changed by closures or road conditions'), detourTable(scenario, plan));

    wrap.append(h('h3', {}, 'Utilisation (aggregate)'),
      utilisationBar('Mass', m.utilisation.mass, 'kg'),
      utilisationBar('Volume', m.utilisation.volume, 'm³'),
      utilisationBar('Pallet positions', m.utilisation.slots, 'slots'));

    wrap.append(h('h3', {}, 'Sites'));
    const siteRows = m.sites.map((s) => {
      const live = h('span', { class: 'live' }, '–');
      liveSites.set(s.siteId, live);
      const priority = scenario.sites.find((x) => x.id === s.siteId)?.priority ?? 2;
      return [name.site(scenario, s.siteId), PRIORITY_TEXT[priority], String(s.requested), `${s.delivered}`, s.unallocated > 0 ? `${s.unallocated} ✕` : '0', live];
    });
    wrap.append(table(['Site', 'Priority', 'Requested', 'Planned', 'Unallocated', 'Playback'], siteRows, (i) => app.select((m.sites[i] as { siteId: string }).siteId),
      m.sites.findIndex((s) => s.siteId === app.state.selectedSiteId)));

    const stock = stockReport(scenario, plan);
    if (stock.length > 0) {
      wrap.append(h('h3', {}, 'Hub stock'), table(['Hub', 'Item', 'At start', 'Received', 'Loaded out', 'Left'],
        stock.map((x) => [name.site(scenario, x.hubId), name.item(scenario, x.itemId), String(x.initial), String(x.received), String(x.dispatched), String(x.remaining)])),
        h('p', { class: 'muted small' }, 'Cargo unloaded at a hub is stock, not final delivery. Stock is never negative: a hub load starts only after enough has been unloaded there.'));
    }
    if (plan.unallocated.length) {
      wrap.append(h('h3', {}, 'Unallocated demand'), h('ul', { class: 'warnings' },
        ...plan.unallocated.map((u) => h('li', {}, `${name.site(scenario, u.siteId)}: ${u.quantity} × ${name.item(scenario, u.itemId)} — ${u.reason}`))));
    }

    wrap.append(h('h3', {}, 'Vehicles'));
    const vrows = m.vehicles.map((v) => {
      const live = h('span', { class: 'live' }, '–');
      liveVehicles.set(v.instanceId, live);
      return [v.instanceId, String(v.trips), fmtHours(v.driveHours), fmtHours(v.handlingHours), v.trips ? fmtHours(v.finishHours) : 'N/A', live];
    });
    wrap.append(table(['Vehicle', 'Trips', 'Drive', 'Handling', 'Back at depot', 'Playback'], vrows));

    wrap.append(h('h3', {}, 'Trips'));
    wrap.append(...roundsSection(scenario, plan));
    const why = (t: Plan['trips'][number]): HTMLElement | string => {
      const a = t.allocation;
      if (!a) return '';
      return h('details', {}, h('summary', {}, `${a.source}: ${a.reason}`),
        a.alternatives.length ? h('ul', {}, ...a.alternatives.map((x) => h('li', {}, `${x.source}: ${x.reason}`))) : h('small', {}, 'No other source was possible.'));
    };
    const trows = plan.trips.map((t) => [
      t.id, `${t.round ? `${t.round.id} stop ${t.round.index + 1}/${t.round.count}, ` : ''}${t.vehicleInstanceId}: ${name.site(scenario, t.originId ?? scenario.depot?.id ?? '')} → ${name.site(scenario, t.siteId)}${isTransfer(t) ? ' (transfer, not final delivery)' : ''}`,
      t.load.map((l) => `${l.quantity} × ${name.item(scenario, l.itemId)}`).join(', '),
      `${fmtKm(t.distanceKm)} · ${fmtHours(t.driveHours)}`, `load ${fmtHours(t.startHours)}, ${isTransfer(t) ? 'unloaded at hub' : 'delivered'} ${fmtHours(t.phases.unload.endHours)}, back ${fmtHours(t.endHours)}`,
      `out: ${legText(t.outboundLeg)}; back: ${legText(t.returnLeg)}`,
      `${fmtPct(t.capacityUsed.massKg / t.capacityLimit.massKg)} / ${fmtPct(t.capacityLimit.volumeM3 === null ? null : t.capacityUsed.volumeM3 / t.capacityLimit.volumeM3)} / ${t.capacityLimit.slots === null ? 'N/A' : fmtPct(t.capacityLimit.slots === 0 ? null : t.capacityUsed.slots / t.capacityLimit.slots)}`,
      why(t),
    ]);
    wrap.append(table(['Trip', 'Route', 'Load', 'Distance · time', 'Schedule', 'Legs', 'Mass / vol / slots', 'Why this source'], trows, (i) => { const t = plan.trips[i]; if (t) app.select(t.siteId, t.id); },
      plan.trips.findIndex((t) => t.id === app.state.selectedTripId)));
    root.append(wrap, explain());
  }

  /** Inspection of multi-stop rounds: stops, delivered quantities and the load still on board after each stop. */
  function roundsSection(scenario: Scenario, plan: Plan): HTMLElement[] {
    const groups = new Map<string, Plan['trips']>();
    for (const t of plan.trips) if (t.round) groups.set(t.round.id, [...(groups.get(t.round.id) ?? []), t]);
    if (groups.size === 0) return [];
    const items = new Map(scenario.catalogue.map((i) => [i.id, i]));
    const mass = (lines: readonly { itemId: string; quantity: number }[]): number => lines.reduce((n, l) => n + l.quantity * (items.get(l.itemId)?.massKg ?? 0), 0);
    const rows = [...groups.values()].map((g) => {
      const first = g[0] as Plan['trips'][number];
      const last = g[g.length - 1] as Plan['trips'][number];
      const onboardAfter = g.map((t) => mass(t.round?.onboard ?? []) - mass(t.load));
      const km = g.reduce((n, t) => n + t.distanceKm, 0);
      return [first.round?.id ?? '', first.vehicleInstanceId, name.site(scenario, first.originId ?? scenario.depot?.id ?? ''),
        g.map((t, i) => `${i + 1}. ${name.site(scenario, t.siteId)}`).join(' → '),
        g.map((t) => `${fmtNum(mass(t.load))} kg`).join(' · '), onboardAfter.map((m) => `${fmtNum(m)} kg`).join(' · '),
        `${fmtKm(km)} · ${fmtHours(last.endHours - first.startHours)}`, fmtPct(mass(first.round?.onboard ?? []) / first.capacityLimit.massKg)];
    });
    return [h('h3', {}, `Delivery rounds (${rows.length})`),
      h('p', { class: 'muted small rounds-note' }, 'A vehicle loads once, serves the stops in order and returns. Cargo delivered at a stop no longer occupies capacity on later legs. Select a round to isolate it on the map.'),
      table(['Round', 'Vehicle', 'From', 'Stops', 'Delivered per stop', 'On board after each stop', 'Distance · time', 'Load at start (mass)'], rows, (i) => { const g = [...groups.values()][i]; const t = g?.[0]; if (t) app.select(t.siteId, t.id); },
        [...groups.values()].findIndex((g) => g.some((t) => t.id === app.state.selectedTripId))),
      ...(plan.improvement ? [h('p', { class: 'muted small' }, plan.improvement.passes < 0 ? 'Local search found moves but the replanned schedule was no better, so it was discarded.' : `Local search: ${plan.improvement.twoOpt} 2-opt, ${plan.improvement.relocate} relocation, ${plan.improvement.exchange} exchange, ${plan.improvement.interRelocate} inter-round relocation, ${plan.improvement.interExchange} inter-round exchange moves.`)] : [])];
  }

  function detourTable(scenario: Scenario, plan: Plan): HTMLElement {
    const km = (legs: RouteLeg[]): string => (legs.some((l) => l.status === 'unavailable') ? 'unreachable' : fmtKm(legs.reduce((n, l) => n + (l.status === 'unavailable' ? 0 : l.distanceKm), 0)));
    return table(['Site (round trip)', 'Open', 'Closed'], [...app.state.detours].map(([siteId, before]) => {
      const trip = plan.trips.find((t) => t.siteId === siteId);
      return [name.site(scenario, siteId), km([before.outbound, before.inbound]), trip ? km([trip.outboundLeg, trip.returnLeg]) : 'unreachable'];
    }));
  }

  function explain(): HTMLElement {
    return h('details', { class: 'explain' }, h('summary', {}, 'How planning works and its limits'),
      h('ul', {},
        h('li', {}, 'Heuristic: trips are assigned one at a time, one site per round trip. The next site is the one with the highest site priority, then the most urgent cargo still waiting, then id. A candidate load is built per vehicle type (higher item priority first, then dominant capacity use, whole units, all modelled limits); among loads carrying the most urgent item level, the vehicle that is back earliest is chosen.'),
        h('li', {}, 'Hubs: transfers to hubs are scheduled first. A site is served by the source with the shortest one-way drive among those with a vehicle that can reach it within its drive-time limit and stock for the load (the depot has unlimited stock); waiting for stock or a vehicle is not part of that choice. A hub load waits until enough stock has been unloaded.'),
        h('li', {}, 'Priorities set the order in which trips are assigned, not a guarantee: a lower-priority delivery can still finish first on a nearer site or a free vehicle. The result is not proven optimal.'),
        h('li', {}, 'Capacity is aggregate mass, volume and pallet positions only. It is not proof of dimensional fit, axle loads, stacking, handling or securement.'),
        h('li', {}, 'Time on the road network = the sum over road sections of length ÷ (the section\'s speed, capped at the vehicle\'s maximum speed, times any road condition factor); the quickest route is used. Time on straight-line estimates and the external routing server = distance ÷ the entered average speed. Estimate legs are straight lines, not roads, and not a lower bound. Loading and unloading take the configured time once per trip; cargo counts as delivered when unloading ends. Depot loading bays are unlimited. No breaks, traffic or driver limits.'),
        h('li', {}, 'Road network routes are calculated in your browser on a passenger-car extract of OpenStreetMap (Southeast Finland): the quickest car route on road speeds (limits where tagged, otherwise class defaults), capped at the vehicle\'s maximum speed. No vehicle size or weight limits, turn restrictions or traffic; this is not heavy-vehicle routing and does not establish truck, bridge or road access. The gap between a place and its nearest road is not counted. Playback is a visualisation of the plan, not live tracking.'),
        h('li', {}, 'Fictional example data. Not for navigation, dispatch or safety-critical decisions.')));
  }

  app.subscribe((e) => { if (e === 'plan' || e === 'selection' || e === 'structure' || e === 'values' || e === 'horizon') render(); else if (e === 'status') renderBusyOnly(); });

  let wasBusy = false;
  function renderBusyOnly(): void {
    const busy = app.state.busy !== null;
    if (busy || wasBusy) render();
    wasBusy = busy;
  }

  render();
  return {
    updateLive(frame) {
      if (!frame) { for (const el of [...liveVehicles.values(), ...liveSites.values()]) el.textContent = '–'; return; }
      for (const v of frame.vehicles) { const el = liveVehicles.get(v.id); if (el) el.textContent = STATUS_TEXT[v.status] + (v.siteId ? ` (${name.site(app.state.scenario, v.siteId)})` : ''); }
      for (const [id, el] of liveSites) el.textContent = String(frame.deliveredBySite.get(id) ?? 0);
    },
  };
}

export type { Plan };
