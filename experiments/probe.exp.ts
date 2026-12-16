import { readFileSync, writeFileSync } from 'node:fs';
import { it } from 'vitest';
import { runDesign } from '../src/application/optimization';
import { inlinePool } from '../src/application/simulation-pool';
import { DEFAULT_DESIGN_OPTIONS } from '../src/domain/optimize/stage1';
import { parseRoadGraph } from '../src/domain/road-graph';
import type { Scenario } from '../src/domain/model';

it('probe', async () => {
  const out: string[] = [];
  for (const [id, file] of [['nepal-earthquake', 'central-nepal'], ['mozambique-cyclone', 'beira-corridor']] as const) {
    const graph = parseRoadGraph(JSON.parse(readFileSync(`public/data/road-graph-${file}.json`, 'utf8')));
    const s = JSON.parse(readFileSync(`public/examples/${id}.json`, 'utf8')) as Scenario;
    const t0 = Date.now();
    const run = await runDesign(inlinePool(graph), s, DEFAULT_DESIGN_OPTIONS, 24, new AbortController().signal);
    out.push(`== ${id}: ${(Date.now() - t0) / 1000} s, ${run.evaluations.length} evaluated, notes: ${JSON.stringify(run.stage1.notes ?? []).slice(0, 300)}`);
    out.push(JSON.stringify(run.baseline.nominal));
    for (const e of []) out.push(`UNMET ${e.label}: ${JSON.stringify(e.unallocated)} fleet ${JSON.stringify(run.configs.find((c) => c.id === e.id)?.fleet)} transfers ${JSON.stringify(run.configs.find((c) => c.id === e.id)?.transfers?.slice(0, 3))}`);
    for (const e of run.evaluations.slice(0, 12)) out.push(`${e.label} | hubs ${e.hubs.length} | ${JSON.stringify(e.nominal && { r: e.nominal.requested, d: e.nominal.delivered, fin: e.nominal.finalHours, t90: e.nominal.t90Hours })} | ${e.error ?? ''}`);
  }
  writeFileSync('/tmp/claude-0/s/280692415023/scratchpad/probe2.txt', out.join('\n'));
});
