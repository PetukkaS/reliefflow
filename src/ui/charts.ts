import type { Series } from '../domain/analysis';
import { PHASE_KINDS, type PhaseKind, type Trip } from '../domain/model';
import { h } from './dom';
import { fmtHours, fmtNum } from './format';

/** Dependency-free charts drawn from scheduled events. Text is set as text nodes only. */

export const PHASE_LABEL: Record<PhaseKind, string> = { load: 'Preparing and loading', outbound: 'Driving out', unload: 'Unloading', return: 'Driving back' };
const MAX_GANTT_TRIPS = 500;
const SVG = 'http://www.w3.org/2000/svg';

function s(tag: string, attrs: Record<string, string | number>, text?: string): SVGElement {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  if (text !== undefined) el.textContent = text;
  return el;
}

const legend = (entries: [cls: string, label: string][]): HTMLElement =>
  h('ul', { class: 'legend' }, ...entries.map(([cls, label]) => h('li', {}, h('i', { class: `swatch ${cls}`, 'aria-hidden': 'true' }), label)));

const timeAxis = (end: number): HTMLElement =>
  h('div', { class: 'gantt-axis', 'aria-hidden': 'true' }, ...[0, 0.25, 0.5, 0.75, 1].map((f) => h('span', { style: `left:${f * 100}%` }, fmtHours(end * f))));

/** One row per vehicle, one segment per non-zero phase, on a common time axis ending at `endHours`. */
export function gantt(trips: readonly Trip[], vehicleIds: readonly string[], endHours: number, siteName: (id: string) => string): HTMLElement {
  if (trips.length === 0 || endHours <= 0) return h('p', { class: 'muted' }, 'No scheduled trips for this selection.');
  const shown = trips.slice(0, MAX_GANTT_TRIPS);
  const rows = vehicleIds.map((id) => {
    const track = h('div', { class: 'gantt-track' });
    for (const t of shown) {
      if (t.vehicleInstanceId !== id) continue;
      for (const kind of PHASE_KINDS) {
        const p = t.phases[kind];
        if (p.endHours <= p.startHours) continue;
        const tip = `${t.id} to ${siteName(t.siteId)}: ${PHASE_LABEL[kind]}, ${fmtHours(p.startHours)} to ${fmtHours(p.endHours)}`;
        track.append(h('div', { class: `seg phase-${kind}`, title: tip, style: `left:${(p.startHours / endHours) * 100}%;width:${((p.endHours - p.startHours) / endHours) * 100}%` }));
      }
    }
    return h('div', { class: 'gantt-row' }, h('span', { class: 'gantt-label' }, id), track);
  });
  return h('div', { class: 'gantt-wrap' },
    legend(PHASE_KINDS.map((k) => [`phase-${k}`, PHASE_LABEL[k]])),
    h('div', { class: 'gantt', role: 'img', 'aria-label': `Vehicle timeline of ${shown.length} trips; exact times are in the phase table below` }, ...rows,
      h('div', { class: 'gantt-row' }, h('span', { class: 'gantt-label' }), timeAxis(endHours))),
    shown.length < trips.length ? h('p', { class: 'notice warn' }, `Showing the first ${MAX_GANTT_TRIPS} of ${trips.length} trips. Filter by vehicle or site to see others.`) : null);
}

const W = 640;
const H = 240;
const M = { left: 56, right: 14, top: 10, bottom: 26 };

/** Step chart of cumulative delivered (and remaining) amounts; steps occur exactly at delivery events. */
export function stepChart(series: Series, endHours: number, unit: string): HTMLElement {
  const { requested, points } = series;
  const delivered = points[points.length - 1]?.delivered ?? 0;
  const max = Math.max(requested ?? 0, delivered);
  if (max <= 0 || endHours <= 0) return h('p', { class: 'muted' }, max <= 0 ? `Nothing to chart: no ${unit} in this selection.` : 'Nothing is delivered in this selection.');
  const x = (hours: number): number => M.left + (hours / endHours) * (W - M.left - M.right);
  const y = (v: number): number => M.top + (1 - v / max) * (H - M.top - M.bottom);
  const path = (value: (delivered: number) => number): string => {
    let d = `M ${x(0)} ${y(value(0))}`;
    for (const p of points) d += ` H ${x(p.hours)} V ${y(value(p.delivered))}`;
    return `${d} H ${x(endHours)}`;
  };
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': `Cumulative delivered ${unit}: ${fmtNum(delivered, 1)}${requested === null ? '' : ` of ${fmtNum(requested, 1)} requested`}` });
  for (const f of [0, 0.25, 0.5, 0.75, 1]) {
    svg.append(s('line', { x1: M.left, x2: W - M.right, y1: y(max * f), y2: y(max * f), class: 'grid' }),
      s('text', { x: M.left - 6, y: y(max * f) + 4, 'text-anchor': 'end' }, fmtNum(max * f, max < 10 ? 1 : 0)),
      s('text', { x: x(endHours * f), y: H - 8, 'text-anchor': f === 0 ? 'start' : f === 1 ? 'end' : 'middle' }, fmtHours(endHours * f)));
  }
  svg.append(s('path', { d: path((v) => v), class: 'line delivered' }));
  if (requested !== null) svg.append(s('path', { d: path((v) => requested - v), class: 'line remaining' }));
  const cursor = s('line', { x1: 0, x2: 0, y1: M.top, y2: H - M.bottom, class: 'cursor', visibility: 'hidden' });
  svg.append(cursor);

  const readout = h('p', { class: 'muted small readout' }, 'Move the pointer over the chart for values at a time.');
  svg.addEventListener('pointermove', (e) => {
    const box = svg.getBoundingClientRect();
    const px = ((e as PointerEvent).clientX - box.left) * (W / box.width);
    const hours = Math.min(endHours, Math.max(0, ((px - M.left) / (W - M.left - M.right)) * endHours));
    let value = 0;
    for (const p of points) { if (p.hours > hours) break; value = p.delivered; }
    cursor.setAttribute('x1', String(x(hours)));
    cursor.setAttribute('x2', String(x(hours)));
    cursor.setAttribute('visibility', 'visible');
    readout.textContent = `At ${fmtHours(hours)}: delivered ${fmtNum(value, 1)} ${unit}${requested === null ? '' : `, remaining ${fmtNum(requested - value, 1)} ${unit}`}`;
  });

  const rows = points.map((p) => h('tr', {}, h('td', {}, fmtHours(p.hours)), h('td', {}, fmtNum(p.delivered, 2)), requested === null ? null : h('td', {}, fmtNum(requested - p.delivered, 2))));
  return h('div', {},
    legend(requested === null ? [['delivered', 'Delivered (cumulative)']] : [['delivered', 'Delivered (cumulative)'], ['remaining', 'Remaining demand']]),
    svg as unknown as HTMLElement, readout,
    h('details', { class: 'explain' }, h('summary', {}, `Delivery events as a table (${unit})`),
      h('div', { class: 'table-wrap', tabindex: '0' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Time'), h('th', { scope: 'col' }, 'Delivered'), requested === null ? null : h('th', { scope: 'col' }, 'Remaining'))),
        h('tbody', {}, ...rows)))));
}
