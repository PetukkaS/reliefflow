import type { App } from '../application/app';
import { DOCS_BASE, EXAMPLES, GALLERY, type ExampleKey } from '../application/examples';
import { SPEED_RANGE } from '../domain/road-graph';
import { unitRoom, vehicleRoom } from '../domain/validation';
import { ALLOCATION_POLICIES, DEFAULT_ALLOCATION_POLICY, DEFAULT_ROUTING, LIMITS, ROUTING_STRATEGIES, type RoutingSettings, type RoutingStrategy, type AllocationPolicy, type CatalogueItem, type Hub, type Priority, type Site, type Transfer, type VehicleType } from '../domain/model';
import { clear, h, icon, iconButton } from './dom';
import { POLICY_TEXT, ROUTING_TEXT } from './format';
import type { MapView } from './map';
import { createNetworkTab } from './network-tab';
import { PRIORITY_OPTIONS, select } from './widgets';

type Parsed<T> = { ok: true; value: T } | { ok: false; msg: string };
let uid = 0;

interface FieldSpec<T> { label: string; value: string | number | null; type?: 'text' | 'number'; step?: string; placeholder?: string; hint?: string; parse: (raw: string) => Parsed<T>; apply: (v: T) => void }

function field<T>(spec: FieldSpec<T>, app: App): HTMLElement {
  const id = `f${++uid}`;
  const err = h('span', { class: 'field-error', id: `${id}-e`, role: 'alert' });
  const input = h('input', {
    id, type: spec.type ?? 'text', value: spec.value === null ? '' : spec.value, step: spec.step, placeholder: spec.placeholder,
    inputmode: spec.type === 'number' ? 'decimal' : undefined, autocomplete: 'off', 'aria-describedby': `${id}-e`,
  });
  input.addEventListener('change', () => {
    const r = spec.parse(input.value.trim());
    if (r.ok) {
      input.removeAttribute('aria-invalid'); err.textContent = '';
      spec.apply(r.value);
      app.edited('values');
    } else {
      input.setAttribute('aria-invalid', 'true'); err.textContent = r.msg;
    }
  });
  return h('div', { class: 'field' }, h('label', { for: id }, spec.label), input, spec.hint ? h('small', { class: 'hint' }, spec.hint) : null, err);
}

/** A required number that also keeps a scenario-wide total within its limit, so autosave stays loadable. */
function within(parse: (raw: string) => Parsed<number | null>, room: () => number, what: string): (raw: string) => Parsed<number> {
  const required = req(parse);
  return (raw) => {
    const r = required(raw);
    return r.ok && r.value > room() ? { ok: false, msg: `At most ${room()} here: the scenario-wide limit of ${what} would be exceeded` } : r;
  };
}

const text = (max = 120) => (raw: string): Parsed<string> => (raw.length === 0 ? { ok: false, msg: 'Required' } : raw.length > max ? { ok: false, msg: `At most ${max} characters` } : { ok: true, value: raw });
function num(min: number, max: number, opts: { int?: boolean; exclusiveMin?: boolean; nullable?: boolean } = {}) {
  return (raw: string): Parsed<number | null> => {
    if (raw === '') return opts.nullable ? { ok: true, value: null } : { ok: false, msg: 'Required' };
    const v = Number(raw);
    if (!Number.isFinite(v)) return { ok: false, msg: 'Enter a number' };
    if (opts.int && !Number.isInteger(v)) return { ok: false, msg: 'Whole number required' };
    if (opts.exclusiveMin ? v <= min : v < min) return { ok: false, msg: opts.exclusiveMin ? `Must be greater than ${min}` : `Must be at least ${min}` };
    if (v > max) return { ok: false, msg: `Must be at most ${max}` };
    return { ok: true, value: v };
  };
}
const req = (p: (raw: string) => Parsed<number | null>) => (raw: string): Parsed<number> => {
  const r = p(raw);
  return r.ok ? { ok: true, value: r.value as number } : r;
};

export interface EditorActions { exportJson(): void; loadExample(key: ExampleKey): void; launchGuided(key: ExampleKey): void; downloadExample(key: ExampleKey): void; newScenario(): void; startCaseStudy(): void }

export function createEditor(root: HTMLElement, app: App, map: MapView, actions: EditorActions): void {
  type Tab = 'sites' | 'cargo' | 'fleet' | 'hubs' | 'network' | 'scenario';
  let tab: Tab = 'sites';
  let focusAfter: string | null = null;

  const tabs: [Tab, string][] = [['sites', 'Sites'], ['cargo', 'Cargo'], ['fleet', 'Fleet'], ['hubs', 'Hubs'], ['network', 'Network'], ['scenario', 'Scenario']];

  function coordFields(loc: { lat: number; lon: number }, onChange: () => void): HTMLElement {
    return h('div', { class: 'row2' },
      field({ label: 'Latitude', type: 'number', step: 'any', value: loc.lat, parse: req(num(-90, 90)), apply: (v) => { loc.lat = v; onChange(); } }, app),
      field({ label: 'Longitude', type: 'number', step: 'any', value: loc.lon, parse: req(num(-180, 180)), apply: (v) => { loc.lon = v; onChange(); } }, app));
  }

  function priorityField(label: string, target: { priority: Priority }): HTMLElement {
    return select(label, PRIORITY_OPTIONS, String(target.priority), (v) => { target.priority = Number(v) as Priority; app.edited('values'); });
  }

  function sitesTab(): HTMLElement {
    const s = app.state.scenario;
    const box = h('div', { class: 'tab-body' });
    const depotCard = h('section', { class: 'card' }, h('h3', {}, 'Depot'));
    if (s.depot) {
      const d = s.depot;
      depotCard.append(
        field({ label: 'Name', value: d.name, parse: text(), apply: (v) => { d.name = v; } }, app),
        coordFields(d.location, () => {}),
        h('div', { class: 'btn-row' },
          h('button', { type: 'button', class: 'btn', onclick: () => app.setPlacing(app.state.placing === 'depot' ? null : 'depot') }, icon('pin', 16), 'Move on map'),
          h('button', { type: 'button', class: 'btn danger', onclick: () => app.deleteDepot() }, icon('trash', 16), 'Remove')));
    } else {
      depotCard.append(h('p', { class: 'muted' }, 'No depot yet. Exactly one is required to plan.'),
        h('div', { class: 'btn-row' },
          h('button', { type: 'button', class: 'btn primary', onclick: () => app.setDepot(map.center()) }, 'Add depot at map centre'),
          h('button', { type: 'button', class: 'btn', onclick: () => app.setPlacing('depot') }, icon('pin', 16), 'Click map')));
    }
    const list = h('ul', { class: 'list', 'aria-label': 'Delivery sites' });
    s.sites.forEach((site, i) => {
      const sel = site.id === app.state.selectedSiteId;
      const demandUnits = site.demand.reduce((n, d) => n + d.quantity, 0);
      list.append(h('li', {}, h('button', { type: 'button', class: `list-item${sel ? ' active' : ''}`, 'aria-current': sel ? 'true' : null, onclick: () => app.select(sel ? null : site.id) },
        h('span', { class: 'badge' }, String(i + 1)), h('span', { class: 'grow', 'data-bind': `site:${site.id}` }, site.name), h('small', {}, `${demandUnits} units`))));
    });
    const sitesCard = h('section', { class: 'card' }, h('h3', {}, `Delivery sites (${s.sites.length}/${LIMITS.sites})`), s.sites.length ? list : h('p', { class: 'muted' }, 'No sites yet.'),
      h('div', { class: 'btn-row' },
        h('button', { type: 'button', class: 'btn primary', onclick: () => app.addSite(map.center()) }, icon('plus', 16), 'Add at map centre'),
        h('button', { type: 'button', class: `btn${app.state.placing === 'site' ? ' active' : ''}`, 'aria-pressed': String(app.state.placing === 'site'), onclick: () => app.setPlacing(app.state.placing === 'site' ? null : 'site') }, icon('pin', 16), 'Click map')));
    box.append(depotCard, sitesCard);
    const site = s.sites.find((x) => x.id === app.state.selectedSiteId);
    if (site) box.append(siteCard(site));
    return box;
  }

  function siteCard(site: Site): HTMLElement {
    const items = app.state.scenario.catalogue;
    const card = h('section', { class: 'card' }, h('h3', {}, 'Selected site'),
      field({ label: 'Name', value: site.name, parse: text(), apply: (v) => { site.name = v; } }, app),
      coordFields(site.location, () => {}), priorityField('Site priority', site), h('h4', {}, 'Demand (whole units)'));
    for (const line of site.demand) {
      const id = `dl${++uid}`;
      const sel = h('select', { id, 'aria-label': 'Item' });
      for (const it of items) sel.append(h('option', { value: it.id, selected: it.id === line.itemId }, `${it.name} (${it.unit})`));
      sel.addEventListener('change', () => {
        if (site.demand.some((d) => d !== line && d.itemId === sel.value)) { app.say('error', 'That item already has a demand line for this site.'); sel.value = line.itemId; return; }
        line.itemId = sel.value; app.edited('values');
      });
      card.append(h('div', { class: 'demand-row' }, sel,
        field({ label: 'Quantity', type: 'number', step: '1', value: line.quantity, parse: within(num(0, LIMITS.totalUnits, { int: true }), () => unitRoom(app.state.scenario) + line.quantity, 'requested units'), apply: (v) => { line.quantity = v; } }, app),
        iconButton('trash', `Remove demand line`, () => app.removeDemand(site.id, line.itemId))));
    }
    card.append(h('div', { class: 'btn-row' },
      h('button', { type: 'button', class: 'btn', onclick: () => app.addDemand(site.id) }, icon('plus', 16), 'Add demand line'),
      h('button', { type: 'button', class: 'btn danger', onclick: () => app.deleteSite(site.id) }, icon('trash', 16), 'Delete site')));
    return card;
  }

  function cargoTab(): HTMLElement {
    const box = h('div', { class: 'tab-body' });
    box.append(h('p', { class: 'muted' }, 'Quantities are whole units. Pallet positions are per unit (0 = not pallet-bound). Aggregate capacities only; this is not proof of dimensional fit.'));
    for (const it of app.state.scenario.catalogue) box.append(itemCard(it));
    box.append(h('button', { type: 'button', class: 'btn primary', onclick: () => { app.addItem(); } }, icon('plus', 16), 'Add cargo item'));
    return box;
  }

  function itemCard(it: CatalogueItem): HTMLElement {
    return h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('h3', { 'data-bind': `item:${it.id}` }, it.name), iconButton('trash', `Delete ${it.name}`, () => app.deleteItem(it.id))),
      h('div', { class: 'row2' },
        field({ label: 'Name', value: it.name, parse: text(), apply: (v) => { it.name = v; } }, app),
        field({ label: 'Unit label', value: it.unit, parse: text(40), apply: (v) => { it.unit = v; } }, app)),
      h('div', { class: 'row3' },
        field({ label: 'Mass (kg)', type: 'number', step: 'any', value: it.massKg, parse: req(num(0, 100000, { exclusiveMin: true })), apply: (v) => { it.massKg = v; } }, app),
        field({ label: 'Volume (m³)', type: 'number', step: 'any', value: it.volumeM3, parse: req(num(0, 10000, { exclusiveMin: true })), apply: (v) => { it.volumeM3 = v; } }, app),
        field({ label: 'Pallet positions', type: 'number', step: '1', value: it.palletSlots, parse: req(num(0, 1000, { int: true })), apply: (v) => { it.palletSlots = v; } }, app)),
      priorityField('Item priority', it));
  }

  function fleetTab(): HTMLElement {
    const box = h('div', { class: 'tab-body' });
    box.append(h('p', { class: 'muted' }, 'Weight capacity is required. Leave volume or pallet positions empty to mean “not modelled” (not zero). Count 0 = unavailable.'));
    const settings = app.state.scenario.settings;
    const minutes = req(num(0, LIMITS.handlingMinutes));
    box.append(h('section', { class: 'card' }, h('h3', {}, 'Handling per trip'),
      h('div', { class: 'row2' },
        field({ label: 'Preparation and loading (min)', type: 'number', step: 'any', value: settings.loadMinutes, parse: minutes, apply: (x) => { settings.loadMinutes = x; } }, app),
        field({ label: 'Unloading at site (min)', type: 'number', step: 'any', value: settings.unloadMinutes, parse: minutes, apply: (x) => { settings.unloadMinutes = x; } }, app)),
      h('small', { class: 'hint' }, 'Applied once to every trip, whatever the load. 0 means no handling time.')));
    const policy = settings.allocationPolicy ?? DEFAULT_ALLOCATION_POLICY;
    box.append(h('section', { class: 'card' }, h('h3', {}, 'Source allocation'),
      select('Policy', ALLOCATION_POLICIES.map((p) => [p, POLICY_TEXT[p].name] as [string, string]), policy, (v) => {
        const next = v as AllocationPolicy;
        if (next === DEFAULT_ALLOCATION_POLICY) delete settings.allocationPolicy; else settings.allocationPolicy = next;
        app.edited('values');
      }),
      h('small', { class: 'hint' }, POLICY_TEXT[policy].help),
      h('small', { class: 'hint' }, 'Decides which depot or hub, and so which vehicle, serves each site. Stock and vehicles are never reserved twice. The baseline is kept so earlier results can be reproduced.')));
    const routing = settings.routing ?? DEFAULT_ROUTING;
    const setRouting = (change: Partial<RoutingSettings>): void => {
      const next = { ...routing, ...change };
      for (const k of ['maxRoundHours', 'maxRoundKm'] as const) if (next[k] === undefined) delete next[k];
      if (next.strategy === 'single') { delete settings.routing; } else settings.routing = next;
      app.edited('structure');
    };
    const optional = (label: string, key: 'maxRoundHours' | 'maxRoundKm', max: number): HTMLElement => {
      const input = h('input', { type: 'number', min: '0', max: String(max), step: 'any', value: routing[key] === undefined ? '' : String(routing[key]), 'aria-label': label, placeholder: 'no limit' });
      input.addEventListener('change', () => { const v = input.value.trim() === '' ? undefined : Number(input.value); if (v === undefined || (v > 0 && v <= max)) setRouting({ [key]: v }); else input.value = routing[key] === undefined ? '' : String(routing[key]); });
      return h('label', { class: 'field' }, h('span', {}, label), input);
    };
    const improveBox = h('input', { type: 'checkbox', checked: routing.improve, disabled: routing.strategy === 'single' });
    improveBox.addEventListener('change', () => setRouting({ improve: improveBox.checked }));
    const stops = h('input', { type: 'number', min: '1', max: String(LIMITS.stops), step: '1', value: String(routing.maxStops), 'aria-label': 'Maximum stops per round', disabled: routing.strategy === 'single' });
    stops.addEventListener('change', () => { const v = Number(stops.value); if (Number.isInteger(v) && v >= 1 && v <= LIMITS.stops) setRouting({ maxStops: v }); else stops.value = String(routing.maxStops); });
    box.append(h('section', { class: 'card' }, h('h3', {}, 'Delivery rounds'),
      select('Routing strategy', ROUTING_STRATEGIES.map((x) => [x, ROUTING_TEXT[x].name] as [string, string]), routing.strategy, (v) => {
        const strategy = v as RoutingStrategy;
        setRouting({ strategy, maxStops: strategy === 'single' ? 1 : Math.max(2, routing.maxStops) });
      }),
      h('small', { class: 'hint' }, ROUTING_TEXT[routing.strategy].help),
      h('div', { class: 'row2' }, h('label', { class: 'field' }, h('span', {}, 'Maximum stops per round'), stops), optional('Longest round (hours)', 'maxRoundHours', 720)),
      h('div', { class: 'row2' }, optional('Longest round driving distance (km)', 'maxRoundKm', 100000), h('label', { class: 'check' }, improveBox, 'Improve with local search (2-opt, relocate, exchange)')),
      h('small', { class: 'hint' }, 'Rounds need routes between sites, so road planning takes longer. Heuristics: no optimality guarantee.')));
    for (const v of app.state.scenario.fleet) box.append(vehicleCard(v));
    box.append(h('button', { type: 'button', class: 'btn primary', onclick: () => { app.addVehicle(); } }, icon('plus', 16), 'Add vehicle type'));
    return box;
  }

  function vehicleCard(v: VehicleType): HTMLElement {
    return h('section', { class: 'card' },
      h('div', { class: 'card-head' }, h('h3', { 'data-bind': `veh:${v.id}` }, v.name), iconButton('trash', `Delete ${v.name}`, () => app.deleteVehicle(v.id))),
      h('div', { class: 'row2' },
        field({ label: 'Name', value: v.name, parse: text(), apply: (x) => { v.name = x; } }, app),
        field({ label: 'Count', type: 'number', step: '1', value: v.count, parse: within(num(0, LIMITS.vehicles, { int: true }), () => vehicleRoom(app.state.scenario) + v.count, 'vehicles'), apply: (x) => { v.count = x; } }, app)),
      h('div', { class: 'row2' },
        field({ label: 'Payload (kg)', type: 'number', step: 'any', value: v.payloadKg, parse: req(num(0, 100000, { exclusiveMin: true })), apply: (x) => { v.payloadKg = x; } }, app),
        field({ label: 'Maximum speed (km/h)', type: 'number', step: 'any', value: v.maxSpeedKmh, parse: req(num(SPEED_RANGE.min, SPEED_RANGE.max)), apply: (x) => { v.maxSpeedKmh = x; } }, app)),
      h('div', { class: 'row2' },
        field({ label: 'Average speed (km/h)', type: 'number', step: 'any', value: v.averageSpeedKmh, parse: req(num(0, 130, { exclusiveMin: true })), apply: (x) => { v.averageSpeedKmh = x; } }, app),
        h('small', { class: 'hint' }, 'Road network: the vehicle drives at each road\'s speed (OSM maxspeed or a default for its class), never faster than its maximum speed. Average speed times straight-line estimates and the external routing server only. Files saved before v0.4 were given a maximum of 80 km/h (an assumption: check it).')),
      h('div', { class: 'row2' },
        field({ label: 'Cargo volume (m³)', type: 'number', step: 'any', placeholder: 'not modelled', value: v.cargoVolumeM3, parse: num(0, 10000, { exclusiveMin: true, nullable: true }), apply: (x) => { v.cargoVolumeM3 = x; } }, app),
        field({ label: 'Pallet positions', type: 'number', step: '1', placeholder: 'not modelled', value: v.palletSlots, parse: num(0, 1000, { int: true, nullable: true }), apply: (x) => { v.palletSlots = x; } }, app)),
      h('div', { class: 'row2' },
        select('Based at', [['', `Depot (${app.state.scenario.depot?.name ?? 'none'})`], ...(app.state.scenario.hubs ?? []).map((x) => [x.id, x.name] as [string, string])], v.home ?? '',
          (x) => { if (x) v.home = x; else delete v.home; app.edited('structure'); }),
        field({ label: 'Longest one-way drive (h)', type: 'number', step: 'any', placeholder: 'no limit', value: v.maxDriveHours ?? null, parse: num(0, 100, { exclusiveMin: true, nullable: true }),
          apply: (x) => { if (x === null) delete v.maxDriveHours; else v.maxDriveHours = x; }, hint: 'Vehicles return to where they are based. A site farther than this (on the current road conditions) is not served by this type.' }, app)));
  }

  function hubsTab(): HTMLElement {
    const s = app.state.scenario;
    const box = h('div', { class: 'tab-body' });
    box.append(h('p', { class: 'muted' }, 'A hub holds the stock listed here and what transfers bring. Vehicles based at a hub load there and return there. The main depot has unlimited stock. Quantities are whole units.'));
    for (const hub of s.hubs ?? []) box.append(hubCard(hub));
    box.append(h('div', { class: 'btn-row' },
      h('button', { type: 'button', class: 'btn primary', onclick: () => app.addHub(map.center()) }, icon('plus', 16), 'Add hub at map centre'),
      h('button', { type: 'button', class: `btn${app.state.placing === 'hub' ? ' active' : ''}`, 'aria-pressed': String(app.state.placing === 'hub'), onclick: () => app.setPlacing(app.state.placing === 'hub' ? null : 'hub') }, icon('pin', 16), 'Click map')));
    box.append(transfersCard());
    return box;
  }

  function hubCard(hub: Hub): HTMLElement {
    const items = app.state.scenario.catalogue;
    const card = h('section', { class: 'card hub-card' },
      h('div', { class: 'card-head' }, h('h3', { 'data-bind': `hub:${hub.id}` }, hub.name), iconButton('trash', `Delete ${hub.name}`, () => app.deleteHub(hub.id))),
      field({ label: 'Name', value: hub.name, parse: text(), apply: (v) => { hub.name = v; } }, app),
      coordFields(hub.location, () => {}), h('h4', {}, 'Stock at the start (whole units)'));
    for (const line of hub.stock) {
      const sel = h('select', { 'aria-label': 'Stock item' });
      for (const it of items) sel.append(h('option', { value: it.id, selected: it.id === line.itemId }, `${it.name} (${it.unit})`));
      sel.addEventListener('change', () => {
        if (hub.stock.some((l) => l !== line && l.itemId === sel.value)) { app.say('error', 'That item already has a stock line at this hub.'); sel.value = line.itemId; return; }
        line.itemId = sel.value; app.edited('structure');
      });
      card.append(h('div', { class: 'demand-row' }, sel,
        field({ label: 'Quantity', type: 'number', step: '1', value: line.quantity, parse: req(num(0, LIMITS.totalUnits, { int: true })), apply: (v) => { line.quantity = v; } }, app),
        iconButton('trash', 'Remove stock line', () => app.removeHubStock(hub.id, line.itemId))));
    }
    card.append(h('div', { class: 'btn-row' }, h('button', { type: 'button', class: 'btn', onclick: () => app.addHubStock(hub.id) }, icon('plus', 16), 'Add stock line')));
    return card;
  }

  function transfersCard(): HTMLElement {
    const s = app.state.scenario;
    const card = h('section', { class: 'card' }, h('h3', {}, `Truck resupply (${(s.transfers ?? []).length}/${LIMITS.transfers})`),
      h('p', { class: 'muted small' }, 'A transfer sends cargo from the depot to a hub with vehicles based at the depot. It is scheduled first. Stock counts only once unloaded at the hub, and a hub load cannot start before then. Cargo at a hub is not final delivery.'));
    for (const t of s.transfers ?? []) card.append(transferRow(t));
    card.append(h('div', { class: 'btn-row' }, h('button', { type: 'button', class: 'btn', disabled: (s.hubs ?? []).length === 0 || s.catalogue.length === 0, onclick: () => app.addTransfer() }, icon('plus', 16), 'Add transfer')));
    return card;
  }

  function transferRow(t: Transfer): HTMLElement {
    const s = app.state.scenario;
    return h('div', { class: 'demand-row' },
      select('To hub', (s.hubs ?? []).map((x) => [x.id, x.name] as [string, string]), t.hubId, (v) => { t.hubId = v; app.edited('structure'); }),
      select('Cargo', s.catalogue.map((x) => [x.id, x.name] as [string, string]), t.itemId, (v) => { t.itemId = v; app.edited('structure'); }),
      field({ label: 'Quantity', type: 'number', step: '1', value: t.quantity, parse: req(num(1, LIMITS.totalUnits, { int: true })), apply: (v) => { t.quantity = v; } }, app),
      iconButton('trash', 'Remove transfer', () => app.removeTransfer(t.id)));
  }

  function galleryCard(): HTMLElement {
    const card = (g: (typeof GALLERY)[number]): HTMLElement => {
      const e = EXAMPLES.find((x) => x.key === g.key);
      if (!e) throw new Error(`Gallery entry without example: ${g.key}`);
      const d = e.data;
      const hubs = 'design' in d && d.design ? d.design.candidates.length : 0;
      return h('div', { class: 'gallery-card' }, h('h4', {}, g.title),
        h('p', { class: 'muted small' }, e.description),
        h('p', { class: 'muted small' }, `${d.sites.length} sites, ${d.fleet.reduce((n, v) => n + v.count, 0)} vehicles, ${d.catalogue.length} cargo categories${hubs ? `, ${hubs} candidate hubs` : ''}. ${g.road}.`),
        h('div', { class: 'btn-row' },
          h('button', { type: 'button', class: 'btn small primary', onclick: () => actions.loadExample(g.key) }, 'Launch'),
          h('button', { type: 'button', class: 'btn small', onclick: () => actions.launchGuided(g.key) }, 'Guided experiment'),
          h('button', { type: 'button', class: 'btn small', onclick: () => actions.downloadExample(g.key) }, 'Download'),
          h('a', { class: 'btn small', href: `${DOCS_BASE}${g.doc}`, target: '_blank', rel: 'noopener noreferrer' }, 'Case study')));
    };
    return h('section', { class: 'card gallery' }, h('h3', {}, 'Scenario gallery'),
      h('p', { class: 'muted small' }, 'Three case studies with real towns at approximate positions and fictional damage, demand and costs. Not validated for operational use.'),
      ...GALLERY.map(card));
  }

  let exampleKey: ExampleKey = 'intro';
  function exampleCard(): HTMLElement {
    const note = h('p', { class: 'muted small' });
    const describe = (): void => {
      const e = EXAMPLES.find((x) => x.key === exampleKey) ?? EXAMPLES[0];
      note.textContent = `${e.description} ${e.data.sites.length} sites, ${e.data.catalogue.length} cargo items, ${e.data.fleet.reduce((n, v) => n + v.count, 0)} vehicles. All fictional.`;
    };
    describe();
    return h('section', { class: 'card' }, h('h3', {}, 'Example scenarios'),
      select('Example', EXAMPLES.map((e) => [e.key, e.name] as [string, string]), exampleKey, (v) => { exampleKey = v as ExampleKey; describe(); }),
      note,
      h('div', { class: 'btn-row' }, h('button', { type: 'button', class: 'btn', onclick: () => actions.loadExample(exampleKey) }, icon('refresh', 16), 'Load example')));
  }

  function scenarioTab(): HTMLElement {
    const s = app.state.scenario;
    const fileInput = h('input', { type: 'file', accept: '.json,application/json', class: 'visually-hidden', 'aria-label': 'Import scenario JSON file' });
    fileInput.addEventListener('change', () => {
      const f = fileInput.files?.[0];
      fileInput.value = '';
      if (!f) return;
      if (f.size > LIMITS.fileBytes) return app.say('error', 'Import rejected: file is larger than 2 MiB. Current scenario kept.');
      f.text().then((t) => {
        const errs = app.importText(t);
        if (errs) app.say('error', `Import rejected (current scenario kept): ${errs.slice(0, 3).join('; ')}`);
      }, () => app.say('error', 'Import rejected: the file could not be read.'));
    });
    return h('div', { class: 'tab-body' },
      h('section', { class: 'card' }, h('h3', {}, 'Scenario'),
        field({ label: 'Scenario name', value: s.name, parse: text(), apply: (v) => { s.name = v; } }, app),
        h('p', { class: 'muted' }, 'Autosaved in this browser only. Export to keep a copy or share it; imports are validated before they replace anything.'),
        h('p', { class: 'muted small' }, 'An exported file holds inputs only. Road distances stored in this browser are not included; after importing elsewhere, road legs are straight-line estimates until planned with road routing again.'),
        h('div', { class: 'btn-row' },
          h('button', { type: 'button', class: 'btn', onclick: () => actions.exportJson() }, icon('download', 16), 'Export JSON'),
          h('button', { type: 'button', class: 'btn', onclick: () => fileInput.click() }, icon('upload', 16), 'Import JSON'), fileInput),
        h('div', { class: 'btn-row' },
          h('button', { type: 'button', class: 'btn', onclick: () => actions.newScenario() }, icon('plus', 16), 'New scenario'))),
      galleryCard(),
      exampleCard());
  }

  const networkTab = createNetworkTab(app, map, () => render(), actions.startCaseStudy);

  function render(): void {
    clear(root);
    const tabBar = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Scenario sections' });
    for (const [id, label] of tabs) {
      tabBar.append(h('button', { type: 'button', role: 'tab', id: `tab-${id}`, class: 'tab', 'aria-selected': String(id === tab), 'aria-controls': 'editor-panel', tabindex: id === tab ? '0' : '-1',
        onclick: () => { tab = id; render(); },
        onkeydown: (e: Event) => {
          const k = (e as KeyboardEvent).key;
          if (k !== 'ArrowRight' && k !== 'ArrowLeft') return;
          const i = tabs.findIndex(([t]) => t === tab);
          tab = (tabs[(i + (k === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length] as [Tab, string])[0];
          focusAfter = `tab-${tab}`; render();
        } }, label));
    }
    const body = tab === 'sites' ? sitesTab() : tab === 'cargo' ? cargoTab() : tab === 'fleet' ? fleetTab() : tab === 'hubs' ? hubsTab() : tab === 'network' ? networkTab() : scenarioTab();
    body.id = 'editor-panel';
    body.setAttribute('role', 'tabpanel');
    body.setAttribute('aria-labelledby', `tab-${tab}`);
    root.append(tabBar, body);
    if (focusAfter) { document.getElementById(focusAfter)?.focus(); focusAfter = null; }
  }

  function syncLabels(): void {
    const sc = app.state.scenario;
    const set = (key: string, text: string): void => { const el = root.querySelector(`[data-bind="${key}"]`); if (el) el.textContent = text; };
    for (const x of sc.sites) set(`site:${x.id}`, x.name);
    for (const x of sc.catalogue) set(`item:${x.id}`, x.name);
    for (const x of sc.fleet) set(`veh:${x.id}`, x.name);
    for (const x of sc.hubs ?? []) set(`hub:${x.id}`, x.name);
  }
  let lastPlacing = app.state.placing;
  app.subscribe((e) => {
    if (e === 'structure' || e === 'selection') render();
    else if (e === 'values') syncLabels();
    else if (e === 'status' && app.state.placing !== lastPlacing) { lastPlacing = app.state.placing; render(); }
  });
  render();
}
