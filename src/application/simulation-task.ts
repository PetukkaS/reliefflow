import { emptySnapshot, evaluateScenario } from '../domain/comparison';
import { exposureLinks, screenLinks, type Link, type Screening } from '../domain/links';
import type { LatLon, Scenario } from '../domain/model';
import type { RoadGraph } from '../domain/road-graph';
import { applyRealization, caseMetrics, perturbLegs, type CaseResult, type Realization } from '../domain/stochastic';
import { answer, type NetworkCall } from '../infrastructure/road-network';
import type { Configuration } from '../domain/optimize/configuration';
import type { ConfigEvaluation } from '../domain/optimize/evaluation';
import type { DesignOptions, Stage1Result } from '../domain/optimize/stage1';
import { builtInLegs } from './network';
import { designStage1, evaluateNominal } from './network-design';
import { newRouteCache } from './planner';

/** Work a simulation worker does. Everything a task needs travels with it, so workers keep no state but the road graph. */
export type Task =
  | { kind: 'exposure'; scenarios: Scenario[]; sectionKm: number; max: number }
  | { kind: 'cases'; scenario: Scenario; horizon: number; cases: Realization[] }
  | { kind: 'screen'; scenario: Scenario; links: Link[] }
  | { kind: 'design'; scenario: Scenario; options: DesignOptions }
  | { kind: 'nominal'; scenario: Scenario; configs: Configuration[]; horizon: number };
export type Item =
  | { kind: 'links'; links: Link[] } | { kind: 'case'; result: CaseResult } | { kind: 'screens'; screens: Screening[] }
  | { kind: 'design'; result: Stage1Result } | { kind: 'evaluation'; evaluation: ConfigEvaluation } | { kind: 'progress'; phase: string; done: number; total: number };

const aborted = (signal: AbortSignal): void => { if (signal.aborted) throw new DOMException('Simulation cancelled', 'AbortError'); };

/** One realization: the scenario it leaves, planned on the road network it leaves. A failure is a result, not an exception. */
export async function evaluateCase(call: NetworkCall, scenario: Scenario, r: Realization, horizon: number): Promise<CaseResult> {
  const derived = applyRealization(scenario, r);
  try {
    const legs = perturbLegs(await builtInLegs(call, derived), r);
    const ev = evaluateScenario(derived, emptySnapshot(), legs, horizon);
    return ev.ok ? { index: r.index, ok: true, metrics: caseMetrics(derived, ev.value.plan, horizon), fired: r.fired } : { index: r.index, ok: false, error: ev.error, fired: r.fired };
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    return { index: r.index, ok: false, error: e instanceof Error ? e.message : 'planning failed', fired: r.fired };
  }
}

export const unitsOf = (s: Scenario['sites'][number]): number => s.demand.reduce((n, d) => n + d.quantity, 0);

/** Runs a task against the graph and reports each item as it is ready. Shared by the worker and the tests. */
export async function runTask(graph: RoadGraph, task: Task, signal: AbortSignal, emit: (item: Item) => void): Promise<void> {
  const call: NetworkCall = (req) => Promise.resolve(answer(graph, req) as never);
  if (task.kind === 'design') {
    emit({ kind: 'design', result: await designStage1(call, task.scenario, task.options, signal, (done, total) => emit({ kind: 'progress', phase: 'Reading road travel times', done, total })) });
  } else if (task.kind === 'nominal') {
    const cache = newRouteCache(); // legs are shared by the configurations of one task (same road state, same places)
    for (const [i, c] of task.configs.entries()) {
      aborted(signal);
      emit({ kind: 'evaluation', evaluation: await evaluateNominal(call, task.scenario, c, task.horizon, cache) });
      emit({ kind: 'progress', phase: 'Planning configurations', done: i + 1, total: task.configs.length });
    }
  } else if (task.kind === 'cases') {
    for (const r of task.cases) { aborted(signal); emit({ kind: 'case', result: await evaluateCase(call, task.scenario, r, task.horizon) }); }
  } else if (task.kind === 'exposure') {
    const geometries: LatLon[][] = [];
    for (const s of task.scenarios) {
      aborted(signal);
      for (const l of (await builtInLegs(call, { ...s, closures: [], conditions: [] })).values()) for (const x of [l.outbound, l.inbound]) if (x.status === 'road' && x.geometry.length > 1) geometries.push(x.geometry);
    }
    emit({ kind: 'links', links: exposureLinks(graph, geometries, task.sectionKm, task.max) });
  } else {
    const s = task.scenario;
    const speeds = s.fleet.filter((v) => v.count > 0).map((v) => v.maxSpeedKmh);
    const origins = [...(s.depot ? [s.depot.location] : []), ...(s.hubs ?? []).map((h) => h.location)];
    const sites = s.sites.filter((x) => unitsOf(x) > 0).map((x) => ({ id: x.id, location: x.location, units: unitsOf(x) }));
    aborted(signal);
    emit({ kind: 'screens', screens: screenLinks(graph, { origins, sites, speedKmh: speeds.length ? Math.max(...speeds) : 80 }, task.links) });
  }
}
