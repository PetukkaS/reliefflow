import { loadTheme, saveTheme, type ThemePref } from '../infrastructure/persistence';
import { h, icon } from './dom';

const dark = window.matchMedia('(prefers-color-scheme: dark)');

function apply(pref: ThemePref): void {
  const resolved = pref === 'system' ? (dark.matches ? 'dark' : 'light') : pref;
  document.documentElement.dataset.theme = resolved;
  document.documentElement.dataset.themePref = pref;
}

/** Light / dark / system switcher; preference persists, system mode follows the OS live. */
export function createThemeSwitch(): HTMLElement {
  let pref = loadTheme();
  apply(pref);
  dark.addEventListener('change', () => { if (pref === 'system') apply('system'); });
  const group = h('div', { class: 'segmented', role: 'group', 'aria-label': 'Colour theme' });
  const options: [ThemePref, string, string][] = [['system', 'auto', 'Follow system'], ['light', 'sun', 'Light'], ['dark', 'moon', 'Dark']];
  const buttons = options.map(([value, ico, label]) => {
    const b = h('button', { type: 'button', 'aria-label': label, title: label, 'aria-pressed': String(value === pref), onclick: () => {
      pref = value; saveTheme(value); apply(value);
      for (const [other, btn] of pairs) btn.setAttribute('aria-pressed', String(other === pref));
    } }, icon(ico, 16));
    return [value, b] as const;
  });
  const pairs = buttons;
  for (const [, b] of buttons) group.append(b);
  return group;
}
