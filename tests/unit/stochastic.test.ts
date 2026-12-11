import { describe, expect, it } from 'vitest';
import type { Link } from '../../src/domain/links';
import type { Scenario, Uncertainty } from '../../src/domain/model';
import { applyRealization, distribution, drawRealization, failedMetrics, generatedZones, keyedFactor, keyedNormal, keyedUniform, pairedDifference, summariseRuns, type CaseMetrics, type CaseResult } from '../../src/domain/stochastic';
import { validateScenario } from '../../src/domain/validation';
import { exampleScenario } from '../../src/application/app';

const links: Link[] = Array.from({ length: 40 }, (_, i) => ({ id: `e${i}`, name: `Road ${i}`, bridge: i % 4 === 0, location: { lat: 60.9 + i * 0.01, lon: 25.6 + i * 0.01 }, uses: 1, lengthKm: 1 }));
const base = (): Scenario => exampleScenario('southeast-hubs');
const model: Uncertainty = { scenarioSeed: 3, simulationSeed: 11, realizations: 10, links: { sectionKm: 10, probability: 0.2, bridgeProbability: 0.4 }, vehicles: { probability: 0.2 }, demand: { sigma: 0.3 }, handling: { sigma: 0.2 }, travelTime: { sigma: 0.1 } };

describe('keyed random numbers', () => {
  it('are pure functions of the seed and the keys', () => {
    expect(keyedUniform(5, 'a', 1)).toBe(keyedUniform(5, 'a', 1));
    expect(keyedUniform(5, 'a', 1)).not.toBe(keyedUniform(6, 'a', 1));
    expect(keyedUniform(5, 'a', 1)).not.toBe(keyedUniform(5, 'a', 2));
    expect(keyedUniform(5, 'ab', 'c')).not.toBe(keyedUniform(5, 'a', 'bc'));
  });
  it('are uniform and normal enough for Monte Carlo use', () => {
    const u = Array.from({ length: 20000 }, (_, i) => keyedUniform(1, 'u', i));
    expect(Math.min(...u)).toBeGreaterThan(0);
    expect(Math.max(...u)).toBeLessThan(1);
    expect(u.reduce((a, b) => a + b, 0) / u.length).toBeCloseTo(0.5, 1);
    const bins = Array.from({ length: 10 }, () => 0);
    for (const x of u) bins[Math.floor(x * 10)]++;
    for (const b of bins) expect(Math.abs(b - 2000)).toBeLessThan(200);
    const z = Array.from({ length: 20000 }, (_, i) => keyedNormal(1, 'z', i));
    const mean = z.reduce((a, b) => a + b, 0) / z.length;
    const sd = Math.sqrt(z.reduce((a, b) => a + (b - mean) ** 2, 0) / z.length);
    expect(mean).toBeCloseTo(0, 1);
    expect(sd).toBeCloseTo(1, 1);
    const f = Array.from({ length: 20000 }, (_, i) => keyedFactor(0.3, 1, 'f', i));
    expect(f.reduce((a, b) => a + b, 0) / f.length).toBeCloseTo(1, 1);
  });
});

describe('realizations', () => {
  it('are reproducible, differ with the simulation seed and are matched across configurations', () => {
    const a = drawRealization(base(), model, links, 4);
    expect(drawRealization(base(), model, links, 4)).toEqual(a);
    expect(drawRealization(base(), { ...model, simulationSeed: 12 }, links, 4)).not.toEqual(a);
    expect(drawRealization(base(), { ...model, scenarioSeed: 99 }, links, 4)).toEqual(a); // the scenario seed only shapes generated zones
    // a configuration with more vehicles meets the same failures for the vehicles both have
    const bigger = base();
    bigger.fleet = bigger.fleet.map((v) => ({ ...v, count: v.count + 5 }));
    const small = drawRealization(base(), { ...model, vehicles: { probability: 0.5 } }, links, 2);
    const big = drawRealization(bigger, { ...model, vehicles: { probability: 0.5 } }, links, 2);
    for (const [id, lost] of Object.entries(small.vehicleLoss)) expect(big.vehicleLoss[id] ?? 0).toBeGreaterThanOrEqual(lost);
  });
  it('fail links at about the stated rate', () => {
    let sections = 0, bridges = 0;
    for (let i = 0; i < 400; i++) {
      for (const f of drawRealization(base(), model, links, i).fired) { if (f.startsWith('bridge')) bridges++; else if (f.startsWith('road')) sections++; }
    }
    const nb = links.filter((l) => l.bridge).length;
    expect(bridges / (400 * nb)).toBeGreaterThan(0.35);
    expect(bridges / (400 * nb)).toBeLessThan(0.45);
    expect(sections / (400 * (links.length - nb))).toBeGreaterThan(0.17);
    expect(sections / (400 * (links.length - nb))).toBeLessThan(0.23);
  });
  it('draw correlated zones once per zone', () => {
    const zoned: Uncertainty = { scenarioSeed: 2, simulationSeed: 5, realizations: 5, randomZones: { count: 1, radiusKm: 300, probability: 0.5, effect: 'close', share: 1, factor: 0.4 } };
    expect(generatedZones(zoned, links)).toHaveLength(1);
    let hit = 0;
    for (let i = 0; i < 100; i++) {
      const r = drawRealization(base(), zoned, links, i);
      if (r.fired.some((f) => f.startsWith('zone:'))) { hit++; expect(r.closures.length).toBe(links.length); } else expect(r.closures).toHaveLength(0);
    }
    expect(hit).toBeGreaterThan(30);
    expect(hit).toBeLessThan(70);
    expect(generatedZones(zoned, links)).toEqual(generatedZones({ ...zoned, simulationSeed: 99 }, links)); // structure ignores the simulation seed
  });
  it('apply to the scenario without breaking its structure', () => {
    const s = base();
    const hub = s.hubs?.[0];
    if (!hub) throw new Error('example has no hub');
    const r = { ...drawRealization(s, {} as Uncertainty, [], 0), hubDown: [hub.id], demandScale: { [`${s.sites[0]?.id}|${s.sites[0]?.demand[0]?.itemId}`]: 2 }, closedSites: [s.sites[1]?.id as string], closures: [{ lat: 60.9, lon: 25.6 }], vehicleLoss: { [s.fleet[0]?.id as string]: 1 } };
    const d = applyRealization(s, r);
    expect(d.hubs?.find((x) => x.id === hub.id)?.stock).toEqual([]);
    expect(d.fleet.filter((v) => v.home === hub.id).every((v) => v.count === 0)).toBe(true);
    expect((s.sites[0]?.demand[0]?.quantity ?? 0) * 2).toBe(d.sites[0]?.demand[0]?.quantity);
    expect(d.closures?.some((c) => c.kind === 'site')).toBe(true);
    expect(d.closures?.some((c) => c.kind === 'road')).toBe(true);
    expect(s.hubs?.find((x) => x.id === hub.id)?.stock.length).toBeGreaterThan(0); // the input is not changed
    expect(validateScenario(JSON.parse(JSON.stringify(d))).ok).toBe(true);
  });
});

describe('statistics', () => {
  it('treat "not reached" as worse than any number and say so', () => {
    const d = distribution([1, 2, 3, 4, null]);
    expect(d.n).toBe(5);
    expect(d.censored).toBe(1);
    expect(d.mean).toBe(2.5);
    expect(d.p50).toBe(3);
    expect(d.p90).toBeNull();
    expect(d.worst).toBeNull();
    expect(d.cvar95).toBeNull();
    const e = distribution(Array.from({ length: 100 }, (_, i) => i + 1));
    expect(e.p50).toBe(50);
    expect(e.p90).toBe(90);
    expect(e.p95).toBe(95);
    expect(e.cvar95).toBeCloseTo(98, 5); // mean of 96..100
    expect(distribution([])).toMatchObject({ n: 0, mean: null, p50: null });
  });
  it('count failed realizations as no service and list them', () => {
    const s = base();
    const good = (hours: number): CaseResult => ({ index: 0, ok: true, fired: [], metrics: { ...failedMetrics(s, 24), finalHours: hours, t90: hours, t90p1: hours, unmet: 0, proxy: 100, worstShare: 1, sites: s.sites.map((x) => ({ siteId: x.id, requested: 1, delivered: 1, lastHours: hours })) } });
    const results: CaseResult[] = [good(5), { ...good(6), index: 1 }, { index: 2, ok: false, error: 'no route', fired: [] }];
    const r = summariseRuns(results, s, 24);
    expect(r.total).toBe(3);
    expect(r.completed).toBe(2);
    expect(r.failed).toEqual([{ index: 2, error: 'no route' }]);
    expect(r.pT90).toBeCloseTo(2 / 3, 10);
    expect(r.finalHours.censored).toBe(1);
    expect(r.unmet.worst).toBeGreaterThan(0);
  });
  it('compare matched runs pair by pair', () => {
    const m = (x: number | null): CaseMetrics => ({ ...failedMetrics(base(), 24), finalHours: x });
    const p = pairedDifference([m(10), m(12), m(null), m(8)], [m(9), m(12), m(20), m(null)], (x) => x.finalHours);
    expect(p).toMatchObject({ n: 4, bBetter: 2, tie: 1, bWorse: 1 });
    expect(p.meanDifference).toBeCloseTo(-0.5, 10);
    expect(p.ci95).not.toBeNull();
  });
});

describe('uncertainty in scenario files', () => {
  it('is validated at the boundary', () => {
    const s = { ...base(), uncertainty: model };
    expect(validateScenario(JSON.parse(JSON.stringify(s))).ok).toBe(true);
    for (const bad of [{ ...model, realizations: 501 }, { ...model, simulationSeed: -1 }, { ...model, links: { sectionKm: 10, probability: 1.5, bridgeProbability: 0 } }, { ...model, extra: 1 }]) {
      expect(validateScenario(JSON.parse(JSON.stringify({ ...s, uncertainty: bad }))).ok).toBe(false);
    }
    const dup = { ...model, critical: [{ id: 'x', name: 'A', location: { lat: 60, lon: 25 }, probability: 0.1 }, { id: 'x', name: 'B', location: { lat: 60, lon: 25 }, probability: 0.1 }] };
    expect(validateScenario(JSON.parse(JSON.stringify({ ...s, uncertainty: dup }))).ok).toBe(false);
  });
});
