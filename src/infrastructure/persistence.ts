import { parseScenarioText } from '../domain/validation';
import type { Scenario } from '../domain/model';
import type { ValidationResult } from '../domain/validation';

const KEY = 'reliefflow.scenario.v1';
const THEME_KEY = 'reliefflow.theme';

export type ThemePref = 'system' | 'light' | 'dark';

export function loadStored(): ValidationResult | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw === null ? null : parseScenarioText(raw);
  } catch {
    return null; // storage unavailable: caller falls back to the example
  }
}

export function saveStored(s: Scenario): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
    return true;
  } catch {
    return false;
  }
}

export function clearStored(): void {
  try { localStorage.removeItem(KEY); } catch { /* storage unavailable; nothing to clear */ }
}

export function loadTheme(): ThemePref {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === 'light' || v === 'dark' || v === 'system' ? v : 'system';
  } catch {
    return 'system';
  }
}

export function saveTheme(t: ThemePref): void {
  try { localStorage.setItem(THEME_KEY, t); } catch { /* preference simply isn't persisted */ }
}

export function exportJson(s: Scenario): string {
  return JSON.stringify(s, null, 2);
}
