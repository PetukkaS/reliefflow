import type { UtilisationMetric } from '../domain/model';
import { h } from './dom';
import { fmtNum, fmtPct } from './format';

export function kpi(label: string, value: string, sub = ''): HTMLElement {
  return h('div', { class: 'kpi' }, h('span', { class: 'kpi-label' }, label), h('strong', {}, value), sub ? h('small', {}, sub) : null);
}

export function utilisationBar(label: string, metric: UtilisationMetric, unit: string): HTMLElement {
  const { used, capacity, ratio } = metric;
  return h('div', { class: 'util' },
    h('div', { class: 'util-head' }, h('span', {}, label), h('strong', {}, fmtPct(ratio))),
    h('div', { class: 'meter', role: 'img', 'aria-label': `${label} utilisation ${fmtPct(ratio)}` }, h('i', { style: `width:${Math.min(100, (ratio ?? 0) * 100)}%` })),
    h('small', {}, capacity > 0 ? `${fmtNum(used, 1)} of ${fmtNum(capacity, 1)} ${unit} across trips` : 'No modelled capacity (N/A)'));
}

export function table(head: string[], rows: (HTMLElement | string)[][], onRow?: (i: number) => void, activeRow = -1): HTMLElement {
  const tb = h('tbody');
  rows.forEach((r, i) => {
    const tr = h('tr', { class: i === activeRow ? 'active' : '' });
    r.forEach((c, ci) => {
      const td = h('td', {});
      if (ci === 0 && onRow) td.append(h('button', { type: 'button', class: 'link', 'aria-pressed': String(i === activeRow), onclick: () => onRow(i) }, c));
      else td.append(typeof c === 'string' ? document.createTextNode(c) : c);
      tr.append(td);
    });
    tb.append(tr);
  });
  return h('div', { class: 'table-wrap', tabindex: '0' }, h('table', {}, h('thead', {}, h('tr', {}, ...head.map((x) => h('th', { scope: 'col' }, x)))), tb));
}

export function select(label: string, options: readonly (readonly [value: string, text: string])[], value: string, onChange: (v: string) => void): HTMLElement {
  const el = h('select', { 'aria-label': label }, ...options.map(([v, t]) => h('option', { value: v }, t)));
  el.value = options.some(([v]) => v === value) ? value : (options[0]?.[0] ?? '');
  el.addEventListener('change', () => onChange(el.value));
  return h('label', { class: 'field' }, h('span', {}, label), el);
}

export const PRIORITY_OPTIONS = [['1', 'High'], ['2', 'Normal'], ['3', 'Low']] as const;
export const PRIORITY_TEXT: Record<1 | 2 | 3, string> = { 1: 'High', 2: 'Normal', 3: 'Low' };
