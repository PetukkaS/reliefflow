import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/application/app';
import { scenario } from '../fixtures/helpers';

const V1_KEY = 'reliefflow.scenario.v1';
const V2_KEY = 'reliefflow.scenario.v2';
const LIB_KEY = 'reliefflow.library.v1';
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
    expect(app.state.scenario.schemaVersion).toBe(2);
    app.edited('values');
    expect(JSON.parse(store.get(V2_KEY) as string).schemaVersion).toBe(2);
    expect(store.get(V1_KEY)).toBe(v1Text);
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
  it('plans, saves and compares without any network request in estimate mode', async () => {
    const app = createApp();
    await app.plan();
    app.saveCurrent('Base', 'copy');
    app.openSaved(app.state.library[0]!.scenario.id);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
