import { snapshotFor, type RouteSnapshot, type SnapshotLeg } from '../domain/comparison';
import { LIMITS, type Scenario } from '../domain/model';
import { parseScenarioText, validateScenario, type ValidationResult } from '../domain/validation';

const KEY = 'reliefflow.scenario.v2';
/** Written by v0.1; read for migration and never modified or removed. */
const KEY_V1 = 'reliefflow.scenario.v1';
const LIBRARY_KEY = 'reliefflow.library.v1';
const THEME_KEY = 'reliefflow.theme';

export type ThemePref = 'system' | 'light' | 'dark';

/** Keeps an unreadable value aside so a later save cannot destroy it. */
function setAside(key: string, raw: string): void {
  try { localStorage.setItem(`${key}.invalid`, raw); } catch { /* storage full: the original stays until overwritten */ }
}

export function loadStored(): ValidationResult | null {
  try {
    const current = localStorage.getItem(KEY);
    const raw = current ?? localStorage.getItem(KEY_V1);
    if (raw === null) return null;
    const result = parseScenarioText(raw);
    if (!result.ok) setAside(current === null ? KEY_V1 : KEY, raw);
    return result;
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

/** A saved alternative. Routes are browser-local and never part of an exported scenario. */
export interface SavedScenario { scenario: Scenario; routes: RouteSnapshot }

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

function parseRoutes(scenario: Scenario, data: unknown): RouteSnapshot {
  if (!isRecord(data) || !isRecord(data.legs)) return { capturedAt: null, legs: {} };
  const legs: Record<string, SnapshotLeg> = {};
  for (const [k, v] of Object.entries(data.legs)) {
    if (!isRecord(v)) continue;
    if (v.status === 'unavailable') legs[k] = { status: 'unavailable' };
    else if (v.status === 'road' && typeof v.distanceKm === 'number' && Number.isFinite(v.distanceKm) && v.distanceKm >= 0) legs[k] = { status: 'road', distanceKm: v.distanceKm };
  }
  const capturedAt = typeof data.capturedAt === 'string' ? data.capturedAt.slice(0, 40) : null;
  return snapshotFor(scenario, { capturedAt, legs }); // drops anything not belonging to this scenario
}

export interface LibraryLoad { entries: SavedScenario[]; rejected: number }

export function loadLibrary(): LibraryLoad {
  let raw: string | null;
  try { raw = localStorage.getItem(LIBRARY_KEY); } catch { return { entries: [], rejected: 0 }; }
  if (raw === null) return { entries: [], rejected: 0 };
  let list: unknown;
  try {
    const data: unknown = JSON.parse(raw);
    list = isRecord(data) ? data.entries : null;
  } catch {
    list = null;
  }
  if (!Array.isArray(list)) { setAside(LIBRARY_KEY, raw); return { entries: [], rejected: 1 }; }
  const entries: SavedScenario[] = [];
  let rejected = Math.max(0, list.length - LIMITS.savedScenarios);
  for (const item of list.slice(0, LIMITS.savedScenarios) as unknown[]) {
    const result = isRecord(item) ? validateScenario(item.scenario) : null;
    if (isRecord(item) && result?.ok && !entries.some((e) => e.scenario.id === result.scenario.id)) {
      entries.push({ scenario: result.scenario, routes: parseRoutes(result.scenario, item.routes) });
    } else rejected++;
  }
  if (rejected > 0) setAside(LIBRARY_KEY, raw);
  return { entries, rejected };
}

export function saveLibrary(entries: readonly SavedScenario[]): boolean {
  try {
    localStorage.setItem(LIBRARY_KEY, JSON.stringify({ entries }));
    return true;
  } catch {
    return false;
  }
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
