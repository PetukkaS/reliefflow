import { readFileSync, writeFileSync } from 'node:fs';
import { it } from 'vitest';
import { runDesign } from '../src/application/optimization';
import { inlinePool } from '../src/application/simulation-pool';
import type { Scenario } from '../src/domain/model';
import { DEFAULT_DESIGN_OPTIONS } from '../src/domain/optimize/stage1';
import { parseRoadGraph } from '../src/domain/road-graph';

/** Measured runtime and memory per bundled case, one process, no other load: `npm run benchmark`. Writes docs/case-studies/results/benchmark.json. */
const CASES = [
  ['southeast-finland', 'southeast-finland'], ['nepal-earthquake-intro', 'central-nepal'], ['nepal-earthquake', 'central-nepal'],
  ['mozambique-cyclone-intro', 'beira-corridor'], ['mozambique-cyclone', 'beira-corridor'],
] as const;
it('benchmark', async () => {
  const rows: Record<string, unknown>[] = [];
  for (const [id, region] of CASES) {
    const text = readFileSync(`public/data/road-graph-${region}.json`, 'utf8');
    let t = performance.now();
    const graph = parseRoadGraph(JSON.parse(text));
    const parseMs = performance.now() - t;
    const s = JSON.parse(readFileSync(`public/examples/${id}.json`, 'utf8')) as Scenario;
    t = performance.now();
    const run = await runDesign(inlinePool(graph), s, { ...DEFAULT_DESIGN_OPTIONS, shortlist: 4, maxEvaluations: 12 }, 24, new AbortController().signal);
    const designS = (performance.now() - t) / 1000;
    const plans = run.evaluations.length;
    rows.push({ scenario: id, sites: s.sites.length, vehicles: s.fleet.reduce((n, v) => n + v.count, 0), items: s.catalogue.length, candidates: s.design?.candidates.length ?? 0, graphParseMs: Math.round(parseMs), graphFileMb: Math.round(text.length / 1e4) / 100, designRunSeconds: Math.round(designS * 10) / 10, detailedPlans: plans, secondsPerDetailedPlanApprox: Math.round((designS / Math.max(1, plans)) * 100) / 100, rssMb: Math.round(process.memoryUsage().rss / 1048576), heapMb: Math.round(process.memoryUsage().heapUsed / 1048576) });
  }
  writeFileSync('docs/case-studies/results/benchmark.json', `${JSON.stringify({ node: process.version, cpus: (await import('node:os')).cpus().length, note: 'Single process, plans computed inline; design run = stage 1 plus up to 12 detailed plans (shortlist 4). RSS is cumulative over the cases in run order.', rows }, null, 2)}\n`);
});
