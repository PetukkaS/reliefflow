import type { App } from '../application/app';
import { overlayEntries, TIME_BIN_HOURS, type OverlayEntry, type OverlayMode, type ServiceState } from '../domain/analysis';
import { clear, h, keepFocus } from './dom';
import type { MapView } from './map';
import { select, table } from './widgets';

/** Map overlay controls, legend and per-site values for the playback view; follows the playback clock. */

export const STATE_SYMBOL: Record<ServiceState, string> = { complete: '✓', partial: '◐', waiting: '○', never: '✕', 'no-demand': '–' };
const STATE_TEXT: Record<ServiceState, string> = {
  complete: 'Complete', partial: 'Partly delivered', waiting: 'Not yet delivered', never: 'Nothing planned', 'no-demand': 'No demand',
};
const MODES: [OverlayMode | 'off', string][] = [
  ['off', 'Off (numbered sites)'], ['first', 'Time to first delivery'], ['fraction', 'Time to a share of demand'], ['complete', 'Time to complete'],
  ['fulfilled', 'Demand fulfilled at playback time'], ['remaining', 'Remaining demand at playback time'], ['item', 'Item availability at playback time'],
];
const TIME_MODES: readonly string[] = ['first', 'fraction', 'complete'];
const TIME_LEGEND = [...TIME_BIN_HOURS.map((t, i) => (i === 0 ? `up to ${t} h` : `${TIME_BIN_HOURS[i - 1]} to ${t} h`)), `over ${TIME_BIN_HOURS[TIME_BIN_HOURS.length - 1]} h or never`];
const SHARE_LEGEND = ['all delivered', '75 % or more', '50 to 74 %', '1 to 49 %', 'nothing yet'];

export interface ServicePanel { update(timeSeconds: number): void; setActive(on: boolean): void }

export function createServicePanel(root: HTMLElement, app: App, map: MapView): ServicePanel {
  let mode: OverlayMode | 'off' = 'fulfilled';
  let itemId = '';
  let fraction = '0.5';
  let time = 0;
  let active = false;
  let lastKey = '';
  const results = h('div', {});
  const legendBox = h('div', {});

  function entries(): OverlayEntry[] | null {
    const { plan, scenario } = app.state;
    if (!plan || app.isStale() || mode === 'off') return null;
    const item = itemId || (mode === 'item' ? (scenario.catalogue[0]?.id ?? '') : '');
    return overlayEntries(scenario, plan, { mode, timeSeconds: time, itemId: item || undefined, fraction: Number(fraction) });
  }

  /** Redraws markers and the table only when a shown value changes. */
  function paint(force = false): void {
    const list = active ? entries() : null;
    const key = JSON.stringify(list);
    if (!force && key === lastKey) return;
    lastKey = key;
    keepFocus(results, () => show(list));
  }

  function show(list: OverlayEntry[] | null): void {
    map.setOverlay(list && new Map(list.map((e) => [e.siteId, { text: `${STATE_SYMBOL[e.state]} ${e.value}`, cls: `ov bin-${e.bin ?? 'none'}${e.incomplete ? ' incomplete' : ''}`, detail: `${STATE_TEXT[e.state]}. ${e.detail}` }])));
    clear(results);
    if (!list) return;
    const names = new Map(app.state.scenario.sites.map((s) => [s.id, s.name]));
    results.append(table(['Site', 'Value', 'Status', 'Detail'], list.map((e) => [
      names.get(e.siteId) ?? e.siteId, e.value, `${STATE_SYMBOL[e.state]} ${STATE_TEXT[e.state]}${e.incomplete ? ' · ! incomplete plan' : ''}`, e.detail,
    ]), (i) => app.select((list[i] as OverlayEntry).siteId), list.findIndex((e) => e.siteId === app.state.selectedSiteId)));
  }

  function renderLegend(): void {
    clear(legendBox);
    if (mode === 'off') return;
    const labels = TIME_MODES.includes(mode) ? TIME_LEGEND : SHARE_LEGEND;
    legendBox.append(
      h('h3', {}, 'Legend'),
      h('ul', { class: 'legend' }, ...labels.map((l, i) => h('li', {}, h('i', { class: `swatch bin-${i}`, 'aria-hidden': 'true' }), l))),
      h('ul', { class: 'legend' }, ...(Object.keys(STATE_SYMBOL) as ServiceState[]).map((k) => h('li', {}, `${STATE_SYMBOL[k]} ${STATE_TEXT[k]}`)),
        h('li', {}, h('i', { class: 'swatch incomplete', 'aria-hidden': 'true' }), 'dashed red edge and !: demand left unallocated')),
      h('p', { class: 'muted small' }, TIME_MODES.includes(mode)
        ? 'Marker value is the scheduled time (h:mm) from the start; the symbol shows what has arrived at the playback time.'
        : 'Values are the state at the playback time. Percentages use the least-delivered item; remaining demand without an item filter is mass in tonnes.'));
  }

  function render(): void {
    keepFocus(root, build);
  }

  function build(): void {
    clear(root);
    const { plan, scenario } = app.state;
    root.append(h('h2', { class: 'panel-title' }, 'Site service on the map'));
    if (!plan) { root.append(h('p', { class: 'muted' }, 'No plan yet. Press Plan, then use the playback bar.')); paint(true); return; }
    if (app.isStale()) { root.append(h('div', { class: 'notice warn', role: 'status' }, 'Out of date: press Plan to show site service levels.')); paint(true); return; }
    if (itemId && !scenario.catalogue.some((i) => i.id === itemId)) itemId = ''; // removed or from another scenario
    const itemOptions: [string, string][] = scenario.catalogue.map((i) => [i.id, i.name]);
    root.append(
      select('Overlay', MODES, mode, (v) => { mode = v as OverlayMode | 'off'; render(); }),
      mode === 'off' ? '' : select('Cargo item', mode === 'item' ? itemOptions : [['', 'All items'], ...itemOptions], itemId, (v) => { itemId = v; paint(); }),
      mode === 'fraction' ? select('Share of each item', [['0.25', '25 %'], ['0.5', '50 %'], ['0.75', '75 %'], ['0.9', '90 %'], ['1', '100 %']], fraction, (v) => { fraction = v; paint(); }) : '',
      legendBox, h('h3', {}, 'Sites'), results);
    if (plan.unallocated.length > 0) root.append(h('div', { class: 'notice warn' }, 'This plan is incomplete: some demand is unallocated and is never shown as completed.'));
    renderLegend();
    paint(true);
  }

  app.subscribe((e) => { if (e === 'plan' || e === 'structure' || e === 'values') { time = 0; render(); } else if (e === 'selection') paint(true); });
  render();
  return {
    update(timeSeconds) { time = timeSeconds; paint(); },
    setActive(on) { active = on; paint(true); },
  };
}
