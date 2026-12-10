import L from 'leaflet';
import type { App } from '../application/app';
import { TIME_BIN_HOURS } from '../domain/analysis';
import type { LatLon } from '../domain/model';
import { h } from './dom';

const ll = (p: LatLon): L.LatLngTuple => [p.lat, p.lon];
const tip = (text: string): HTMLElement => h('span', {}, text);

/** Drive-time classes (<= 1, 2, 4, 8 h, longer); colour is backed by the legend text and, for unreachable, dashes. */
export const ACCESS_COLORS = ['#1a8a4a', '#6aa312', '#c98700', '#e0561c', '#8b2fa0'] as const;
export const ACCESS_LABELS = TIME_BIN_HOURS.map((limit, i) => (i === 0 ? `up to ${limit} h` : `${TIME_BIN_HOURS[i - 1]}–${limit} h`)).concat(`over ${TIME_BIN_HOURS[TIME_BIN_HOURS.length - 1]} h`);
export const ACCESS_UNREACHABLE = '#d0021b';
export const ACCESS_SLOWER = '#ff2bd6';
/** A drive counts as longer because of closures from this difference. */
const LONGER_KM = 1;

export interface AccessRequest { speedKmh: number }

/** Key to the road drive-time colours; shown wherever they are switched on. */
export function accessLegend(): HTMLElement {
  const entry = (color: string, label: string): HTMLElement => h('li', {}, h('i', { class: 'swatch', style: `background:${color}`, 'aria-hidden': 'true' }), label);
  return h('ul', { class: 'legend', 'aria-label': 'Drive time legend' }, ...ACCESS_LABELS.map((l, i) => entry(ACCESS_COLORS[i] as string, l)),
    entry(ACCESS_UNREACHABLE, 'dashed: closed or unreachable'), entry(ACCESS_SLOWER, 'halo: longer drive because of closures'));
}

/**
 * Closures, original routes of rerouted sites and the accessibility view. Road data is requested only
 * when there is something to draw; a failure is reported and leaves the rest of the map working.
 */
export function createNetworkLayers(map: L.Map, app: App): { showAccess(request: AccessRequest | null): void; draw(): void } {
  const canvas = L.canvas({ padding: 0.3 });
  const access = L.layerGroup().addTo(map);
  const closures = L.layerGroup().addTo(map);
  const detours = L.layerGroup().addTo(map);
  let wanted: AccessRequest | null = null;
  let shapes: Promise<LatLon[][]> | null = null;
  let generation = 0;
  let accessKey = '';
  let closureKey = '';

  const failed = (e: unknown): void => app.say('error', `The road network could not be loaded (${e instanceof Error ? e.message : 'error'}).`);
  const roadPoints = (): LatLon[] => (app.state.scenario.closures ?? []).flatMap((c) => (c.kind === 'road' ? [c.location] : []));

  async function drawClosures(): Promise<void> {
    const { scenario } = app.state;
    const key = JSON.stringify([scenario.closures ?? [], scenario.depot?.location, scenario.sites.map((s) => [s.id, s.location])]);
    if (key === closureKey) return;
    closureKey = key;
    closures.clearLayers();
    for (const c of scenario.closures ?? []) {
      if (c.kind === 'site') {
        const site = scenario.sites.find((s) => s.id === c.siteId);
        if (site && scenario.depot) closures.addLayer(L.polyline([ll(scenario.depot.location), ll(site.location)], { className: 'closure-link', weight: 3, dashArray: '3 9' }).bindTooltip(tip(`${c.name} (not a road)`), { sticky: true }));
        continue;
      }
      const el = h('div', { class: 'closure-pin' }, '✕');
      closures.addLayer(L.marker(ll(c.location), { icon: L.divIcon({ html: el, className: 'pin-wrap', iconSize: [22, 22], iconAnchor: [11, 11] }), title: c.name, alt: c.name, keyboard: true, zIndexOffset: 800 })
        .bindTooltip(tip(c.name), { direction: 'top', offset: [0, -10] }));
    }
    const points = roadPoints();
    if (points.length === 0) return;
    try {
      const found = await app.network({ op: 'closures', closures: points });
      if (key !== closureKey) return;
      for (const f of found) for (const line of f.lines) closures.addLayer(L.polyline(line.map(ll), { className: 'closure-road', weight: 8, interactive: false }));
    } catch (e) {
      closureKey = '';
      failed(e);
    }
  }

  function drawDetours(): void {
    detours.clearLayers();
    const { plan, selectedSiteId } = app.state;
    if (!plan || app.isStale()) return;
    for (const [siteId, legs] of app.state.detours) {
      const dim = selectedSiteId !== null && selectedSiteId !== siteId;
      for (const leg of [legs.outbound, legs.inbound]) {
        if (leg.status === 'unavailable') continue;
        detours.addLayer(L.polyline(leg.geometry.map(ll), { className: 'route route-original', weight: 3, dashArray: '2 7', opacity: dim ? 0.2 : 0.9 })
          .bindTooltip(tip(`Route without the road closures, ${leg.distanceKm.toFixed(1)} km`), { sticky: true }));
      }
    }
  }

  function rings(from: LatLon, speedKmh: number): void {
    for (const hours of TIME_BIN_HOURS.slice(0, 3)) {
      access.addLayer(L.circle(ll(from), { radius: speedKmh * hours * 1000, className: 'access-ring', fill: false, weight: 2, dashArray: '6 8' })
        .bindTooltip(tip(`${hours} h at ${speedKmh} km/h in a straight line (estimate, not roads)`), { sticky: true }));
    }
  }

  async function drawAccess(): Promise<void> {
    const { scenario } = app.state;
    const depot = scenario.depot;
    const road = scenario.settings.routingMode === 'road';
    const key = JSON.stringify([wanted, road, depot?.location, roadPoints()]);
    if (key === accessKey) return;
    accessKey = key;
    const mine = ++generation;
    access.clearLayers();
    if (!wanted || !depot) return;
    if (!road) return rings(depot.location, wanted.speedKmh);
    try {
      shapes ??= app.network({ op: 'shapes' }).catch((e: unknown) => { shapes = null; throw e; });
      const points = roadPoints();
      const [lines, now, before] = await Promise.all([
        shapes,
        app.network({ op: 'access', from: depot.location, closures: points }),
        points.length > 0 ? app.network({ op: 'access', from: depot.location, closures: [] }) : Promise.resolve(null),
      ]);
      if (mine !== generation) return;
      if (!now) return app.say('error', 'The depot is not near a road of the built-in network, so no drive times can be shown.');
      const classes: L.LatLngTuple[][][] = ACCESS_COLORS.map(() => []);
      const unreachable: L.LatLngTuple[][] = [];
      const longer: L.LatLngTuple[][] = [];
      lines.forEach((line, i) => {
        const km = now.km[i];
        const was = before?.km[i];
        if (km === null || km === undefined) { unreachable.push(line.map(ll)); return; }
        const hours = km / (wanted as AccessRequest).speedKmh;
        const bin = TIME_BIN_HOURS.findIndex((limit) => hours <= limit);
        const points_ = line.map(ll);
        classes[bin < 0 ? TIME_BIN_HOURS.length : bin]?.push(points_);
        if (was !== null && was !== undefined && km - was > LONGER_KM) longer.push(points_);
      });
      const add = (set: L.LatLngTuple[][], options: L.PolylineOptions): void => { if (set.length > 0) access.addLayer(L.polyline(set, { renderer: canvas, interactive: false, ...options })); };
      add(longer, { color: ACCESS_SLOWER, weight: 6, opacity: 0.55 });
      classes.forEach((set, i) => add(set, { color: ACCESS_COLORS[i] as string, weight: 2, opacity: 0.85 }));
      add(unreachable, { color: ACCESS_UNREACHABLE, weight: 2.5, dashArray: '2 5' });
    } catch (e) {
      accessKey = '';
      failed(e);
    }
  }

  return {
    showAccess(request) { wanted = request; void drawAccess(); },
    draw() { void drawClosures(); drawDetours(); void drawAccess(); },
  };
}
