import { readFileSync, writeFileSync } from 'node:fs';
import { it } from 'vitest';
import { validateScenario } from '../src/domain/validation';
import { buildCase, loadGraph } from './lib/build-case';
import { MOZAMBIQUE, NEPAL } from './lib/case-data';

/** Regenerates public/examples/{nepal,mozambique}-*.json from experiments/lib/case-data.ts. Deterministic. */
it('generates the case-study scenario files', () => {
  const report: string[] = [];
  for (const [c, file] of [[NEPAL, 'public/data/road-graph-central-nepal.json'], [MOZAMBIQUE, 'public/data/road-graph-beira-corridor.json']] as const) {
    const graph = loadGraph(readFileSync(file, 'utf8'));
    for (const variant of ['full', 'intro'] as const) {
      const { scenario, dropped } = buildCase(c, graph, variant, variant === 'full' ? 30 : 20);
      const checked = validateScenario(JSON.parse(JSON.stringify(scenario)));
      if (!checked.ok) throw new Error(`${scenario.id}: ${checked.errors.join(' | ')}`);
      const units = scenario.sites.reduce((n, s) => n + s.demand.reduce((m, d) => m + d.quantity, 0), 0);
      report.push(`${scenario.id}: ${scenario.sites.length} sites, ${scenario.fleet.reduce((n, v) => n + v.count, 0)} vehicles, ${scenario.catalogue.length} items, ${scenario.design?.candidates.length} candidates, ${units} units; dropped: ${dropped.join('; ') || 'none'}`);
      writeFileSync(`public/examples/${scenario.id}.json`, `${JSON.stringify(scenario, null, 2)}\n`);
    }
  }
  writeFileSync('/tmp/claude-0/s/280692415023/scratchpad/gen.txt', report.join('\n'));
});
