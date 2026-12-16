import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { exampleScenario } from '../../src/application/app';
import { builtInLegs } from '../../src/application/network';
import { emptySnapshot, evaluateScenario } from '../../src/domain/comparison';
import { ALLOCATION_POLICIES, ROUTING_STRATEGIES, type Plan, type Scenario } from '../../src/domain/model';
import { parseRoadGraph, type RoadGraph } from '../../src/domain/road-graph';
import { stockReport } from '../../src/domain/scheduler';
import { answer, type NetworkCall } from '../../src/infrastructure/road-network';

/** v0.8.1 audit: invariants that must hold for every allocation policy and routing strategy on the real road graph. */
let graph: RoadGraph;
let call: NetworkCall;
beforeAll(() => {
  graph = parseRoadGraph(JSON.parse(readFileSync(new URL('../../public/data/road-graph-southeast-finland.json', import.meta.url), 'utf8')));
  call = (req) => Promise.resolve(answer(graph, req) as never);
}, 60000);

const units = (s: Scenario): number => s.sites.reduce((n, x) => n + x.demand.reduce((m, d) => m + d.quantity, 0), 0);
const EPS = 1e-6;

function audit(s: Scenario, plan: Plan): void {
  const deliveries = plan.trips.filter((t) => t.kind !== 'transfer');
  const delivered = deliveries.reduce((n, t) => n + t.load.reduce((m, l) => m + l.quantity, 0), 0);
  expect(delivered).toBe(plan.metrics.deliveredUnits);
  expect(plan.metrics.deliveredUnits + plan.metrics.unallocatedUnits).toBe(units(s));
  const byVehicle = new Map<string, { start: number; end: number }[]>();
  for (const t of plan.trips) {
    expect(t.capacityUsed.massKg).toBeLessThanOrEqual(t.capacityLimit.massKg + EPS);
    if (t.capacityLimit.volumeM3 !== null) expect(t.capacityUsed.volumeM3).toBeLessThanOrEqual(t.capacityLimit.volumeM3 + EPS);
    if (t.capacityLimit.slots !== null) expect(t.capacityUsed.slots).toBeLessThanOrEqual(t.capacityLimit.slots);
    const p = t.phases;
    expect(p.load.endHours).toBeLessThanOrEqual(p.outbound.startHours + EPS);
    expect(p.outbound.endHours).toBeLessThanOrEqual(p.unload.startHours + EPS);
    expect(p.unload.endHours).toBeLessThanOrEqual(p.return.startHours + EPS);
    if (!t.round || t.round.index === 0) byVehicle.set(t.vehicleInstanceId, [...(byVehicle.get(t.vehicleInstanceId) ?? []), { start: t.startHours, end: t.endHours }]);
  }
  for (const spans of byVehicle.values()) {
    spans.sort((a, b) => a.start - b.start);
    for (let i = 1; i < spans.length; i++) expect(spans[i]?.start).toBeGreaterThanOrEqual((spans[i - 1]?.end ?? 0) - EPS);
  }
  for (const r of stockReport(s, plan)) {
    expect(r.remaining).toBeGreaterThanOrEqual(-EPS);
    expect(r.initial + r.received - r.dispatched).toBeCloseTo(r.remaining, 6);
  }
  for (const site of s.sites) for (const d of site.demand) {
    const got = deliveries.filter((t) => t.siteId === site.id).flatMap((t) => t.load).filter((l) => l.itemId === d.itemId).reduce((n, l) => n + l.quantity, 0);
    const missing = plan.unallocated.filter((u) => u.siteId === site.id && u.itemId === d.itemId).reduce((n, u) => n + u.quantity, 0);
    expect(got + missing).toBe(d.quantity);
  }
}

describe('v0.8.1 audit sweep (Southeast Finland with hubs, real road graph)', () => {
  it.each(ALLOCATION_POLICIES)('policy %s conserves cargo, respects capacity, never double-books a vehicle and is deterministic', async (policy) => {
    const s = { ...exampleScenario('southeast-hubs'), settings: { ...exampleScenario('southeast-hubs').settings, allocationPolicy: policy } };
    const legs = await builtInLegs(call, s);
    const a = evaluateScenario(s, emptySnapshot(), legs, 24);
    const b = evaluateScenario(s, emptySnapshot(), legs, 24);
    if (!a.ok || !b.ok) throw new Error(a.ok ? 'second run failed' : a.error);
    audit(s, a.value.plan);
    expect(JSON.stringify(a.value.plan)).toBe(JSON.stringify(b.value.plan));
  }, 120000);
  it.each(ROUTING_STRATEGIES.filter((r) => r !== 'single'))('rounds with %s keep loads valid at every stop', async (strategy) => {
    const base = exampleScenario('southeast-hubs');
    const s: Scenario = { ...base, settings: { ...base.settings, allocationPolicy: 'earliest-completion', routing: { strategy, maxStops: 4, improve: true } } };
    const legs = await builtInLegs(call, s);
    const ev = evaluateScenario(s, emptySnapshot(), legs, 24);
    if (!ev.ok) throw new Error(ev.error);
    audit(s, ev.value.plan);
    for (const t of ev.value.plan.trips.filter((x) => x.round)) {
      const onboard = t.round?.onboard.reduce((n, l) => n + l.quantity, 0) ?? 0;
      const here = t.load.reduce((n, l) => n + l.quantity, 0);
      expect(onboard).toBeGreaterThanOrEqual(here);
    }
  }, 180000);
});
