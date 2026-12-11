import { snapshotFor, type RouteSnapshot, type SnapshotLeg } from '../domain/comparison';
import { LIMITS, type Scenario } from '../domain/model';
import { parseScenarioText, validateScenario, type ValidationResult } from '../domain/validation';
import { OSRM_PROVIDER_ID } from './routing';

const KEY = 'reliefflow.scenario.v5';
/** Written by v0.2 and v0.3 (schema 2) and by v0.1 (schema 1); read for migration, never modified or removed. */
const LEGACY_KEYS = ['reliefflow.scenario.v4', 'reliefflow.scenario.v3', 'reliefflow.scenario.v2', 'reliefflow.scenario.v1'] as const;
const LIBRARY_KEY = 'reliefflow.library.v4';
/** Saved list of v0.2 and v0.3; read for migration, never modified or removed. */
const LEGACY_LIBRARY_KEYS = ['reliefflow.library.v3', 'reliefflow.library.v2', 'reliefflow.library.v1'] as const;
const THEME_KEY = 'reliefflow.theme';

export type ThemePref = 'system' | 'light' | 'dark';

/** Keys whose unreadable value could not be copied aside; they are not written again this session. */
const protectedKeys = new Set<string>();
const ASIDE_SLOTS = ['.invalid', '.invalid.2', '.invalid.3'] as const;

/** Copies an unreadable value to a free slot so a later save cannot destroy it. */
function setAside(key: string, raw: string): void {
  try {
    for (const slot of ASIDE_SLOTS) {
      const held = localStorage.getItem(key + slot);
      if (held === raw) return;
      if (held === null) { localStorage.setItem(key + slot, raw); return; }
    }
  } catch { /* handled below: the original is protected instead */ }
  protectedKeys.add(key);
}

function write(key: string, value: string): boolean {
  if (protectedKeys.has(key)) return false;
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function loadStored(): ValidationResult | null {
  try {
    const key = [KEY, ...LEGACY_KEYS].find((k) => localStorage.getItem(k) !== null);
    const raw = key === undefined ? null : localStorage.getItem(key);
    if (key === undefined || raw === null) return null;
    const result = parseScenarioText(raw);
    if (!result.ok) setAside(key, raw);
    return result;
  } catch {
    return null; // storage unavailable: caller falls back to the example
  }
}

export function saveStored(s: Scenario): boolean {
  return write(KEY, JSON.stringify(s));
}

/** A saved alternative. Routes are browser-local and never part of an exported scenario. */
export interface SavedScenario { scenario: Scenario; routes: RouteSnapshot }

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

function parseRoutes(scenario: Scenario, data: unknown): RouteSnapshot {
  if (!isRecord(data) || !isRecord(data.legs)) return { legs: {} };
  const legs: Record<string, SnapshotLeg> = {};
  for (const [k, v] of Object.entries(data.legs)) {
    // answers from another server or profile no longer apply
    if (!isRecord(v) || v.provider !== OSRM_PROVIDER_ID) continue;
    const capturedAt = typeof v.capturedAt === 'string' ? v.capturedAt.slice(0, 40) : '';
    if (v.status === 'unavailable') legs[k] = { status: 'unavailable', capturedAt, provider: OSRM_PROVIDER_ID };
    else if (v.status === 'road' && typeof v.distanceKm === 'number' && Number.isFinite(v.distanceKm) && v.distanceKm >= 0) legs[k] = { status: 'road', distanceKm: v.distanceKm, capturedAt, provider: OSRM_PROVIDER_ID };
  }
  return snapshotFor(scenario, { legs }); // drops anything not belonging to this scenario
}

export interface LibraryLoad { entries: SavedScenario[]; rejected: number }

export function loadLibrary(): LibraryLoad {
  let raw: string | null;
  let key: string = LIBRARY_KEY;
  try {
    raw = localStorage.getItem(LIBRARY_KEY);
    for (const legacy of LEGACY_LIBRARY_KEYS) {
      if (raw !== null) break;
      raw = localStorage.getItem(legacy);
      key = legacy;
    }
  } catch { return { entries: [], rejected: 0 }; }
  if (raw === null) return { entries: [], rejected: 0 };
  let list: unknown;
  try {
    const data: unknown = JSON.parse(raw);
    list = isRecord(data) ? data.entries : null;
  } catch {
    list = null;
  }
  if (!Array.isArray(list)) { setAside(key, raw); return { entries: [], rejected: 1 }; }
  const entries: SavedScenario[] = [];
  let rejected = Math.max(0, list.length - LIMITS.savedScenarios);
  for (const item of list.slice(0, LIMITS.savedScenarios) as unknown[]) {
    const result = isRecord(item) ? validateScenario(item.scenario) : null;
    if (isRecord(item) && result?.ok && !entries.some((e) => e.scenario.id === result.scenario.id)) {
      entries.push({ scenario: result.scenario, routes: parseRoutes(result.scenario, item.routes) });
    } else rejected++;
  }
  if (rejected > 0) setAside(key, raw);
  return { entries, rejected };
}

export function saveLibrary(entries: readonly SavedScenario[]): boolean {
  return write(LIBRARY_KEY, JSON.stringify({ entries }));
}

/** Calls `changed` when another tab writes the saved list, so this tab does not overwrite it with an old copy. */
export function onLibraryChange(changed: () => void): void {
  if (typeof window === 'undefined') return;
  window.addEventListener('storage', (e) => { if (e.key === LIBRARY_KEY) changed(); });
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
