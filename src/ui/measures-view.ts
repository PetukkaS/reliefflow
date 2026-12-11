import type { App } from '../application/app';
import { HORIZON_RANGE, PRIORITIES, SERVED_SHARE, type Measures, type TimeToShare } from '../domain/measures';
import { h } from './dom';
import { fmtHours, fmtNum } from './format';
import { PRIORITY_TEXT, table } from './widgets';

export const PROXY_UNIT = 'unit-hours';
export const PROXY_NOTE = 'Simple indicator, not a deprivation cost or a measure of harm.';

/** The horizon input shared by every view that shows service measures. */
export function horizonField(app: App): HTMLElement {
  const input = h('input', { type: 'number', min: String(HORIZON_RANGE.min), max: String(HORIZON_RANGE.max), step: '1', value: String(app.state.horizonHours), 'aria-label': 'Horizon (hours)' });
  input.addEventListener('change', () => {
    app.setHorizon(Number(input.value));
    input.value = String(app.state.horizonHours); // a refused value goes back to the one in use
  });
  return h('label', { class: 'field' }, h('span', {}, 'Horizon (hours)'), input);
}

export const proxyText = (unitHours: number): string => `${fmtNum(unitHours, 1)} ${PROXY_UNIT}`;

/** "not reached" is a result, never a missing value: the share was not met inside the horizon. */
export function timeText(t: TimeToShare, horizonHours: number): string {
  if (t.requested <= 0) return 'no demand';
  return t.hours === null ? `not reached within ${fmtNum(horizonHours)} h` : fmtHours(t.hours);
}

export function worstText(m: Measures, siteName: (id: string) => string): string {
  const w = m.worstSite;
  if (!w) return 'no demand';
  const last = w.lastDeliveryHours === null ? 'nothing delivered' : `last delivery ${fmtHours(w.lastDeliveryHours)}`;
  return `${siteName(w.siteId)}: ${w.delivered} of ${w.requested} units (${fmtNum(w.share * 100)} %) by ${fmtNum(m.horizonHours)} h, ${last}`;
}

/** The three measures side by side with no combined score. */
export function measuresBlock(app: App, m: Measures, siteName: (id: string) => string): HTMLElement {
  const share = `${fmtNum(SERVED_SHARE * 100)} %`;
  return h('section', { class: 'measures', 'aria-label': 'Service levels over the horizon' },
    h('h3', {}, `Service measures over ${fmtNum(m.horizonHours)} h`),
    h('div', { class: 'row2' }, horizonField(app)),
    h('p', { class: 'muted small' }, 'All demand is known at time 0. A unit counts as delivered when its trip finishes unloading. The three measures are shown separately and are not combined.'),
    h('dl', { class: 'measure-list' },
      h('dt', {}, `Waiting proxy (${PROXY_UNIT})`), h('dd', {}, proxyText(m.proxy.total.unitHours), h('small', {}, ` for ${m.proxy.total.requested} requested units. ${PROXY_NOTE}`)),
      h('dt', {}, `Time to ${share} delivered`), h('dd', {}, timeText(m.time90.all, m.horizonHours), h('small', {}, ' all requested units')),
      h('dt', {}, `Time to ${share} delivered, priority 1`), h('dd', {}, timeText(m.time90.priority1, m.horizonHours), h('small', {}, ' high-priority units only')),
      h('dt', {}, 'Worst-served site'), h('dd', {}, worstText(m, siteName), h('small', {}, ' lowest delivered share, then latest completion'))),
    table(['Priority', 'Requested units', `Waiting proxy (${PROXY_UNIT})`], [
      ...PRIORITIES.map((p) => [PRIORITY_TEXT[p], String(m.proxy.byPriority[p].requested), fmtNum(m.proxy.byPriority[p].unitHours, 1)]),
      ['Total', String(m.proxy.total.requested), fmtNum(m.proxy.total.unitHours, 1)],
    ]),
    h('p', { class: 'muted small' }, `A unit takes the more urgent of its site's and its cargo item's priority. An undelivered unit, or one delivered after the horizon, counts the full horizon.`));
}
