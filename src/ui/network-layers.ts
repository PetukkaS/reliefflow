import L from 'leaflet';
import type { App } from '../application/app';
import { TIME_BIN_HOURS } from '../domain/analysis';
import { accessOrigins, earliest } from '../application/access';
import { roadChanges } from '../application/network';
import type { LatLon, RoadCondition } from '../domain/model';
import { h } from './dom';
import type { AccessField } from '../infrastructure/road-network';
import { conditionText } from './format';

const ll = (p: LatLon): L.LatLngTuple => [p.lat, p.lon];
const tip = (text: string): HTMLElement => h('span', {}, text);

/** Drive-time classes (<= 1, 2, 4, 8 h, longer); colour is backed by the legend text and, for unreachable, dashes. */
export const ACCESS_COLORS = ['#1a8a4a', '#6aa312', '#c98700', '#e0561c', '#8b2fa0'] as const;
export const ACCESS_LABELS = TIME_BIN_HOURS.map((limit, i) => (i === 0 ? `up to ${limit} h` : `${TIME_BIN_HOURS[i - 1]}–${limit} h`)).concat(`over ${TIME_BIN_HOURS[TIME_BIN_HOURS.length - 1]} h`);
export const ACCESS_UNREACHABLE = '#d0021b';
export const ACCESS_SLOWER = '#ff2bd6';
/** A drive counts as longer because of closures or conditions from this difference (3 minutes). */
const LONGER_HOURS = 0.05;

/** Colour is never the only cue: damaged roads are dashed, congested ones dotted, and arrows give the direction. */
export const CONDITION_STYLE = {
  damaged: { color: '#c2410c', dashArray: '12 8', label: 'damaged (dashed)' },
  congested: { color: '#7e22ce', dashArray: '1 9', label: 'congested (dotted)' },
} as const;

/** Heading in degrees of the line at `fraction` of its length (rough: planar bearing of the segment there). */
function lineAt(line: readonly LatLon[], fraction: number): { point: LatLon; bearing: number } {
  const lengths = line.slice(1).map((p, i) => Math.hypot((p.lat - (line[i] as LatLon).lat) * 111.2, (p.lon - (line[i] as LatLon).lon) * 111.2 * Math.cos((p.lat * Math.PI) / 180)));
  const total = lengths.reduce((a, b) => a + b, 0);
  let want = total * fraction;
  let i = 0;
  while (i < lengths.length - 1 && want > (lengths[i] as number)) { want -= lengths[i] as number; i++; }
  const a = line[i] as LatLon;
  const b = line[i + 1] as LatLon;
  const t = (lengths[i] as number) > 0 ? want / (lengths[i] as number) : 0;
  const dx = (b.lon - a.lon) * Math.cos((a.lat * Math.PI) / 180);
  return { point: { lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t }, bearing: (Math.atan2(dx, b.lat - a.lat) * 180 / Math.PI + 360) % 360 };
}

export interface AccessRequest { speedKmh: number }

/** Key to the road drive-time colours; shown wherever they are switched on. */
export function accessLegend(): HTMLElement {
  const entry = (color: string, label: string): HTMLElement => h('li', {}, h('i', { class: 'swatch', style: `background:${color}`, 'aria-hidden': 'true' }), label);
  return h('ul', { class: 'legend', 'aria-label': 'Drive time legend' }, ...ACCESS_LABELS.map((l, i) => entry(ACCESS_COLORS[i] as string, l)),
    entry(ACCESS_UNREACHABLE, 'dashed: closed or unreachable'), entry(ACCESS_SLOWER, 'halo: longer drive because of closures or road conditions'));
}

/** Key to the road-condition pattern, colour and arrows. */
export function conditionLegend(): HTMLElement {
  const entry = (kind: 'damaged' | 'congested'): HTMLElement => h('li', {}, h('i', { class: `swatch swatch-${kind}`, 'aria-hidden': 'true' }), `${CONDITION_STYLE[kind].label}`);
  return h('ul', { class: 'legend', 'aria-label': 'Road condition legend' }, entry('damaged'), entry('congested'), h('li', {}, h('b', { 'aria-hidden': 'true' }, '➤'), 'arrow: the slowed direction of travel (two arrows: both)'));
}

/**
 * Closures, original routes of rerouted sites and the accessibility view. Road data is requested only
 * when there is something to draw; a failure is reported and leaves the rest of the map working.
 */
export function createNetworkLayers(map: L.Map, app: App): { showAccess(request: AccessRequest | null): void; draw(): void } {
  const canvas = L.canvas({ padding: 0.3 });
  const access = L.layerGroup().addTo(map);
  const closures = L.layerGroup().addTo(map);
  const conditions = L.layerGroup().addTo(map);
  const detours = L.layerGroup().addTo(map);
  let wanted: AccessRequest | null = null;
  let shapes: Promise<LatLon[][]> | null = null;
  let generation = 0;
  let accessKey = '';
  let closureKey = '';
  let conditionKey = '';

  const failed = (e: unknown): void => app.say('error', `The road network could not be loaded (${e instanceof Error ? e.message : 'error'}).`);
  const changes = (): { closures: LatLon[]; conditions: ReturnType<typeof roadChanges>['conditions'] } => roadChanges(app.state.scenario);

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
    const points = changes().closures;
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

  async function drawConditions(): Promise<void> {
    const list: readonly RoadCondition[] = app.state.scenario.conditions ?? [];
    const key = JSON.stringify(list);
    if (key === conditionKey) return;
    conditionKey = key;
    conditions.clearLayers();
    if (list.length === 0) return;
    try {
      const found = await app.network({ op: 'conditions', conditions: changes().conditions });
      if (key !== conditionKey) return;
      found.forEach((shape, i) => {
        const c = list[i];
        if (!c) return;
        const style = CONDITION_STYLE[c.kind];
        const text = `${c.kind === 'damaged' ? 'Damaged' : 'Congested'}: ${conditionText(c)}`;
        for (const part of shape.parts) {
          const line = part.line.map(ll);
          conditions.addLayer(L.polyline(line, { color: '#ffffff', weight: 11, opacity: 0.75, interactive: false }));
          conditions.addLayer(L.polyline(line, { className: `condition-road condition-${c.kind}`, color: style.color, weight: 7, dashArray: style.dashArray, lineCap: c.kind === 'congested' ? 'round' : 'butt' }).bindTooltip(tip(text), { sticky: true }));
          // arrows lie along the road in the slowed direction (two for both), one earlier and one later on the line
          const arrows: [number, number][] = [];
          if (part.forward) arrows.push([part.backward ? 0.35 : 0.5, 0]);
          if (part.backward) arrows.push([part.forward ? 0.65 : 0.5, 180]);
          for (const [at, turn] of arrows) {
            const spot = lineAt(part.line, at);
            const el = h('div', { class: `condition-arrow condition-arrow-${c.kind}`, style: `transform: rotate(${Math.round(spot.bearing + turn - 90)}deg)` }, '➤');
            conditions.addLayer(L.marker(ll(spot.point), { icon: L.divIcon({ html: el, className: 'pin-wrap', iconSize: [18, 18], iconAnchor: [9, 9] }), interactive: false, keyboard: false, zIndexOffset: 700 }));
          }
        }
      });
    } catch (e) {
      conditionKey = '';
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
          .bindTooltip(tip(`Route on the open network, ${leg.distanceKm.toFixed(1)} km`), { sticky: true }));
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
    const key = JSON.stringify([wanted, road, depot?.location, changes()]);
    if (key === accessKey) return;
    accessKey = key;
    const mine = ++generation;
    access.clearLayers();
    if (!wanted || !depot) return;
    if (!road) return rings(depot.location, wanted.speedKmh);
    try {
      shapes ??= app.network({ op: 'shapes' }).catch((e: unknown) => { shapes = null; throw e; });
      const now_ = changes();
      const origins = accessOrigins(scenario, wanted.speedKmh);
      const field = async (open: boolean): Promise<AccessField | null> => {
        const fields = await Promise.all(origins.map((o) => app.network({ op: 'access', from: o.from, speedKmh: o.speedKmh, ...(open ? { closures: [], conditions: [] } : now_) })));
        return earliest(fields, origins.map((o) => o.limitHours));
      };
      const [lines, now, before] = await Promise.all([shapes, field(false), now_.closures.length > 0 || now_.conditions.length > 0 ? field(true) : Promise.resolve(null)]);
      if (mine !== generation) return;
      if (!now) return app.say('error', 'The depot is not near a road of the built-in network, so no drive times can be shown.');
      const classes: L.LatLngTuple[][][] = ACCESS_COLORS.map(() => []);
      const unreachable: L.LatLngTuple[][] = [];
      const longer: L.LatLngTuple[][] = [];
      lines.forEach((line, i) => {
        const hours = now.hours[i];
        const was = before?.hours[i];
        if (hours === null || hours === undefined) { unreachable.push(line.map(ll)); return; }
        const bin = TIME_BIN_HOURS.findIndex((limit) => hours <= limit);
        const points_ = line.map(ll);
        classes[bin < 0 ? TIME_BIN_HOURS.length : bin]?.push(points_);
        if (was !== null && was !== undefined && hours - was > LONGER_HOURS) longer.push(points_);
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
    draw() { void drawClosures(); void drawConditions(); drawDetours(); void drawAccess(); },
  };
}
