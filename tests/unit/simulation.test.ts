import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { exampleScenario } from '../../src/application/app';
import { criticalLinks, findLinks, simulate, simulateMatched, type Pool } from '../../src/application/simulation';
import { inlinePool } from '../../src/application/simulation-pool';
import type { Link } from '../../src/domain/links';
import type { Scenario, Uncertainty } from '../../src/domain/model';
import { matchClosures, parseRoadGraph, type RoadGraph } from '../../src/domain/road-graph';

let graph: RoadGraph;
let scenario: Scenario;
let links: Link[];
const signal = new AbortController().signal;
const model: Uncertainty = { scenarioSeed: 4, simulationSeed: 21, realizations: 8, links: { sectionKm: 10, probability: 0.03, bridgeProbability: 0.1 }, regionalSpeed: { probability: 0.4, factorMin: 0.5, factorMax: 0.9 }, travelTime: { sigma: 0.1 } };

beforeAll(async () => {
  graph = parseRoadGraph(JSON.parse(readFileSync(new URL('../../public/data/road-graph-southeast-finland.json', import.meta.url), 'utf8')));
  scenario = exampleScenario('southeast');
  links = await findLinks(inlinePool(graph), [scenario], 10, signal);
}, 120000);

describe('link exposure', () => {
  it('finds bridges and sections on the routes, each of which really closes its own road', () => {
    expect(links.length).toBeGreaterThan(30);
    expect(links.length).toBeLessThanOrEqual(400);
    expect(links.some((l) => l.bridge)).toBe(true);
    expect(links.some((l) => !l.bridge)).toBe(true);
    for (const l of links.slice(0, 25)) expect(matchClosures(graph, [l.location]).matches[0]?.edges).toContain(Number(l.id.slice(1)));
  });
  it('is deterministic', async () => {
    expect(await findLinks(inlinePool(graph), [scenario], 10, signal)).toEqual(links);
  });
});

describe('simulation on the Southeast Finland road network', () => {
  let one: Awaited<ReturnType<typeof simulate>>;
  beforeAll(async () => { one = await simulate(inlinePool(graph, 1), { scenario, model, links, horizonHours: 24 }, signal); }, 300000);

  it('gives the same results whatever the number of workers', async () => {
    const three = await simulate(inlinePool(graph, 3), { scenario, model, links, horizonHours: 24 }, signal);
    expect(JSON.stringify(three.results)).toBe(JSON.stringify(one.results));
    expect(JSON.stringify(three.baseline)).toBe(JSON.stringify(one.baseline));
  }, 300000);

  it('repeats exactly with the same seed and differs with another', async () => {
    const again = await simulate(inlinePool(graph, 2), { scenario, model, links, horizonHours: 24 }, signal);
    expect(JSON.stringify(again.results)).toBe(JSON.stringify(one.results));
    const other = await simulate(inlinePool(graph, 2), { scenario, model: { ...model, simulationSeed: 22, realizations: 3 }, links, horizonHours: 24 }, signal);
    expect(JSON.stringify(other.results)).not.toBe(JSON.stringify(one.results.slice(0, 3)));
  }, 300000);

  it('reports every realization and never drops one silently', () => {
    expect(one.results).toHaveLength(8);
    expect(one.resilience.total).toBe(8);
    expect(one.resilience.completed + one.resilience.failed.length).toBe(8);
    expect(one.baseline?.ok).toBe(true);
  });

  it('is never faster than the undisturbed plan when it only closes and slows things', async () => {
    const harsh = await simulate(inlinePool(graph, 2), { scenario, model: { ...model, realizations: 6, travelTime: undefined }, links, horizonHours: 24 }, signal);
    const base = harsh.baseline?.ok ? harsh.baseline.metrics : null;
    expect(base?.finalHours).not.toBeNull();
    expect(harsh.results.some((r) => r.fired.length > 0)).toBe(true);
    for (const r of harsh.results) if (r.ok && r.metrics.unmet === 0 && r.metrics.finalHours !== null) expect(r.metrics.finalHours).toBeGreaterThanOrEqual((base?.finalHours ?? 0) - 1e-9);
  }, 300000);

  it('stops when cancelled', async () => {
    const c = new AbortController();
    const pending = simulate(inlinePool(graph, 1), { scenario, model, links, horizonHours: 24 }, c.signal);
    c.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('pairs two configurations on identical disruptions', async () => {
    const quarter: Scenario = { ...scenario, name: 'Quarter fleet', fleet: scenario.fleet.map((v) => ({ ...v, count: Math.ceil(v.count / 4) })) };
    const m = await simulateMatched(inlinePool(graph, 2), [{ id: 'a', label: 'Full', scenario }, { id: 'b', label: 'Quarter', scenario: quarter }], { ...model, realizations: 4, travelTime: undefined }, links, 24, signal);
    const [a, b] = m.arms;
    expect(a?.run.realizations.map((r) => r.closures)).toEqual(b?.run.realizations.map((r) => r.closures));
    const fa = a?.run.resilience.finalHours.p50 ?? 0;
    const fb = b?.run.resilience.finalHours.p50 ?? Infinity;
    expect(fb).toBeGreaterThan(fa);
  }, 300000);
});

describe('critical links', () => {
  it('screens every link, plans the worst ones and ranks cut-off sites first', async () => {
    const some = links.slice(0, 24);
    const c = await criticalLinks(inlinePool(graph, 2), scenario, some, 24, 3, signal);
    expect(c.screened).toBe(24);
    expect(c.evaluated).toBe(3);
    expect(c.rows.filter((r) => r.result !== null)).toHaveLength(3);
    const key = c.rows.map((r) => [r.screening.cutOffUnits, r.screening.delayUnitHours]);
    for (let i = 1; i < key.length; i++) expect(key[i - 1]?.[0] ?? 0).toBeGreaterThanOrEqual(key[i]?.[0] ?? 0);
    expect(c.baseline?.ok).toBe(true);
  }, 300000);
});

describe('pool contract', () => {
  it('a pool is just something that runs tasks', async () => {
    const calls: string[] = [];
    const fake: Pool = { size: 2, async run(task) { calls.push(task.kind); } };
    const run = await simulate(fake, { scenario, model: { ...model, realizations: 3 }, links, horizonHours: 24 }, signal);
    expect(calls.length).toBeGreaterThan(0);
    expect(run.results.every((r) => !r.ok)).toBe(true); // nothing came back: reported as failures, not dropped
    expect(run.resilience.failed).toHaveLength(3);
  });
});
