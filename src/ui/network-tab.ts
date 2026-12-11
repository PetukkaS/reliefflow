import type { App } from '../application/app';
import { CONDITION_FACTOR_RANGE, DEFAULT_CONDITION_FACTOR, LIMITS, type ConditionKind } from '../domain/model';
import { h, icon, iconButton } from './dom';
import { conditionText } from './format';
import type { MapView } from './map';
import { accessLegend, conditionLegend } from './network-layers';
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
    const v = fleet.find((x) => x.id === vehicleId) ?? fleet[0];
    // road drive times use the vehicle's maximum speed; straight-line rings use its average speed
    const speed = app.state.scenario.settings.routingMode === 'road' ? v?.maxSpeedKmh : v?.averageSpeedKmh;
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

  const num = (el: HTMLInputElement): number => Number(el.value);

  function conditionsCard(): HTMLElement {
    const s = app.state.scenario;
    const tool = app.state.conditionTool;
    const placing = app.state.placing === 'condition';
    const kindSelect = h('select', { 'aria-label': 'Condition to mark' },
      h('option', { value: 'damaged' }, `Damaged (assumed speed × ${DEFAULT_CONDITION_FACTOR.damaged})`), h('option', { value: 'congested' }, `Congested (assumed speed × ${DEFAULT_CONDITION_FACTOR.congested})`));
    kindSelect.value = tool.kind;
    const factor = h('input', { type: 'number', step: '0.05', min: String(CONDITION_FACTOR_RANGE.min), max: String(CONDITION_FACTOR_RANGE.max), value: String(tool.factor), 'aria-label': 'Speed factor for new conditions' });
    factor.addEventListener('change', () => { app.setConditionTool({ factor: num(factor) }); factor.value = String(app.state.conditionTool.factor); });
    kindSelect.addEventListener('change', () => { app.setConditionTool({ kind: kindSelect.value as ConditionKind }); factor.value = String(app.state.conditionTool.factor); });
    const list = (s.conditions ?? []).map((c) => {
      const f = h('input', { type: 'number', step: '0.05', min: String(CONDITION_FACTOR_RANGE.min), max: String(CONDITION_FACTOR_RANGE.max), value: String(c.factor), 'aria-label': `Speed factor of ${c.name}` });
      f.addEventListener('change', () => app.updateCondition(c.id, { factor: num(f) }));
      const k = h('select', { 'aria-label': `Kind of ${c.name}` }, h('option', { value: 'damaged' }, 'Damaged'), h('option', { value: 'congested' }, 'Congested'));
      k.value = c.kind;
      k.addEventListener('change', () => app.updateCondition(c.id, { kind: k.value as ConditionKind }));
      return h('li', { class: 'saved condition-row' }, h('span', {}, `${c.kind === 'damaged' ? '▨' : '⁝'} ${conditionText(c)}`), h('span', { class: 'btn-row' }, k, f), iconButton('trash', `Remove ${c.name}`, () => app.removeCondition(c.id)));
    });
    return h('section', { class: 'card' }, h('h3', {}, `Road conditions (${list.length}/${LIMITS.conditions})`),
      h('p', { class: 'muted small' }, 'A damaged or congested road section slows traffic instead of closing it: the speed factor is the share of the normal speed that remains (0.05 to 1). The starting values are assumptions for exercises, not measurements, and every condition can be edited. A condition covers the road section between two junctions, in both directions or in the one direction you choose. Where several apply to the same direction the lowest factor counts. Road network routing only.'),
      h('div', { class: 'row2' }, h('label', { class: 'field' }, h('span', {}, 'Condition to mark'), kindSelect), h('label', { class: 'field' }, h('span', {}, 'Speed factor (0.05 to 1)'), factor)),
      h('div', { class: 'btn-row' },
        h('button', { type: 'button', class: `btn${placing ? ' active' : ' primary'}`, 'aria-pressed': String(placing), onclick: () => app.setPlacing(placing ? null : 'condition') }, icon('route', 16), placing ? 'Click roads on the map… (Esc to stop)' : 'Mark roads on the map'),
        list.length ? h('button', { type: 'button', class: 'btn', onclick: () => app.clearConditions() }, 'Remove all') : null),
      list.length ? h('ul', { class: 'saved-list' }, ...list) : h('p', { class: 'muted' }, 'No road conditions.'),
      conditionLegend());
  }

  function accessCard(): HTMLElement {
    const s = app.state.scenario;
    const road = s.settings.routingMode === 'road';
    const box = h('input', { type: 'checkbox', checked: shown });
    box.addEventListener('change', () => { shown = box.checked; apply(); rerender(); });
    if (!s.fleet.some((v) => v.id === vehicleId)) vehicleId = s.fleet[0]?.id ?? '';
    return h('section', { class: 'card' }, h('h3', {}, (s.hubs ?? []).length > 0 ? 'Accessibility from the depot and stocked hubs' : 'Accessibility from the depot'),
      h('label', { class: 'check' }, box, road ? 'Show drive time on the road network' : 'Show straight-line distance rings (estimate)'),
      s.fleet.length ? select('Vehicle', s.fleet.map((v) => [v.id, `${v.name} (${road ? `max ${v.maxSpeedKmh}` : `average ${v.averageSpeedKmh}`} km/h)`] as [string, string]), vehicleId, (v) => { vehicleId = v; apply(); }) : h('p', { class: 'muted' }, 'Add a vehicle type to set a speed.'),
      shown && road ? accessLegend() : null,
      (s.hubs ?? []).length > 0 && road ? h('p', { class: 'muted small' }, 'With hubs, each road shows the earliest arrival from any source with stock (the depot, and each hub holding stock or receiving a transfer), using the fastest vehicle type based there and its drive-time limit. The vehicle choice above does not apply.') : null,
      h('p', { class: 'muted small' }, road
        ? 'One-way driving time along the quickest routes the planner would use: each road at its own speed, never above the vehicle\'s maximum speed, slowed by closures and road conditions. No loading, traffic or breaks; passenger-car roads, not proof of truck access.'
        : 'Rings are straight-line distance at the entered speed. They are not roads and do not react to road closures. Choose the road network for road-based drive times.'));
  }

  return () => h('div', { class: 'tab-body' },
    h('section', { class: 'card' }, h('h3', {}, 'Guided case study'),
      h('p', { class: 'muted small' }, 'A short fictional exercise: what a closed bridge does to the Southeast Finland deliveries.'),
      h('div', { class: 'btn-row' }, h('button', { type: 'button', class: 'btn', onclick: startCaseStudy }, 'Start case study'))),
    closuresCard(), conditionsCard(), accessCard());
}
