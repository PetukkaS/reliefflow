import { readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EXAMPLES } from '../../src/application/examples';
import { regionById, regionFor, ROAD_REGIONS } from '../../src/application/regions';
import { GRAPH_MAX_BYTES, parseRoadGraph, routesFrom, snap, type RoadGraph } from '../../src/domain/road-graph';
import { validateScenario } from '../../src/domain/validation';

const read = (file: string): string => readFileSync(new URL(`../../public/${file}`, import.meta.url), 'utf8');
const graphs = new Map<string, RoadGraph>();
const graphOf = (id: string): RoadGraph => { let g = graphs.get(id); if (!g) { g = parseRoadGraph(JSON.parse(read(regionById(id).file))); graphs.set(id, g); } return g; };

describe('regional road packages', () => {
  it.each(ROAD_REGIONS.map((r) => [r.id, r] as const))('%s: file, extent and licence statement agree with the registry', (_id, r) => {
    const g = graphOf(r.id);
    expect(g.meta.bbox).toEqual(r.bbox);
    expect(g.meta.licence).toMatch(/ODbL-1\.0/);
    expect(g.meta.attribution).toMatch(/OpenStreetMap contributors/);
    expect(g.meta.source).toMatch(/^https:\/\//);
    expect(g.meta.snapshot).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(statSync(new URL(`../../public/${r.file}`, import.meta.url)).size).toBeLessThan(GRAPH_MAX_BYTES);
    expect(r.limits.length).toBeGreaterThan(20);
  });

  it('every region is documented in docs/ROAD_DATA.md and public/data/README.txt', () => {
    const docs = readFileSync(new URL('../../docs/ROAD_DATA.md', import.meta.url), 'utf8');
    const readme = read('data/README.txt');
    for (const r of ROAD_REGIONS) { expect(docs).toContain(r.id); expect(readme).toContain(r.file.replace('data/', '')); expect(docs).toContain(graphOf(r.id).meta.extractMd5); }
  });

  it('scenarios without roadNetwork use Southeast Finland; unknown ids fall back to it', () => {
    expect(regionFor({}).id).toBe('southeast-finland');
    expect(regionById('nowhere').id).toBe('southeast-finland');
  });
});

describe('bundled scenarios against their road graphs', () => {
  const withRoads = EXAMPLES.filter((e) => e.data.settings.routingMode === 'road');
  it.each(withRoads.map((e) => [e.key, e] as const))('%s: every site and candidate hub lies on the package that the scenario selects, and is reachable from the depot', (_key, e) => {
    const v = validateScenario(JSON.parse(JSON.stringify(e.data)));
    if (!v.ok) throw new Error(v.errors.join('; '));
    const s = v.scenario;
    const g = graphOf(regionFor(s).id);
    const depot = s.depot?.location;
    expect(depot).toBeTruthy();
    const places = [...s.sites.map((x) => ({ name: x.name, at: x.location })), ...(s.design?.candidates ?? []).map((c) => ({ name: c.name, at: c.location }))];
    for (const p of places) expect(snap(g, p.at), `${p.name} has a road within the access limit`).not.toBeNull();
    const routes = routesFrom(g, depot as { lat: number; lon: number }, places.map((p) => p.at), 60, undefined, false);
    const unreachable = places.filter((_p, i) => routes[i]?.kind !== 'ok').map((p) => p.name);
    expect(unreachable, 'places without a road route from the depot').toEqual([]);
  });
});
