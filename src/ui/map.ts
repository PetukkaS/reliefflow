import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { App } from '../application/app';
import type { LatLon, RouteLeg, Trip } from '../domain/model';
import type { VehicleState } from '../domain/playback';
import { h, icon } from './dom';
import { arrowOf, compass } from './format';
import { createNetworkLayers, type AccessRequest } from './network-layers';
import type { Located } from '../infrastructure/road-network';

const ll = (p: LatLon): L.LatLngTuple => [p.lat, p.lon];
/** Colour-blind-safe qualitative colours for rounds (Okabe-Ito); the number on the stop pin is the primary cue. */
const ROUND_COLOURS = ['#0072B2', '#D55E00', '#009E73', '#CC79A7', '#E69F00', '#56B4E9', '#8c564b', '#555555'];

/** Plain-DOM tooltip content (Leaflet treats strings as HTML, elements as nodes: use elements for user text). */
const tip = (text: string): HTMLElement => h('span', {}, text);

/** Replaces a site's numbered pin with a labelled service value. */
export interface SiteOverlay { text: string; cls: string; detail: string }

export interface LinkMark { location: LatLon; /** 0 to 1: sets the size. */ weight: number; label: string; tip: string }

export interface DesignMark { location: LatLon; label: string; title: string; kind: 'candidate' | 'selected' | 'baseline' }
export interface MapView {
  setOverlay(overlay: ReadonlyMap<string, SiteOverlay> | null): void;
  /** Circles on road sections (simulated failure frequency or critical-link rank); null clears them. */
  setLinkMarks(marks: readonly LinkMark[] | null): void;
  /** Candidate, selected and baseline facilities of the network optimizer; null clears them. */
  setDesignMarks(marks: readonly DesignMark[] | null): void;
  focus(location: LatLon): void;
  vehicleLayer: L.LayerGroup;
  setVehicles(states: readonly VehicleState[], labels: ReadonlyMap<string, string>): void;
  clearVehicles(): void;
  fit(): void;
  center(): LatLon;
  showAccess(request: AccessRequest | null): void;
}

export function createMap(container: HTMLElement, app: App): MapView {
  const map = L.map(container, { zoomControl: false, attributionControl: true, preferCanvas: false }).setView([60.98, 25.66], 9);
  L.control.zoom({ position: 'bottomright' }).addTo(map);
  const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
  }).addTo(map);
  let tileErrors = 0;
  tiles.on('tileerror', () => {
    if (++tileErrors === 3) app.say('info', 'Map tiles are not loading. Editing, planning and playback still work.');
  });

  const network = createNetworkLayers(map, app);
  const siteLayer = L.layerGroup().addTo(map);
  const routeLayer = L.layerGroup().addTo(map);
  const marksLayer = L.layerGroup().addTo(map);
  const designLayer = L.layerGroup().addTo(map);
  const vehicleLayer = L.layerGroup().addTo(map);
  const vehicleMarkers = new Map<string, L.Marker>();
  let overlay: ReadonlyMap<string, SiteOverlay> | null = null;

  const pinIcon = (kind: 'site' | 'depot' | 'hub', label: string, selected: boolean): L.DivIcon => {
    const el = h('div', { class: `pin pin-${kind}${selected ? ' selected' : ''}` }, kind === 'depot' ? icon('warehouse', 16) : kind === 'hub' ? 'H' : label);
    return L.divIcon({ html: el, className: 'pin-wrap', iconSize: [30, 30], iconAnchor: [15, 15] });
  };

  function drawPins(): void {
    siteLayer.clearLayers();
    const { scenario, selectedSiteId } = app.state;
    scenario.sites.forEach((site, i) => {
      const o = overlay?.get(site.id);
      const selected = site.id === selectedSiteId;
      const pin = o
        ? L.divIcon({ html: h('div', { class: `${o.cls}${selected ? ' selected' : ''}` }, h('b', {}, String(i + 1)), h('span', {}, o.text)), className: 'pin-wrap', iconSize: [84, 28], iconAnchor: [42, 14] })
        : pinIcon('site', String(i + 1), selected);
      const label = o ? `${site.name}: ${o.detail}` : site.name;
      const m = L.marker(ll(site.location), { icon: pin, draggable: !o, keyboard: true, title: label, alt: `Site ${label}` });
      m.bindTooltip(tip(label), { direction: 'top', offset: [0, -14] });
      m.on('click', () => app.select(site.id));
      m.on('dragend', () => { const p = m.getLatLng(); app.moveSite(site.id, { lat: p.lat, lon: p.lng }); });
      siteLayer.addLayer(m);
    });
    for (const hub of scenario.hubs ?? []) {
      const m = L.marker(ll(hub.location), { icon: pinIcon('hub', '', false), draggable: true, keyboard: true, title: `Hub ${hub.name}`, alt: `Hub ${hub.name}`, zIndexOffset: 400 });
      m.bindTooltip(tip(`Hub: ${hub.name}`), { direction: 'top', offset: [0, -14] });
      m.on('dragend', () => { const p = m.getLatLng(); app.moveHub(hub.id, { lat: p.lat, lon: p.lng }); });
      siteLayer.addLayer(m);
    }
    const depot = scenario.depot;
    if (depot) {
      const m = L.marker(ll(depot.location), { icon: pinIcon('depot', '', false), draggable: true, keyboard: true, title: depot.name, alt: `Depot ${depot.name}`, zIndexOffset: 500 });
      m.bindTooltip(tip(`Depot: ${depot.name}`), { direction: 'top', offset: [0, -14] });
      m.on('dragend', () => { const p = m.getLatLng(); app.setDepot({ lat: p.lat, lon: p.lng }); });
      siteLayer.addLayer(m);
    }
  }

  const legStyle = (leg: RouteLeg): L.PolylineOptions => {
    if (leg.status === 'road') return { className: 'route route-road', weight: 4 };
    if (leg.status === 'estimate') return { className: 'route route-estimate', weight: 3, dashArray: '8 7' };
    return { className: 'route route-none', weight: 3, dashArray: '2 8' };
  };
  const legLabel = (leg: RouteLeg, dir: string): string =>
    leg.status === 'road' ? `${dir}: road route, ${leg.distanceKm.toFixed(1)} km${leg.hours === undefined ? '' : `, ${(leg.hours * 60).toFixed(0)} min`}${leg.accessKm === undefined ? '' : `, ${leg.accessKm.toFixed(2)} km between places and road not included`}`
      : leg.status === 'estimate' ? `${dir}: straight-line estimate, ${leg.distanceKm.toFixed(1)} km (${leg.reason})`
      : `${dir}: no road route (${leg.reason})`;

  /** Legs of multi-stop rounds, one line per leg; a selected round is isolated and its stops are numbered. */
  function drawRounds(trips: readonly Trip[], selectedRound: string | null): void {
    const scenario = app.state.scenario;
    const shown = new Set<string>();
    const colour = (id: string): string => ROUND_COLOURS[(Number(id.replace(/\D/g, '')) || 0) % ROUND_COLOURS.length] as string;
    for (const t of trips) {
      const r = t.round;
      if (!r || (selectedRound !== null && r.id !== selectedRound)) continue;
      const legs: [RouteLeg, string, string][] = [[t.outboundLeg, `Stop ${r.index + 1} of ${r.count}`, `${r.fromId}>${t.siteId}`]];
      if (r.index === r.count - 1) legs.push([t.returnLeg, 'Return', `${t.siteId}>home`]);
      for (const [leg, dir, key] of legs) {
        if (leg.status === 'unavailable' || leg.geometry.length < 2) continue;
        const id = `${r.id}|${key}`;
        if (shown.has(id)) continue;
        shown.add(id);
        const line = L.polyline(leg.geometry.map(ll), { ...legStyle(leg), color: colour(r.id), opacity: selectedRound === null ? 0.65 : 0.95, weight: selectedRound === null ? 3 : 5 });
        line.bindTooltip(tip(`${r.id}, ${t.vehicleInstanceId}: ${legLabel(leg, dir)}`), { sticky: true });
        line.on('click', () => app.select(t.siteId, t.id));
        routeLayer.addLayer(line);
      }
      if (selectedRound !== null) {
        const place = scenario.sites.find((x) => x.id === t.siteId);
        if (place) routeLayer.addLayer(L.marker(ll(place.location), { icon: L.divIcon({ html: h('div', { class: 'stop-pin', style: `background:${colour(r.id)}` }, String(r.index + 1)), className: 'pin-wrap', iconSize: [22, 22], iconAnchor: [11, 30] }), interactive: false, keyboard: false, zIndexOffset: 900 }));
      }
    }
  }

  function drawRoutes(): void {
    routeLayer.clearLayers();
    const { plan, scenario, selectedSiteId, selectedTripId } = app.state;
    if (!plan || app.isStale() || !scenario.depot) return;
    const selectedTrip = plan.trips.find((t) => t.id === selectedTripId);
    const focusSite = selectedTrip?.siteId ?? selectedSiteId;
    const first = new Map<string, Trip>();
    for (const t of plan.trips) if (t.round === undefined && !first.has(t.siteId)) first.set(t.siteId, t);
    drawRounds(plan.trips, selectedTrip?.round?.id ?? null);
    for (const [siteId, trip] of first) {
      const dim = focusSite !== null && focusSite !== siteId;
      for (const [leg, dir] of [[trip.outboundLeg, 'Outbound'], [trip.returnLeg, 'Return']] as const) {
        const line = L.polyline(leg.status === 'unavailable' ? [] : leg.geometry.map(ll), { ...legStyle(leg), opacity: dim ? 0.2 : 0.9 });
        line.bindTooltip(tip(legLabel(leg, dir)), { sticky: true });
        line.on('click', () => app.select(siteId));
        routeLayer.addLayer(line);
      }
    }
    for (const u of plan.unallocated.filter((x) => x.reason.startsWith('no road route'))) {
      const site = scenario.sites.find((s) => s.id === u.siteId);
      if (site && scenario.depot) {
        const line = L.polyline([ll(scenario.depot.location), ll(site.location)], { className: 'route route-none', weight: 3, dashArray: '2 8' });
        line.bindTooltip(tip(`No road route to ${site.name}`), { sticky: true });
        routeLayer.addLayer(line);
      }
    }
  }

  function fit(): void {
    const pts: L.LatLngTuple[] = [...app.state.scenario.sites, ...(app.state.scenario.hubs ?? [])].map((s) => ll(s.location));
    if (app.state.scenario.depot) pts.push(ll(app.state.scenario.depot.location));
    if (pts.length === 0) return;
    const wide = container.clientWidth > 1000;
    map.fitBounds(L.latLngBounds(pts), { paddingTopLeft: [wide ? 400 : 40, 90], paddingBottomRight: [wide ? 420 : 40, 110], maxZoom: 13 });
  }

  /** Offers the directions a condition can take on the located road; the tool stays on for the next click. */
  function offerDirections(found: Located): void {
    const { kind, factor } = app.state.conditionTool;
    const add = (bearing: number | null): void => { app.addCondition(found, bearing); map.closePopup(); };
    const way = (bearing: number): HTMLElement =>
      h('button', { type: 'button', class: 'btn', onclick: () => add(bearing) }, `${arrowOf(bearing)} Towards ${compass(bearing)}`);
    const back = (found.bearingDeg + 180) % 360;
    const box = h('div', { class: 'condition-popup' },
      h('strong', {}, found.name || 'Unnamed road'),
      h('p', { class: 'muted small' }, `${found.oneway ? 'One-way' : 'Two-way'} road, normal speed ${found.speedKmh} km/h. Adds ${kind} (speed × ${factor}). Choose the slowed direction:`),
      h('div', { class: 'btn-row' },
        ...(found.oneway ? [way(found.bearingDeg)] : [h('button', { type: 'button', class: 'btn', onclick: () => add(null) }, '↔ Both directions'), way(found.bearingDeg), way(back)])));
    // keep the popup clear of the side panels that float over the map
    const covered = (id: string): number => { const el = document.getElementById(id); return el && el.offsetParent !== null ? el.getBoundingClientRect().width + 16 : 16; };
    L.popup({ closeOnClick: false, autoPan: true, autoPanPaddingTopLeft: L.point(covered('panel-left'), 16), autoPanPaddingBottomRight: L.point(covered('panel-right'), 16) }).setLatLng(ll(found.point)).setContent(box).openOn(map);
  }

  map.on('click', (e: L.LeafletMouseEvent) => {
    const p = { lat: e.latlng.lat, lon: e.latlng.lng };
    if (app.state.placing === 'site') { app.addSite(p); app.setPlacing(null); }
    else if (app.state.placing === 'depot') { app.setDepot(p); app.setPlacing(null); }
    else if (app.state.placing === 'hub') { app.addHub(p); app.setPlacing(null); }
    else if (app.state.placing === 'closure') {
      // allow a dozen pixels of imprecision; the closure is stored on the road itself
      const metresPerPixel = map.distance(e.latlng, map.containerPointToLatLng(e.containerPoint.add([10, 0]))) / 10;
      app.setPlacing(null);
      void app.closeRoad(p, Math.max(100, Math.min(1500, metresPerPixel * 12)));
    } else if (app.state.placing === 'condition') {
      const metresPerPixel = map.distance(e.latlng, map.containerPointToLatLng(e.containerPoint.add([10, 0]))) / 10;
      void app.locateRoad(p, Math.max(100, Math.min(1500, metresPerPixel * 12))).then((found) => { if (found && app.state.placing === 'condition') offerDirections(found); });
    }
  });

  let shown = app.state.scenario;
  app.subscribe((e) => {
    // a replaced scenario (import, open, restore) may be somewhere else entirely
    if (e === 'structure' && app.state.scenario !== shown) { shown = app.state.scenario; fit(); }
    if (e === 'structure' || e === 'values' || e === 'selection') drawPins();
    if (e === 'plan' || e === 'selection' || e === 'structure') drawRoutes();
    if (e !== 'status' && e !== 'library') network.draw();
    if (e === 'status') {
      container.classList.toggle('placing', app.state.placing !== null);
      if (app.state.placing !== 'condition') map.closePopup();
    }
  });

  drawPins();
  fit();
  network.draw();
  const mapView: MapView = {
    vehicleLayer,
    showAccess: (request) => network.showAccess(request),
    setLinkMarks(marks) {
      marksLayer.clearLayers();
      for (const m of marks ?? []) {
        const r = 9 + Math.round(m.weight * 14);
        marksLayer.addLayer(L.marker(ll(m.location), { icon: L.divIcon({ html: h('div', { class: 'link-mark' }, m.label), className: 'pin-wrap', iconSize: [r * 2, r * 2], iconAnchor: [r, r] }), title: m.tip, alt: m.tip, keyboard: false, zIndexOffset: 600 }).bindTooltip(tip(m.tip), { direction: 'top' }));
      }
    },
    setDesignMarks(marks) {
      designLayer.clearLayers();
      for (const d of marks ?? []) {
        const el = h('div', { class: `pin-cand ${d.kind === 'selected' ? 'selected' : d.kind === 'baseline' ? 'base' : ''}`, title: d.title }, d.label);
        designLayer.addLayer(L.marker(ll(d.location), { icon: L.divIcon({ html: el, className: 'pin-wrap', iconSize: [26, 26], iconAnchor: [13, 13] }), title: d.title, keyboard: false, zIndexOffset: d.kind === 'selected' ? 500 : 0 }));
      }
    },
    focus(location) { map.setView(ll(location), Math.max(map.getZoom(), 11)); },
    setOverlay(next) { if (next === null && overlay === null) return; overlay = next; drawPins(); },
    fit,
    center: () => { const c = map.getCenter(); return { lat: c.lat, lon: c.lng }; },
    clearVehicles() { vehicleLayer.clearLayers(); vehicleMarkers.clear(); },
    setVehicles(states, labels) {
      for (const s of states) {
        let m = vehicleMarkers.get(s.id);
        if (!s.position) { if (m) { vehicleLayer.removeLayer(m); vehicleMarkers.delete(s.id); } continue; }
        if (!m) {
          const el = h('div', { class: 'vehicle' }, labels.get(s.id) ?? '');
          m = L.marker(ll(s.position), { icon: L.divIcon({ html: el, className: 'vehicle-wrap', iconSize: [26, 26], iconAnchor: [13, 13] }), interactive: false, keyboard: false, zIndexOffset: 1000 });
          m.addTo(vehicleLayer);
          vehicleMarkers.set(s.id, m);
        }
        m.setLatLng(ll(s.position));
      }
    },
  };
  return mapView;
}
