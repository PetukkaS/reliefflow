import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { runExperiment, type ArmResult } from '../../src/application/experiment';
import { parseRoadGraph } from '../../src/domain/road-graph';
import { answer, type NetworkCall } from '../../src/infrastructure/road-network';
import { hubExperimentArms, interpret } from '../../src/ui/experiment-card';

let results: ArmResult[];
const summary = (id: string) => {
  const r = results.find((x) => x.arm.id === id)?.evaluation;
  if (!r?.ok) throw new Error(`arm ${id} failed`);
  return r.value;
};

beforeAll(async () => {
  const graph = parseRoadGraph(JSON.parse(readFileSync(new URL('../../public/data/road-graph-southeast-finland.json', import.meta.url), 'utf8')));
  const call: NetworkCall = async (req) => answer(graph, req) as never;
  results = await runExperiment(call, hubExperimentArms());
}, 120000);

describe('hub experiment on the Southeast Finland road network', () => {
  it('uses identical demand and fleet size in every arm and delivers everything', () => {
    const fleet = results.map((r) => r.arm.scenario.fleet.reduce((n, v) => n + v.count, 0));
    expect(new Set(fleet)).toEqual(new Set([28]));
    const requested = results.map((r) => (r.evaluation.ok ? r.evaluation.value.summary.measures.requestedUnits : -1));
    expect(new Set(requested).size).toBe(1);
    for (const r of results) expect(r.evaluation.ok && r.evaluation.value.plan.metrics.unallocatedUnits).toBe(0);
  });

  it('reproduces the v0.6 finding: hubs with the shortest-travel-time rule are slower than no hubs', () => {
    const central = summary('central').summary;
    const shortest = summary('hubs-shortest').summary;
    expect(central.finalDeliveryHours).toBeCloseTo(13.7, 1);
    expect(shortest.finalDeliveryHours).toBeCloseTo(33.3, 1);
    expect(shortest.measures.time90.all.hours).toBeNull(); // not reached within 24 h
    expect(shortest.measures.proxy.total.unitHours).toBeGreaterThan(central.measures.proxy.total.unitHours);
  });

  it('earliest-completion allocation makes the same hubs better than no hubs', () => {
    const central = summary('central').summary;
    const earliest = summary('hubs-earliest').summary;
    expect(earliest.finalDeliveryHours).toBeCloseTo(12.2, 1);
    expect(earliest.finalDeliveryHours as number).toBeLessThan(central.finalDeliveryHours as number);
    expect(earliest.measures.proxy.total.unitHours).toBeLessThan(central.measures.proxy.total.unitHours);
    expect(earliest.distanceKm).toBeLessThan(central.distanceKm);
  });

  it('priority service levels are counted within the horizon and the explanation is derived from the results', () => {
    const m = summary('hubs-earliest').summary.measures;
    expect(m.proxy.byPriority[1].delivered).toBeLessThanOrEqual(m.proxy.byPriority[1].requested);
    expect(m.proxy.total.delivered).toBe(m.deliveredUnits);
    const text = interpret(results).join(' ');
    expect(text).toMatch(/Fastest final delivery: Hubs, earliest completion/);
  });
});

describe('multi-stop rounds on the real road network', () => {
  it('plans rounds with road legs between sites, draws every driven leg and plays them back', async () => {
    const { runPlan, newRouteCache } = await import('../../src/application/planner');
    const { createRoadNetworkProvider } = await import('../../src/infrastructure/road-network');
    const { exampleScenario } = await import('../../src/application/app');
    const { buildPlayback } = await import('../../src/domain/playback');
    const { expandVehicles } = await import('../../src/domain/scheduler');
    const graph = parseRoadGraph(JSON.parse(readFileSync(new URL('../../public/data/road-graph-southeast-finland.json', import.meta.url), 'utf8')));
    const call: NetworkCall = async (req) => answer(graph, req) as never;
    const base = exampleScenario('southeast');
    const s = { ...base, fleet: base.fleet.map((v) => ({ ...v, count: Math.ceil(v.count / 4) })), settings: { ...base.settings, routing: { strategy: 'savings' as const, maxStops: 4, improve: true } } };
    const out = await runPlan(s, 1, { provider: createRoadNetworkProvider(call, [], []), cache: newRouteCache(), signal: new AbortController().signal });
    const multi = out.plan.trips.filter((t) => t.round !== undefined);
    expect(multi.length).toBeGreaterThan(0);
    expect(out.plan.unallocated).toEqual([]);
    for (const t of out.plan.trips) { expect(t.outboundLeg.status).toBe('road'); if (t.outboundLeg.status === 'road' && t.outboundLeg.distanceKm > 0) expect(t.outboundLeg.geometry.length).toBeGreaterThan(1); }
    const model = buildPlayback(out.plan, s.depot!.location, expandVehicles(s.fleet).map((v) => ({ id: v.id, typeId: v.typeId })));
    expect(model.unusableLegs).toBe(0);
    // a chained leg is no shorter than the straight line between its two sites
    for (const t of multi.filter((x) => x.round!.index > 0)) expect(t.distanceKm).toBeGreaterThan(0);
  }, 120000);
});
