import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../../src/application/app';
import { usesBuiltInNetwork } from '../../src/application/network';
import { DEFAULT_CONDITION_FACTOR, LIMITS, type Scenario } from '../../src/domain/model';
import { answer, type NetworkCall } from '../../src/infrastructure/road-network';
import { A, B, C, mid, small } from '../fixtures/graphs';
import { item, scenario, truck } from '../fixtures/helpers';

const call: NetworkCall = async (req) => answer(small, req) as never;
const road = (over: Partial<Scenario> = {}): Scenario => scenario({
  depot: { id: 'depot', name: 'D', location: A }, catalogue: [item('a', 100, 1)], fleet: [truck('t', 1, 1000, 100, 100, 50)],
  sites: [{ id: 'c', name: 'C', location: C, demand: [{ itemId: 'a', quantity: 15 }], priority: 2 }],
  settings: { routingMode: 'road', loadMinutes: 0, unloadMinutes: 0 }, ...over,
});

beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });
});
afterEach(() => vi.unstubAllGlobals());

const newApp = () => {
  const app = createApp({ network: call });
  app.replaceScenario(road());
  return app;
};

describe('road condition tool', () => {
  it('starts with the documented assumptions and keeps factors inside the allowed range', () => {
    const app = newApp();
    expect(app.state.conditionTool).toEqual({ kind: 'damaged', factor: DEFAULT_CONDITION_FACTOR.damaged });
    expect(DEFAULT_CONDITION_FACTOR).toEqual({ damaged: 0.3, congested: 0.4 });
    app.setConditionTool({ kind: 'congested' });
    expect(app.state.conditionTool).toEqual({ kind: 'congested', factor: 0.4 }); // the kind brings its own default
    app.setConditionTool({ factor: 0.01 });
    expect(app.state.conditionTool.factor).toBe(0.05);
    app.setConditionTool({ factor: 7 });
    expect(app.state.conditionTool.factor).toBe(1);
    app.setConditionTool({ factor: 0.55 });
    expect(app.state.conditionTool.factor).toBe(0.55);
  });

  it('locates a road with its heading and one-way flag, and says when there is none', async () => {
    const app = newApp();
    const found = await app.locateRoad(mid(A, B), 100);
    expect(found).toMatchObject({ oneway: false, speedKmh: 50 });
    expect(found?.bearingDeg).toBeCloseTo(90, 0);
    expect(await app.locateRoad({ lat: 60.4, lon: 25 }, 100)).toBeNull();
    expect(app.state.message).toMatchObject({ kind: 'error', text: expect.stringContaining('No road') });
  });

  it('adds several conditions in a row with the tool settings, each invalidating the plan', async () => {
    const app = newApp();
    await app.plan();
    expect(app.state.plan).not.toBeNull();
    const revision = app.state.revision;
    const found = await app.locateRoad(mid(A, B), 100);
    expect(app.addCondition(found!, 90)).toBe(true);
    app.setConditionTool({ kind: 'congested' });
    expect(app.addCondition(found!, null)).toBe(true);
    expect(app.state.scenario.conditions).toMatchObject([
      { kind: 'damaged', factor: 0.3, bearingDeg: 90, name: 'Damaged road' },
      { kind: 'congested', factor: 0.4, bearingDeg: null, name: 'Congested road' },
    ]);
    expect(new Set(app.state.scenario.conditions!.map((c) => c.id)).size).toBe(2);
    expect(app.state.revision).toBe(revision + 2);
    expect(app.isStale()).toBe(true);
  });

  it('edits and removes conditions, and drops the list when it is empty', async () => {
    const app = newApp();
    const found = (await app.locateRoad(mid(A, B), 100))!;
    app.addCondition(found, 90);
    const id = app.state.scenario.conditions![0]!.id;
    app.updateCondition(id, { factor: 0.6, kind: 'congested' });
    expect(app.state.scenario.conditions![0]).toMatchObject({ kind: 'congested', factor: 0.6, name: 'Congested road' });
    app.updateCondition(id, { factor: 9 });
    expect(app.state.scenario.conditions![0]?.factor).toBe(1);
    app.removeCondition(id);
    expect(app.state.scenario.conditions).toBeUndefined();
    app.addCondition(found, null);
    app.clearConditions();
    expect(app.state.scenario.conditions).toBeUndefined();
  });

  it('refuses a condition beyond the limit', async () => {
    const app = newApp();
    const found = (await app.locateRoad(mid(A, B), 100))!;
    for (let i = 0; i < LIMITS.conditions; i++) expect(app.addCondition(found, null)).toBe(true);
    expect(app.addCondition(found, null)).toBe(false);
    expect(app.state.scenario.conditions).toHaveLength(LIMITS.conditions);
    expect(app.state.message?.text).toMatch(/At most 100 road conditions/);
  });

  it('a condition forces the built-in network and a plan with it takes longer, noting conditions that match no road', async () => {
    vi.stubGlobal('location', { hostname: 'localhost' });
    const s = road();
    expect(usesBuiltInNetwork(s)).toBe(false); // outside the built-in area, on the local machine: the external server
    expect(usesBuiltInNetwork({ ...s, conditions: [{ id: 'k', name: 'k', kind: 'damaged', location: A, factor: 0.5, bearingDeg: null }] })).toBe(true);
    vi.unstubAllGlobals();
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined, removeItem: () => undefined });

    const app = newApp();
    await app.plan();
    const open = app.state.plan!;
    const found = (await app.locateRoad(mid(A, B), 100))!;
    app.addCondition(found, 90);
    app.addCondition({ ...found, point: { lat: 60.4, lon: 25 } }, null); // not near any road
    await app.plan();
    const slow = app.state.plan!;
    expect(slow.metrics.totalDriveHours).toBeGreaterThan(open.metrics.totalDriveHours);
    expect(slow.metrics.totalDistanceKm).toBeCloseTo(open.metrics.totalDistanceKm, 9);
    expect(app.state.stats?.notes.join(' ')).toMatch(/1 road condition\(s\) are not near any road/);
    expect([...app.state.detours.keys()]).toEqual(['c']); // the open-network route is offered for comparison
  });

  it('straight-line estimates ignore conditions and say so', async () => {
    const app = newApp();
    app.replaceScenario(road({ settings: { routingMode: 'estimate', loadMinutes: 0, unloadMinutes: 0 } }));
    const found = (await app.locateRoad(mid(A, B), 100))!;
    app.addCondition(found, null);
    await app.plan();
    expect(app.state.stats?.notes.join(' ')).toMatch(/Road conditions are ignored by straight-line estimates/);
  });
});

describe('road network request checks', () => {
  it('rejects a vehicle speed outside the supported range instead of routing with it', () => {
    for (const speedKmh of [0, -5, Number.NaN, 141]) {
      expect(() => answer(small, { op: 'route', from: A, to: C, speedKmh, closures: [], conditions: [] })).toThrow(/km\/h/);
      expect(() => answer(small, { op: 'access', from: A, speedKmh, closures: [], conditions: [] })).toThrow(/km\/h/);
    }
    expect(answer(small, { op: 'route', from: A, to: C, speedKmh: 80, closures: [], conditions: [] })).toMatchObject({ kind: 'ok' });
  });
});
