import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { exampleScenario } from '../../src/application/app';
import { evaluateNominal } from '../../src/application/network-design';
import { evaluateRobust, runDesign } from '../../src/application/optimization';
import { inlinePool } from '../../src/application/simulation-pool';
import type { Scenario } from '../../src/domain/model';
import { applyConfiguration, baselineConfiguration, configurationErrors } from '../../src/domain/optimize/configuration';
import { sampleFrom } from '../../src/domain/optimize/evaluation';
import { drawRealization } from '../../src/domain/stochastic';
import { answer } from '../../src/infrastructure/road-network';
import { DEFAULT_DESIGN_OPTIONS } from '../../src/domain/optimize/stage1';
import { parseRoadGraph, type RoadGraph } from '../../src/domain/road-graph';

let graph: RoadGraph;
beforeAll(() => { graph = parseRoadGraph(JSON.parse(readFileSync(new URL('../../public/data/road-graph-southeast-finland.json', import.meta.url), 'utf8'))); });
const place = (id: string, name: string, lat: number, lon: number, cost: number, existing = false) => ({ id, name, location: { lat, lon }, existing, suitable: true, cost, storage: { massKg: 60000, volumeM3: 400, palletSlots: 150 } });
function designed(): Scenario {
  const s = exampleScenario('southeast-hubs');
  return { ...s, design: { candidates: [place('hub-kouvola', 'Kouvola hub', 60.88, 26.7, 40), place('hub-lappeenranta', 'Lappeenranta hub', 61.05, 28.19, 40), place('c-kotka', 'Kotka hub', 60.47, 26.95, 35), place('c-mikkeli', 'Mikkeli hub', 61.69, 27.27, 45), place('c-porvoo', 'Porvoo hub', 60.4, 25.66, 30)], minHubs: 1, maxHubs: 3, vehicleCosts: s.fleet.map((v) => ({ typeId: v.id, fixed: 100, perKm: 1.2, perHour: 30 })) } };
}

const signal = new AbortController().signal;
const opts = { ...DEFAULT_DESIGN_OPTIONS, counts: [2, 3], shortlist: 2, maxEvaluations: 4 };

describe('two-stage design run on the Southeast Finland network', () => {
  it('proposes, plans and ranks configurations; every vehicle and unit is conserved', async () => {
    const s = designed();
    const run = await runDesign(inlinePool(graph), s, opts, 24, signal);
    expect(run.evaluations.length).toBeGreaterThanOrEqual(3);
    expect(run.baseline.id).toBe('baseline');
    expect(run.baseline.feasible).toBe(true);
    for (const e of run.evaluations) { expect(e.error).toBeUndefined(); expect(e.nominal?.requested).toBeGreaterThan(0); }
    expect(run.evaluations.some((e) => e.id.startsWith('depot/'))).toBe(true);
    // every shortlisted configuration passes the hard checks and conserves the fleet
    for (const p of run.stage1.proposals) {
      expect(configurationErrors(s, p.config)).toEqual([]);
      expect(applyConfiguration(s, p.config).fleet.reduce((n, v) => n + v.count, 0)).toBe(s.fleet.reduce((n, v) => n + v.count, 0));
    }
    expect(run.stage1.facility.every((f) => typeof f.solution.exact === 'boolean')).toBe(true);
  }, 300000);

  it('gives the same results with one or three workers', async () => {
    const s = designed();
    const one = await runDesign(inlinePool(graph, 1), s, opts, 24, signal);
    const three = await runDesign(inlinePool(graph, 3), s, opts, 24, signal);
    expect(JSON.stringify(three.evaluations)).toBe(JSON.stringify(one.evaluations));
  }, 300000);

  it('finite-stock experiments conserve stock: dispatched plus remaining equals the fixed total, per item', async () => {
    const s = designed();
    const run = await runDesign(inlinePool(graph), s, { ...opts, finite: { cover: 1.1, strategies: ['proportional', 'central'] } }, 24, signal);
    expect(run.stage1.proposals.some((p) => p.config.stock)).toBe(true);
    for (const p of run.stage1.proposals.slice(0, 4)) {
      const applied = applyConfiguration(s, p.config);
      const total = (id: string): number => (applied.depotStock?.find((l) => l.itemId === id)?.quantity ?? 0) + (applied.hubs ?? []).reduce((n, h) => n + (h.stock.find((l) => l.itemId === id)?.quantity ?? 0), 0);
      for (const it of s.catalogue) expect(total(it.id)).toBe(Math.ceil(1.1 * s.sites.reduce((n, x) => n + (x.demand.find((d) => d.itemId === it.id)?.quantity ?? 0), 0)));
    }
    const finiteEval = run.evaluations.find((e) => e.id !== 'baseline' && e.prepositioned !== null);
    expect(finiteEval?.nominal).toBeTruthy();
    // finite stock can leave demand unserved; it is reported, never invented
    expect(finiteEval?.nominal ? finiteEval.nominal.delivered <= finiteEval.nominal.requested : false).toBe(true);
  }, 300000);

  it('can be cancelled', async () => {
    const c = new AbortController();
    const pending = runDesign(inlinePool(graph), designed(), opts, 24, c.signal);
    c.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  }, 60000);

  it('reports a configuration that cannot be planned as an error result', async () => {
    const s = designed();
    const call = (req: Parameters<typeof answer>[1]) => Promise.resolve(answer(graph, req) as never);
    const bad = { ...baselineConfiguration(s), id: 'bad', fleet: [] };
    const e = await evaluateNominal(call as never, s, bad);
    expect(e.feasible).toBe(false);
    expect(e.error).toMatch(/vehicles assigned/);
  }, 60000);
});

describe('matched Monte Carlo evaluation of configurations', () => {
  const model = { scenarioSeed: 3, simulationSeed: 9, realizations: 4, links: { sectionKm: 10, probability: 0.03, bridgeProbability: 0.1 }, vehicles: { probability: 0.1 }, hubStock: { probability: 0.3, loss: 0.5 } };
  it('uses the same realizations for every configuration, keeps failed plans, and does not depend on the worker count', async () => {
    const s = designed();
    const run = await runDesign(inlinePool(graph), s, { ...opts, shortlist: 1, maxEvaluations: 1 }, 24, signal);
    const configs = [baselineConfiguration(s), ...run.stage1.proposals.filter((p) => run.evaluations.some((e) => e.id === p.config.id)).map((p) => p.config)];
    const a = await evaluateRobust(inlinePool(graph, 1), s, configs, run.evaluations, model, 24, signal);
    const b = await evaluateRobust(inlinePool(graph, 3), s, configs, run.evaluations, model, 24, signal);
    expect(JSON.stringify(b)).toBe(JSON.stringify(a));
    const sizes = a.filter((e) => e.sample).map((e) => e.sample?.length);
    expect(sizes.length).toBeGreaterThanOrEqual(2);
    expect(new Set(sizes).size).toBe(1);
    expect(sizes[0]).toBe(model.realizations);
  }, 600000);
  it('counts a failed realization as a total failure of service', () => {
    const s = designed();
    const sample = sampleFrom([{ index: 0, ok: false, error: 'no plan', fired: [] }], s, 24);
    expect(sample[0]?.delivered).toBe(0);
    expect(sample[0]?.requested).toBeGreaterThan(0);
    expect(sample[0]?.t90).toBeNull();
  });
  it('vehicle outage draws are shared by configurations that split the same fleet differently', () => {
    const s = designed();
    const u = { scenarioSeed: 1, simulationSeed: 5, realizations: 1, vehicles: { probability: 0.4 } };
    const split = applyConfiguration(s, { ...baselineConfiguration(s), fleet: s.fleet.flatMap((v) => (v.count >= 2 ? [{ typeId: v.id, home: null, count: 1 }, { typeId: v.id, home: 'hub-kouvola', count: v.count - 1 }] : [{ typeId: v.id, home: v.home ?? null, count: v.count }])) });
    for (let i = 0; i < 12; i++) {
      const lost = (sc: Scenario, base: string): number => Object.entries(drawRealization(sc, u, [], i).vehicleLoss).filter(([k]) => k === base || k.startsWith(`${base}-at-`)).reduce((n, [, q]) => n + q, 0);
      expect(lost(split, 'heavy-truck')).toBe(lost(s, 'heavy-truck'));
    }
  });
});
