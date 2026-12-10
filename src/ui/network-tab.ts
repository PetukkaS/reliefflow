import type { App } from '../application/app';
import { LIMITS } from '../domain/model';
import { h, icon, iconButton } from './dom';
import type { MapView } from './map';
import { accessLegend } from './network-layers';
import { select } from './widgets';

/** The editor's Network tab: manual closures and the accessibility view. */
export function createNetworkTab(app: App, map: MapView, rerender: () => void, startCaseStudy: () => void): () => HTMLElement {
  let shown = false;
  let vehicleId = '';
  let siteId = '';
  let lat = '';
  let lon = '';

  const apply = (): void => {
    const fleet = app.state.scenario.fleet;
    const speed = (fleet.find((v) => v.id === vehicleId) ?? fleet[0])?.averageSpeedKmh;
    map.showAccess(shown && speed !== undefined ? { speedKmh: speed } : null);
  };
  // while switched off, leave the map to whoever else is showing drive times (the case study)
  app.subscribe((e) => { if (shown && (e === 'structure' || e === 'values')) apply(); });

  function closuresCard(): HTMLElement {
    const s = app.state.scenario;
    const list = (s.closures ?? []).map((c) => h('li', { class: 'saved' }, h('span', {}, c.name), iconButton('trash', `Remove ${c.name}`, () => app.removeClosure(c.id))));
    const coord = (label: string, value: string, set: (v: string) => void): HTMLElement => {
      const input = h('input', { type: 'number', step: 'any', value, 'aria-label': label });
      input.addEventListener('input', () => set(input.value));
      return h('label', { class: 'field' }, h('span', {}, label), input);
    };
    const placing = app.state.placing === 'closure';
    if (!s.sites.some((x) => x.id === siteId)) siteId = s.sites[0]?.id ?? '';
    return h('section', { class: 'card' }, h('h3', {}, `Closures (${list.length}/${LIMITS.closures})`),
      list.length ? h('ul', { class: 'saved-list' }, ...list) : h('p', { class: 'muted' }, 'Nothing is closed.'),
      h('p', { class: 'muted small' }, 'A road closure cuts the road section between two junctions, in both directions, for road network routing. Straight-line estimates ignore it. Closures are your own assumptions, not live road information.'),
      h('div', { class: 'btn-row' },
        h('button', { type: 'button', class: `btn${placing ? ' active' : ' primary'}`, 'aria-pressed': String(placing), onclick: () => app.setPlacing(placing ? null : 'closure') }, icon('x', 16), placing ? 'Click a road on the map…' : 'Close a road on the map'),
        list.length ? h('button', { type: 'button', class: 'btn', onclick: () => app.clearClosures() }, 'Remove all') : null),
      h('details', {}, h('summary', {}, 'Close a road by coordinates'),
        h('div', { class: 'row2' }, coord('Closure latitude', lat, (v) => { lat = v; }), coord('Closure longitude', lon, (v) => { lon = v; })),
        h('button', { type: 'button', class: 'btn', onclick: () => {
          const p = { lat: Number(lat), lon: Number(lon) };
          if (lat.trim() === '' || lon.trim() === '' || !(Math.abs(p.lat) <= 90) || !(Math.abs(p.lon) <= 180)) return app.say('error', 'Enter a latitude and longitude in degrees.');
          void app.closeRoad(p);
        } }, 'Close road at coordinates')),
      s.sites.length ? h('div', {},
        select('Site connection', s.sites.map((x) => [x.id, x.name] as [string, string]), siteId, (v) => { siteId = v; }),
        h('div', { class: 'btn-row' }, h('button', { type: 'button', class: 'btn', onclick: () => app.closeConnection(siteId) }, 'Close connection to site'))) : null);
  }

  function accessCard(): HTMLElement {
    const s = app.state.scenario;
    const road = s.settings.routingMode === 'road';
    const box = h('input', { type: 'checkbox', checked: shown });
    box.addEventListener('change', () => { shown = box.checked; apply(); rerender(); });
    if (!s.fleet.some((v) => v.id === vehicleId)) vehicleId = s.fleet[0]?.id ?? '';
    return h('section', { class: 'card' }, h('h3', {}, 'Accessibility from the depot'),
      h('label', { class: 'check' }, box, road ? 'Show drive time on the road network' : 'Show straight-line distance rings (estimate)'),
      s.fleet.length ? select('Speed of', s.fleet.map((v) => [v.id, `${v.name} (${v.averageSpeedKmh} km/h)`] as [string, string]), vehicleId, (v) => { vehicleId = v; apply(); }) : h('p', { class: 'muted' }, 'Add a vehicle type to set a speed.'),
      shown && road ? accessLegend() : null,
      h('p', { class: 'muted small' }, road
        ? 'One-way driving time along the routes the planner would use: road distance ÷ the entered average speed. No loading, traffic or breaks; passenger-car roads, not proof of truck access.'
        : 'Rings are straight-line distance at the entered speed. They are not roads and do not react to road closures. Choose the road network for road-based drive times.'));
  }

  return () => h('div', { class: 'tab-body' },
    h('section', { class: 'card' }, h('h3', {}, 'Guided case study'),
      h('p', { class: 'muted small' }, 'A short fictional exercise: what a closed bridge does to the Southeast Finland deliveries.'),
      h('div', { class: 'btn-row' }, h('button', { type: 'button', class: 'btn', onclick: startCaseStudy }, 'Start case study'))),
    closuresCard(), accessCard());
}
