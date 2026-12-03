import type { App } from '../application/app';
import {
  compareScenarios, difference, fleetSensitivity, MAX_SENSITIVITY_STEPS, oldestCapture,
  type Evaluation, type SensitivityRow, type Summary,
} from '../domain/comparison';
import { LIMITS, PlanningError, type Scenario } from '../domain/model';
import type { SavedScenario } from '../infrastructure/persistence';
import { clear, dialog, h, icon, keepFocus } from './dom';
import { fmtHours, fmtNum, fmtPct } from './format';
import { select, table } from './widgets';

/** The value used in the selects for the scenario currently in the editor. */
const EDITOR = '';

type Kind = 'amount' | 'count' | 'km' | 'hours' | 'share';
const ROWS: [label: string, kind: Kind, get: (s: Summary) => number | null][] = [
  ['Requested mass (kg)', 'amount', (s) => s.requested.massKg], ['Delivered mass (kg)', 'amount', (s) => s.delivered.massKg], ['Unallocated mass (kg)', 'amount', (s) => s.unallocated.massKg],
  ['Requested volume (m³)', 'amount', (s) => s.requested.volumeM3], ['Delivered volume (m³)', 'amount', (s) => s.delivered.volumeM3], ['Unallocated volume (m³)', 'amount', (s) => s.unallocated.volumeM3],
  ['Requested pallet positions', 'amount', (s) => s.requested.slots], ['Delivered pallet positions', 'amount', (s) => s.delivered.slots], ['Unallocated pallet positions', 'amount', (s) => s.unallocated.slots],
  ['Trips', 'count', (s) => s.trips], ['Total distance', 'km', (s) => s.distanceKm], ['Total driving time', 'hours', (s) => s.driveHours], ['Total operating time', 'hours', (s) => s.operatingHours],
  ['Final delivery', 'hours', (s) => s.finalDeliveryHours], ['Fleet completion (returns)', 'hours', (s) => s.fleetCompletionHours],
  ['Vehicle time utilisation', 'share', (s) => s.vehicleUtilisation], ['Mass capacity utilisation', 'share', (s) => s.massUtilisation],
];

const fmt = (kind: Kind, v: number | null): string => {
  if (v === null) return 'N/A';
  return kind === 'hours' ? fmtHours(v) : kind === 'share' ? fmtPct(v) : kind === 'km' ? `${fmtNum(v, 1)} km` : fmtNum(v, kind === 'amount' ? 2 : 0);
};
const fmtDiff = (kind: Kind, d: number | null): string => {
  if (d === null) return 'N/A';
  if (Math.abs(d) < 1e-9) return '0';
  const sign = d > 0 ? '+' : '−';
  return kind === 'share' ? `${sign}${fmtNum(Math.abs(d) * 100, 1)} points` : `${sign}${fmt(kind, Math.abs(d))}`;
};
const routeText = (e: Evaluation): string => (e.ok ? `${e.value.provenance.road} road, ${e.value.provenance.estimate} estimated, ${e.value.provenance.unavailable} unavailable` : 'N/A');

export interface CompareActions { exportScenario(s: Scenario): void; confirmDiscard(what: string): Promise<boolean> }

export function createCompareView(root: HTMLElement, app: App, actions: CompareActions): { setActive(on: boolean): void } {
  let active = false;
  let baseId = EDITOR;
  let otherId = EDITOR;
  let sensId = EDITOR;
  let sensType = '';
  let from = 0;
  let to = 6;
  let rows: SensitivityRow[] | null = null;
  let sensError = '';
  /** Name typed but not yet saved; null follows the editor's scenario name. */
  let draftName: string | null = null;
  let shown = app.state.scenario;

  const side = (id: string): SavedScenario => app.savedEntry(id) ?? app.currentSide();
  const options = (): [string, string][] => [
    [EDITOR, `Editor: ${app.state.scenario.name}`],
    ...app.state.library.map((e) => [e.scenario.id, `Saved: ${e.scenario.name}`] as [string, string]),
  ];

  /** True when the editor holds work that no saved entry has. */
  const unsaved = (): boolean => {
    const entry = app.savedEntry(app.state.scenario.id);
    return !entry || JSON.stringify(entry.scenario) !== JSON.stringify(app.state.scenario);
  };

  async function save(name: string): Promise<void> {
    const existing = app.savedEntry(app.state.scenario.id);
    if (!existing) { draftName = null; return app.saveCurrent(name, 'copy'); }
    const choice = await dialog('Update the saved scenario?', [h('p', {}, `“${existing.scenario.name}” is already saved. Update it, or keep it and save the editor as a new scenario?`)], [
      { label: 'Cancel', value: 'cancel' }, { label: 'Update', value: 'update' }, { label: 'Save as new', value: 'copy', primary: true }]);
    if (choice === 'copy' || choice === 'update') { draftName = null; app.saveCurrent(name, choice); }
  }

  async function open(id: string): Promise<void> {
    if (unsaved() && !(await actions.confirmDiscard('Open the saved scenario?'))) return;
    app.openSaved(id);
  }

  async function remove(id: string, name: string): Promise<void> {
    const choice = await dialog('Delete saved scenario?', [h('p', {}, `“${name}” will be removed from this browser. This cannot be undone.`)], [
      { label: 'Cancel', value: 'cancel' }, { label: 'Delete', value: 'ok', primary: true }]);
    if (choice === 'ok') app.deleteSaved(id);
  }

  function libraryCard(): HTMLElement {
    const name = h('input', { type: 'text', value: draftName ?? app.state.scenario.name, 'aria-label': 'Name for saved scenario', maxlength: '120' });
    name.addEventListener('input', () => { draftName = name.value; });
    const file = h('input', { type: 'file', accept: '.json,application/json', class: 'visually-hidden', 'aria-label': 'Import file into saved scenarios' });
    file.addEventListener('change', () => {
      const f = file.files?.[0];
      file.value = '';
      if (!f) return;
      if (f.size > LIMITS.fileBytes) return app.say('error', 'Import rejected: file is larger than 1 MiB.');
      f.text().then((t) => {
        const errs = app.importToLibrary(t);
        if (errs) app.say('error', `Import rejected: ${errs.slice(0, 3).join('; ')}`);
      }, () => app.say('error', 'Import rejected: the file could not be read.'));
    });
    const list = app.state.library.map((e) => {
      const s = e.scenario;
      const button = (label: string, run: () => void, cls = ''): HTMLElement => h('button', { type: 'button', class: `btn ${cls}`.trim(), 'aria-label': `${label} ${s.name}`, onclick: run }, label);
      return h('li', { class: 'saved' },
        h('div', {}, h('strong', {}, s.name), h('small', { class: 'muted' },
          ` ${s.sites.length} sites · ${s.fleet.reduce((n, v) => n + v.count, 0)} vehicles · ${s.settings.routingMode} routing${oldestCapture(e.routes) ? ` · road routes stored since ${(oldestCapture(e.routes) as string).slice(0, 10)}` : ''}`)),
        h('div', { class: 'btn-row' },
          button('Open', () => { void open(s.id); }), button('Duplicate', () => app.duplicateSaved(s.id)),
          button('Export', () => actions.exportScenario(s)), button('Delete', () => { void remove(s.id, s.name); }, 'danger')));
    });
    return h('section', { class: 'card' }, h('h3', {}, `Saved scenarios (${app.state.library.length}/${LIMITS.savedScenarios})`),
      h('p', { class: 'muted small' }, 'Saved copies stay in this browser. Open one to edit it, then save it again. Exported files contain inputs only: stored road distances are not exported.'),
      h('div', { class: 'save-row' }, name,
        h('button', { type: 'button', class: 'btn primary', onclick: () => { void save(name.value); } }, 'Save current'),
        h('button', { type: 'button', class: 'btn', onclick: () => file.click() }, icon('upload', 16), 'Import to list'), file),
      list.length ? h('ul', { class: 'saved-list' }, ...list) : h('p', { class: 'muted' }, 'Nothing saved yet. Save the current scenario, duplicate it, then open and change the copy.'));
  }

  function comparisonCard(): HTMLElement {
    const a = side(baseId);
    const b = side(otherId);
    const card = h('section', { class: 'card' }, h('h3', {}, 'Compare two scenarios'),
      h('div', { class: 'filters' },
        select('Baseline', options(), baseId, (v) => { baseId = v; render(); }),
        select('Comparison', options(), otherId, (v) => { otherId = v; render(); })),
      h('p', { class: 'muted small' }, 'Calculated here from stored road distances or straight-line estimates. No routing requests are sent.'));
    const c = compareScenarios(a, b);
    if (c.notes.length) card.append(h('ul', { class: 'warnings', 'aria-label': 'Differences in assumptions' }, ...c.notes.map((n) => h('li', {}, `⚠ ${n}`))));
    if (!c.baseline.ok || !c.other.ok) {
      if (!c.baseline.ok) card.append(h('div', { class: 'notice warn' }, `Baseline cannot be planned: ${c.baseline.error}`));
      if (!c.other.ok) card.append(h('div', { class: 'notice warn' }, `Comparison cannot be planned: ${c.other.error}`));
      return card;
    }
    const x = c.baseline.value.summary;
    const y = c.other.value.summary;
    card.append(table(['Metric', 'Baseline', 'Comparison', 'Difference', 'Change'], [
      ...ROWS.map(([label, kind, get]) => {
        const d = difference(get(x), get(y));
        return [label, fmt(kind, get(x)), fmt(kind, get(y)), fmtDiff(kind, d.absolute), kind === 'share' || d.percent === null ? 'N/A' : `${d.percent > 0 ? '+' : ''}${fmtNum(d.percent, 1)} %`];
      }),
      ['Route legs', routeText(c.baseline), routeText(c.other), '', ''],
    ]));
    card.append(h('p', { class: 'muted small' }, 'Vehicle time utilisation = operating time ÷ (fleet completion × active vehicles).'));

    const key = (siteId: string, itemId: string): string => `${siteId}|${itemId}`;
    const left = new Map(x.sites.map((s) => [key(s.siteId, s.itemId), s]));
    const right = new Map(y.sites.map((s) => [key(s.siteId, s.itemId), s]));
    const nameOf = (list: 'sites' | 'catalogue', id: string): string => (b.scenario[list].find((e) => e.id === id) ?? a.scenario[list].find((e) => e.id === id))?.name ?? id;
    const cell = (s: Summary['sites'][number] | undefined): string => (s ? `${s.delivered}/${s.requested}${s.delivered < s.requested ? ' ✕' : ' ✓'}` : 'no demand');
    card.append(h('h4', {}, 'Fulfilment by site and item (delivered / requested units)'),
      table(['Site', 'Item', 'Baseline', 'Comparison', 'Delivered difference'], [...new Set([...left.keys(), ...right.keys()])].sort().map((k) => {
        const [siteId, itemId] = k.split('|') as [string, string];
        const l = left.get(k);
        const r = right.get(k);
        return [nameOf('sites', siteId), nameOf('catalogue', itemId), cell(l), cell(r), fmtDiff('count', difference(l?.delivered ?? null, r?.delivered ?? null).absolute)];
      })));
    return card;
  }

  function sensitivityCard(): HTMLElement {
    const chosen = side(sensId);
    const types = chosen.scenario.fleet.map((v) => [v.id, `${v.name} (now ${v.count})`] as [string, string]);
    if (!types.some(([id]) => id === sensType)) sensType = types[0]?.[0] ?? '';
    const number = (label: string, value: number, apply: (v: number) => void): HTMLElement => {
      const input = h('input', { type: 'number', min: '0', max: String(LIMITS.vehicles), step: '1', value: String(value) });
      // drop the old table without a full re-render, which would pull focus back while tabbing on
      input.addEventListener('change', () => { apply(Number(input.value)); rows = null; input.closest('.card')?.querySelector('.table-wrap')?.remove(); });
      return h('label', { class: 'field' }, h('span', {}, label), input);
    };
    const run = (): void => {
      rows = null;
      sensError = '';
      try {
        rows = fleetSensitivity(chosen.scenario, chosen.routes, sensType, from, to);
      } catch (e) {
        if (!(e instanceof PlanningError)) throw e;
        sensError = e.message;
      }
      render();
    };
    const card = h('section', { class: 'card' }, h('h3', {}, 'Fleet sensitivity'),
      h('div', { class: 'filters' },
        select('Scenario', options(), sensId, (v) => { sensId = v; rows = null; render(); }),
        select('Vehicle type', types, sensType, (v) => { sensType = v; rows = null; render(); }),
        number('From count', from, (v) => { from = v; }), number('To count', to, (v) => { to = v; })),
      h('div', { class: 'btn-row' }, h('button', { type: 'button', class: 'btn primary', disabled: types.length === 0, onclick: run }, 'Run sensitivity')),
      h('p', { class: 'muted small' }, `Replans each count (at most ${MAX_SENSITIVITY_STEPS}) with the same routes. No routing requests. The scenario is not changed. Results are heuristic: more vehicles do not always shorten every time.`));
    if (sensError) card.append(h('div', { class: 'notice warn', role: 'alert' }, sensError));
    if (rows) {
      const longest = Math.max(0, ...rows.map((r) => (r.result.ok ? (r.result.value.summary.fleetCompletionHours ?? 0) : 0)));
      card.append(table(['Vehicles', 'Delivered kg', 'Unallocated kg', 'Trips', 'Final delivery', 'Fleet completion', 'Time utilisation'], rows.map((r) => {
        if (!r.result.ok) return [String(r.count), r.result.error, '', '', '', '', ''];
        const s = r.result.value.summary;
        const completion = h('div', {}, h('span', {}, fmt('hours', s.fleetCompletionHours)),
          h('div', { class: 'meter', 'aria-hidden': 'true' }, h('i', { style: `width:${longest > 0 ? ((s.fleetCompletionHours ?? 0) / longest) * 100 : 0}%` })));
        return [String(r.count), fmtNum(s.delivered.massKg), s.unallocated.massKg > 0 ? `${fmtNum(s.unallocated.massKg)} ✕` : '0', String(s.trips),
          fmt('hours', s.finalDeliveryHours), completion, fmtPct(s.vehicleUtilisation)];
      })));
    }
    return card;
  }

  function render(): void {
    if (active) keepFocus(root, build);
  }

  function build(): void {
    for (const id of [baseId, otherId, sensId]) {
      if (id === EDITOR || app.savedEntry(id)) continue;
      if (id === baseId) baseId = EDITOR;
      if (id === otherId) otherId = EDITOR;
      if (id === sensId) sensId = EDITOR;
    }
    clear(root);
    root.append(h('h2', { class: 'panel-title' }, 'Scenario comparison'), libraryCard(), comparisonCard(), sensitivityCard());
  }

  app.subscribe((e) => {
    if (e === 'structure' || e === 'values' || e === 'library' || e === 'plan') {
      rows = null; // inputs or stored routes may have changed
      if (app.state.scenario !== shown) { shown = app.state.scenario; draftName = null; }
      render();
    }
  });
  return {
    setActive(on) {
      active = on;
      // sensible first selection: the first saved scenario against the editor
      if (on && baseId === EDITOR && otherId === EDITOR) baseId = app.state.library[0]?.scenario.id ?? EDITOR;
      render();
    },
  };
}
