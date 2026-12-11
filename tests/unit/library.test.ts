import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/application/app';
import { scenario } from '../fixtures/helpers';

const V1_KEY = 'reliefflow.scenario.v1';
const V2_LEGACY_KEY = 'reliefflow.scenario.v2';
const V3_LEGACY_KEY = 'reliefflow.scenario.v3'; // written by v0.4 (schema 3)
const V2_KEY = 'reliefflow.scenario.v4'; // the current scenario key (schema 4)
const LIB_LEGACY_KEY = 'reliefflow.library.v1';
const LIB_V2_KEY = 'reliefflow.library.v2'; // written by v0.4
const LIB_KEY = 'reliefflow.library.v3';
const v1Text = readFileSync(new URL('../fixtures/flood-relief-v1.json', import.meta.url), 'utf8');

let store: Map<string, string>;
const fetchSpy = vi.fn();
beforeEach(() => {
  store = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k),
  });
  vi.stubGlobal('fetch', fetchSpy);
});
afterEach(() => { vi.unstubAllGlobals(); fetchSpy.mockReset(); });

describe('browser data migration', () => {
  it('loads v0.1 data, writes the new key and leaves the old one untouched', () => {
    store.set(V1_KEY, v1Text);
    const app = createApp();
    expect(app.state.scenario.id).toBe('finland-flood-exercise');
    expect(app.state.scenario.schemaVersion).toBe(4);
    app.edited('values');
    expect(JSON.parse(store.get(V2_KEY) as string).schemaVersion).toBe(4);
    expect(store.get(V1_KEY)).toBe(v1Text);
  });
  it('reads data and saved scenarios of v0.2 and v0.3 once, writes new keys and leaves the old ones untouched', () => {
    const old = JSON.stringify({ ...scenario(), schemaVersion: 2, fleet: [{ ...scenario().fleet[0], maxSpeedKmh: undefined }] });
    const oldLibrary = JSON.stringify({ entries: [{ scenario: JSON.parse(old), routes: { legs: {} } }] });
    store.set(V2_LEGACY_KEY, old);
    store.set(LIB_LEGACY_KEY, oldLibrary);
    const app = createApp();
    expect(app.state.scenario.schemaVersion).toBe(4);
    expect(app.state.scenario.fleet[0]?.maxSpeedKmh).toBe(80);
    expect(app.state.library).toHaveLength(1);
    expect(app.state.library[0]?.scenario.fleet[0]?.maxSpeedKmh).toBe(80);
    app.edited('values');
    app.saveCurrent('Second', 'copy');
    expect(JSON.parse(store.get(V2_KEY) as string).schemaVersion).toBe(4);
    expect(JSON.parse(store.get(LIB_KEY) as string).entries).toHaveLength(2);
    expect(store.get(V2_LEGACY_KEY)).toBe(old);
    expect(store.get(LIB_LEGACY_KEY)).toBe(oldLibrary);
  });
  it('reads v0.4 data (schema 3, library v2) once, writes the new keys and leaves the old ones untouched', () => {
    const v3 = JSON.stringify({ ...scenario(), schemaVersion: 3 });
    const lib = JSON.stringify({ entries: [{ scenario: JSON.parse(v3), routes: { legs: {} } }] });
    store.set(V3_LEGACY_KEY, v3);
    store.set(LIB_V2_KEY, lib);
    const app = createApp();
    expect(app.state.scenario.schemaVersion).toBe(4);
    expect(app.state.library).toHaveLength(1);
    app.edited('values');
    app.saveCurrent('Another', 'copy');
    expect(JSON.parse(store.get(V2_KEY) as string).schemaVersion).toBe(4);
    expect(JSON.parse(store.get(LIB_KEY) as string).entries).toHaveLength(2);
    expect(store.get(V3_LEGACY_KEY)).toBe(v3);
    expect(store.get(LIB_V2_KEY)).toBe(lib);
  });
  it('sets unreadable data aside instead of destroying it', () => {
    store.set(V2_KEY, '{broken');
    store.set(LIB_KEY, JSON.stringify({ entries: [{ scenario: { nope: 1 } }, { scenario: scenario(), routes: { legs: { bad: 1 } } }] }));
    const app = createApp();
    expect(app.state.library.map((e) => e.scenario.id)).toEqual(['test']);
    expect(store.get(`${V2_KEY}.invalid`)).toBe('{broken');
    expect(store.get(`${LIB_KEY}.invalid`)).toContain('nope');
    expect(app.state.message?.kind).toBe('error');
  });
});

describe('unreadable data that cannot be copied aside', () => {
  it('is never written over', async () => {
    store.set(V2_KEY, '{broken');
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null, removeItem: () => undefined,
      setItem: (k: string, v: string) => { if (k.includes('.invalid')) throw new Error('quota'); store.set(k, v); },
    });
    vi.resetModules(); // the protection list lives for one page session
    const fresh = await import('../../src/application/app');
    const app = fresh.createApp();
    app.edited('values');
    expect(store.get(V2_KEY)).toBe('{broken');
    expect(app.state.storageOk).toBe(false);
  });
});

describe('saved scenarios', () => {
  it('saves, duplicates, edits independently, reopens and deletes', () => {
    const app = createApp();
    app.saveCurrent('Base', 'copy');
    const baseId = app.state.library[0]!.scenario.id;
    app.duplicateSaved(baseId);
    const copyId = app.state.library[1]!.scenario.id;
    expect(copyId).not.toBe(baseId);
    expect(app.state.library[1]!.scenario.name).toBe('Base (copy)');

    app.openSaved(copyId);
    app.state.scenario.sites[0]!.demand[0]!.quantity = 999;
    app.edited('values');
    expect(app.savedEntry(copyId)!.scenario.sites[0]!.demand[0]!.quantity).not.toBe(999); // not saved yet
    app.saveCurrent('Variant', 'update');
    expect(app.savedEntry(copyId)!.scenario.sites[0]!.demand[0]!.quantity).toBe(999);
    expect(app.savedEntry(baseId)!.scenario.sites[0]!.demand[0]!.quantity).not.toBe(999); // source unchanged

    expect(createApp().state.library.map((e) => e.scenario.name)).toEqual(['Base', 'Variant']); // persisted
    app.deleteSaved(baseId);
    expect(app.state.library.map((e) => e.scenario.id)).toEqual([copyId]);
  });
  it('imports v1 into the list without touching the editor and caps the list', () => {
    const app = createApp();
    const editing = JSON.stringify(app.state.scenario);
    expect(app.importToLibrary(v1Text)).toBeNull();
    expect(app.importToLibrary(v1Text)).toBeNull();
    expect(new Set(app.state.library.map((e) => e.scenario.id)).size).toBe(2);
    expect(app.importToLibrary('{')).not.toBeNull();
    expect(JSON.stringify(app.state.scenario)).toBe(editing);
    for (let i = 0; i < 30; i++) app.importToLibrary(v1Text);
    expect(app.state.library).toHaveLength(20);
  });
  it('refuses to save what could not be read back', () => {
    const app = createApp();
    app.state.scenario.fleet[0]!.count = 100;
    app.state.scenario.fleet[1]!.count = 100;
    app.saveCurrent('Too big', 'copy');
    expect(app.state.library).toEqual([]);
    expect(app.state.message).toMatchObject({ kind: 'error', text: expect.stringMatching(/Not saved/) });
  });
  it('does not report success when storage rejects the write', () => {
    const app = createApp();
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => { throw new Error('quota'); }, removeItem: () => undefined });
    app.saveCurrent('Q', 'copy');
    expect(app.state.message).toMatchObject({ kind: 'error', text: expect.stringMatching(/could not be written/) });
    app.duplicateSaved(app.state.library[0]?.scenario.id ?? '');
    expect(app.state.message?.kind).toBe('error');
  });
  it('gives restored and new scenarios an id no saved scenario uses', () => {
    const app = createApp();
    app.saveCurrent('Base', 'copy');
    for (const start of [() => app.loadExample('flood'), () => app.newScenario()]) {
      start();
      expect(app.savedEntry(app.state.scenario.id)).toBeUndefined();
      app.saveCurrent('Next', 'copy');
    }
    expect(app.state.library).toHaveLength(3);
  });
  it('picks up another tab’s saved list before writing again', () => {
    const listeners: ((e: { key: string }) => void)[] = [];
    vi.stubGlobal('window', { addEventListener: (_: string, fn: (e: { key: string }) => void) => listeners.push(fn) });
    const one = createApp();
    const two = createApp();
    one.saveCurrent('tab1', 'copy');
    for (const fn of listeners) fn({ key: LIB_KEY });
    two.saveCurrent('tab2', 'copy');
    expect(createApp().state.library.map((e) => e.scenario.name)).toEqual(['tab1', 'tab2']);
  });
  it('plans, saves and compares without any network request in estimate mode', async () => {
    const app = createApp();
    await app.plan();
    app.saveCurrent('Base', 'copy');
    app.openSaved(app.state.library[0]!.scenario.id);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
