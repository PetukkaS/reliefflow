import type { App } from '../application/app';
import type { Plan, RouteLeg, Scenario } from '../domain/model';
import type { PlaybackFrame, VehicleStatus } from '../domain/playback';
import { clear, h } from './dom';
import { fmtHours, fmtKm, fmtNum, fmtPct } from './format';

const STATUS_TEXT: Record<VehicleStatus, string> = {
  idle: 'Idle at depot (no trips)', waiting: 'Waiting at depot', outbound: 'Driving outbound', delivering: 'Delivering at site',
  returning: 'Returning to depot', finished: 'Finished, at depot', 'no-geometry': 'No geometry for this leg',
};

const legText = (l: RouteLeg): string => (l.status === 'road' ? 'road' : l.status === 'estimate' ? 'estimate (straight line)' : 'unavailable');

export interface ResultsView { updateLive(frame: PlaybackFrame | null): void }

export function createResults(root: HTMLElement, app: App): ResultsView {
  let liveVehicles: Map<string, HTMLElement> = new Map();
  let liveSites: Map<string, HTMLElement> = new Map();

  const name = {
    site: (s: Scenario, id: string): string => s.sites.find((x) => x.id === id)?.name ?? id,
    item: (s: Scenario, id: string): string => s.catalogue.find((x) => x.id === id)?.name ?? id,
  };

  function kpi(label: string, value: string, sub = ''): HTMLElement {
    return h('div', { class: 'kpi' }, h('span', { class: 'kpi-label' }, label), h('strong', {}, value), sub ? h('small', {}, sub) : null);
  }

  function bar(label: string, used: number, cap: number, ratio: number | null, unit: string): HTMLElement {
    return h('div', { class: 'util' },
      h('div', { class: 'util-head' }, h('span', {}, label), h('strong', {}, fmtPct(ratio))),
      h('div', { class: 'meter', role: 'img', 'aria-label': `${label} utilisation ${fmtPct(ratio)}` }, h('i', { style: `width:${Math.min(100, (ratio ?? 0) * 100)}%` })),
      h('small', {}, cap > 0 ? `${fmtNum(used, 1)} of ${fmtNum(cap, 1)} ${unit} across trips` : 'No modelled capacity (N/A)'));
  }

  function table(head: string[], rows: (HTMLElement | string)[][], onRow?: (i: number) => void, activeRow = -1): HTMLElement {
    const tb = h('tbody');
    rows.forEach((r, i) => {
      const tr = h('tr', { class: i === activeRow ? 'active' : '' });
      r.forEach((c, ci) => {
        const td = h('td', {});
        if (ci === 0 && onRow) td.append(h('button', { type: 'button', class: 'link', 'aria-pressed': String(i === activeRow), onclick: () => onRow(i) }, c));
        else td.append(typeof c === 'string' ? document.createTextNode(c) : c);
        tr.append(td);
      });
      tb.append(tr);
    });
    return h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, ...head.map((x) => h('th', { scope: 'col' }, x)))), tb));
  }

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
        kpi('Makespan', fmtHours(m.makespanHours), 'assigned trips only'), kpi('Trips', String(m.tripCount), `${m.roadTrips} road · ${m.estimatedTrips} estimated`),
        kpi('Distance', fmtKm(m.totalDistanceKm), roadNote), kpi('Drive time', fmtHours(m.totalDriveHours), 'sum over trips'),
        kpi('Delivered', `${fmtNum(m.deliveredUnits)} units`, `${fmtNum(m.deliveredMassKg)} kg`), kpi('Unallocated', `${fmtNum(m.unallocatedUnits)} units`, m.unallocatedUnits > 0 ? 'see reasons below' : 'none')));
    if (stats && stats.notes.length > 0) for (const n of stats.notes) wrap.append(h('div', { class: 'notice warn' }, n));
    if (plan.warnings.length) wrap.append(h('ul', { class: 'warnings', 'aria-label': 'Warnings' }, ...plan.warnings.map((w) => h('li', {}, '⚠ ' + w))));
    if (stats) wrap.append(h('p', { class: 'muted small' }, `Routing: ${stats.requests} service request(s), ${stats.cacheHits} cached, ${stats.roadLegs} road leg(s), ${stats.estimateLegs} estimated, ${stats.unavailableLegs} unavailable.${stats.roadLegs > 0 ? ' Road routes: OSRM demo server, data © OpenStreetMap contributors (ODbL).' : ''}`));

    wrap.append(h('h3', {}, 'Utilisation (aggregate)'),
      bar('Mass', m.utilisation.mass.used, m.utilisation.mass.capacity, m.utilisation.mass.ratio, 'kg'),
      bar('Volume', m.utilisation.volume.used, m.utilisation.volume.capacity, m.utilisation.volume.ratio, 'm³'),
      bar('Pallet positions', m.utilisation.slots.used, m.utilisation.slots.capacity, m.utilisation.slots.ratio, 'slots'));

    wrap.append(h('h3', {}, 'Sites'));
    const siteRows = m.sites.map((s) => {
      const live = h('span', { class: 'live' }, '–');
      liveSites.set(s.siteId, live);
      return [name.site(scenario, s.siteId), String(s.requested), `${s.delivered}`, s.unallocated > 0 ? `${s.unallocated} ✕` : '0', live];
    });
    wrap.append(table(['Site', 'Requested', 'Planned', 'Unallocated', 'Playback'], siteRows, (i) => app.select((m.sites[i] as { siteId: string }).siteId),
      m.sites.findIndex((s) => s.siteId === app.state.selectedSiteId)));

    if (plan.unallocated.length) {
      wrap.append(h('h3', {}, 'Unallocated demand'), h('ul', { class: 'warnings' },
        ...plan.unallocated.map((u) => h('li', {}, `${name.site(scenario, u.siteId)}: ${u.quantity} × ${name.item(scenario, u.itemId)} — ${u.reason}`))));
    }

    wrap.append(h('h3', {}, 'Vehicles'));
    const vrows = m.vehicles.map((v) => {
      const live = h('span', { class: 'live' }, '–');
      liveVehicles.set(v.instanceId, live);
      return [v.instanceId, String(v.trips), fmtHours(v.driveHours), v.trips ? fmtHours(v.finishHours) : 'N/A', live];
    });
    wrap.append(table(['Vehicle', 'Trips', 'Drive', 'Finish', 'Playback'], vrows));

    wrap.append(h('h3', {}, 'Trips'));
    const trows = plan.trips.map((t) => [
      t.id, `${t.vehicleInstanceId} → ${name.site(scenario, t.siteId)}`,
      t.load.map((l) => `${l.quantity} × ${name.item(scenario, l.itemId)}`).join(', '),
      `${fmtKm(t.distanceKm)} · ${fmtHours(t.driveHours)}`, `${fmtHours(t.startHours)} – ${fmtHours(t.endHours)}`,
      `out: ${legText(t.outboundLeg)}; back: ${legText(t.returnLeg)}`,
      `${fmtPct(t.capacityUsed.massKg / t.capacityLimit.massKg)} / ${fmtPct(t.capacityLimit.volumeM3 === null ? null : t.capacityUsed.volumeM3 / t.capacityLimit.volumeM3)} / ${t.capacityLimit.slots === null ? 'N/A' : fmtPct(t.capacityLimit.slots === 0 ? null : t.capacityUsed.slots / t.capacityLimit.slots)}`,
    ]);
    wrap.append(table(['Trip', 'Route', 'Load', 'Distance · time', 'Schedule', 'Legs', 'Mass / vol / slots'], trows, (i) => { const t = plan.trips[i]; if (t) app.select(t.siteId, t.id); },
      plan.trips.findIndex((t) => t.id === app.state.selectedTripId)));
    root.append(wrap, explain());
  }

  function explain(): HTMLElement {
    return h('details', { class: 'explain' }, h('summary', {}, 'How planning works and its limits'),
      h('ul', {},
        h('li', {}, 'Heuristic: sites are served in id order, one site per round trip. For each trip a candidate load is built per vehicle type (items sorted by dominant capacity use, whole units, all modelled limits) and the candidate that finishes earliest on that type’s earliest-free vehicle is chosen. It favours early completion; it is not proven optimal.'),
        h('li', {}, 'Capacity is aggregate mass, volume and pallet positions only. It is not proof of dimensional fit, axle loads, stacking, handling or securement.'),
        h('li', {}, 'Time = distance ÷ your entered average speed. Estimate legs are straight lines, not roads, and not a lower bound. No handling time, breaks, traffic or driver limits.'),
        h('li', {}, 'Road routes come from a public car-profile OSRM server; they do not establish truck, bridge or flood-road access. Playback is a visualisation of the plan, not live tracking.'),
        h('li', {}, 'Fictional example data. Not for navigation, dispatch or safety-critical decisions.')));
  }

  app.subscribe((e) => { if (e === 'plan' || e === 'selection' || e === 'structure' || e === 'values') render(); else if (e === 'status') renderBusyOnly(); });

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
