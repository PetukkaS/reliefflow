import { summarise } from './comparison';
import { deliveryRecords } from './analysis';
import { haversineKm } from './geo';
import { PRIORITIES } from './measures';
import { SPLIT, transportCost } from './optimize/costs';
import type { Link } from './links';
import type { LatLon, LegMap, Plan, RouteLeg, Scenario, SiteLegs, Uncertainty, Zone } from './model';
import type { ConditionPoint } from './road-graph';

// ---- keyed random numbers ----
// A draw is a pure function of (seed, keys). There is no generator state, so the same realization is the same
// whatever the order of evaluation or the number of workers, and two configurations get the same draw for the same key.

function fmix(h: number): number {
  let x = h >>> 0;
  x ^= x >>> 16; x = Math.imul(x, 0x85ebca6b);
  x ^= x >>> 13; x = Math.imul(x, 0xc2b2ae35);
  x ^= x >>> 16;
  return x >>> 0;
}

/** Uniform in (0, 1), 53 bits. */
export function keyedUniform(seed: number, ...keys: (string | number)[]): number {
  const text = `${seed >>> 0}\u0001${keys.join('\u0001')}`;
  let a = 0x811c9dc5;
  let b = 0x9747b28c;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ (c + i), 0x01000193);
  }
  const hi = fmix(a ^ fmix(b));
  const lo = fmix(b ^ fmix(a + 0x6d2b79f5));
  const u = ((hi >>> 11) * 2 ** 32 + lo) / 2 ** 53;
  return Math.min(1 - 2 ** -53, Math.max(2 ** -53, u));
}

/** Standard normal by Box-Muller. */
export function keyedNormal(seed: number, ...keys: (string | number)[]): number {
  const u1 = keyedUniform(seed, ...keys, 'n1');
  const u2 = keyedUniform(seed, ...keys, 'n2');
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/** Lognormal factor with mean 1. */
export const keyedFactor = (sigma: number, seed: number, ...keys: (string | number)[]): number =>
  sigma > 0 ? Math.exp(sigma * keyedNormal(seed, ...keys) - (sigma * sigma) / 2) : 1;

// ---- realizations ----
export interface Realization {
  index: number;
  closures: LatLon[]; conditions: ConditionPoint[]; closedSites: string[];
  /** All driving times are divided by this (1 = none). */
  speedFactor: number;
  noiseSeed: number; noiseSigma: number;
  handlingFactor: number;
  vehicleLoss: Record<string, number>;
  demandScale: Record<string, number>;
  hubScale: Record<string, number>;
  hubDown: string[];
  /** Names of the disruptions that happened, for reports. */
  fired: string[];
}

export const NO_DISRUPTION: Realization = {
  index: -1, closures: [], conditions: [], closedSites: [], speedFactor: 1, noiseSeed: 0, noiseSigma: 0, handlingFactor: 1,
  vehicleLoss: {}, demandScale: {}, hubScale: {}, hubDown: [], fired: [],
};

/** Zones made from the scenario seed: each is centred on a link chosen by the seed. */
export function generatedZones(model: Uncertainty, links: readonly Link[]): Zone[] {
  const r = model.randomZones;
  if (!r || r.count === 0 || links.length === 0) return [];
  return Array.from({ length: r.count }, (_, i) => {
    const link = links[Math.min(links.length - 1, Math.floor(keyedUniform(model.scenarioSeed, 'zone', i) * links.length))] as Link;
    return { id: `zone-${i + 1}`, name: `Zone ${i + 1}`, centre: link.location, radiusKm: r.radiusKm, probability: r.probability, effect: r.effect, share: r.share, factor: r.factor };
  });
}

const near = (a: LatLon, b: LatLon): boolean => a.lat === b.lat && a.lon === b.lon;

export function drawRealization(scenario: Scenario, model: Uncertainty, links: readonly Link[], index: number): Realization {
  const sim = model.simulationSeed;
  const r: Realization = { ...NO_DISRUPTION, index, closures: [], conditions: [], closedSites: [], vehicleLoss: {}, demandScale: {}, hubScale: {}, hubDown: [], fired: [] };
  const close = (p: LatLon, label: string): void => { if (!r.closures.some((c) => near(c, p))) { r.closures.push(p); r.fired.push(label); } };

  if (model.links) {
    for (const l of links) {
      const p = l.bridge ? model.links.bridgeProbability : model.links.probability;
      if (p > 0 && keyedUniform(sim, index, 'link', l.id) < p) close(l.location, `${l.bridge ? 'bridge' : 'road'}:${l.name || l.id}`);
    }
  }
  for (const c of model.critical ?? []) if (keyedUniform(sim, index, 'critical', c.id) < c.probability) close(c.location, `critical:${c.name}`);
  for (const z of [...(model.zones ?? []), ...generatedZones(model, links)]) {
    if (!(keyedUniform(sim, index, 'zone', z.id) < z.probability)) continue;
    r.fired.push(`zone:${z.name}`);
    for (const l of links) {
      if (haversineKm(z.centre, l.location) > z.radiusKm || !(keyedUniform(sim, index, 'zone-link', z.id, l.id) < z.share)) continue;
      if (z.effect === 'close') close(l.location, `zone-link:${z.name}`);
      else if (!r.conditions.some((c) => near(c.location, l.location))) r.conditions.push({ location: l.location, factor: z.factor, bearingDeg: null });
    }
  }
  if (model.regionalSpeed && keyedUniform(sim, index, 'region') < model.regionalSpeed.probability) {
    const { factorMin, factorMax } = model.regionalSpeed;
    r.speedFactor = Math.min(factorMin, factorMax) + keyedUniform(sim, index, 'region-factor') * Math.abs(factorMax - factorMin);
    r.fired.push(`regional-speed:${r.speedFactor.toFixed(2)}`);
  }
  if (model.travelTime) { r.noiseSeed = sim ^ Math.imul(index + 1, 0x9e3779b1); r.noiseSigma = model.travelTime.sigma; }
  if (model.handling) r.handlingFactor = keyedFactor(model.handling.sigma, sim, index, 'handling');
  if (model.vehicles && model.vehicles.probability > 0) {
    // Vehicle types split by home (`type-at-hub`, network design) share one draw stream per original type, so two
    // configurations with the same fleet lose the same number of vehicles in the same realization.
    const origin = (id: string): string => (id.includes(SPLIT) ? id.slice(0, id.indexOf(SPLIT)) : id);
    const groups = new Map<string, typeof scenario.fleet>();
    for (const t of scenario.fleet) groups.set(origin(t.id), [...(groups.get(origin(t.id)) ?? []), t]);
    for (const [base, members] of groups) {
      const total = members.reduce((n, t) => n + t.count, 0);
      let lost = 0;
      for (let k = 0; k < total; k++) if (keyedUniform(sim, index, 'vehicle', base, k) < model.vehicles.probability) lost++;
      if (lost === 0) continue;
      r.fired.push(`vehicles:${base}`);
      for (const t of [...members].sort((a, b) => (a.id < b.id ? -1 : 1))) { const take = Math.min(lost, t.count); if (take > 0) { r.vehicleLoss[t.id] = take; lost -= take; } }
    }
  }
  if (model.demand && model.demand.sigma > 0) {
    for (const s of scenario.sites) for (const d of s.demand) r.demandScale[`${s.id}|${d.itemId}`] = keyedFactor(model.demand.sigma, sim, index, 'demand', s.id, d.itemId);
  }
  for (const h of scenario.hubs ?? []) {
    if (model.facilities && keyedUniform(sim, index, 'hub-down', h.id) < model.facilities.hubProbability) { r.hubDown.push(h.id); r.fired.push(`hub-down:${h.name}`); continue; }
    if (model.hubStock && keyedUniform(sim, index, 'hub-stock', h.id) < model.hubStock.probability) { r.hubScale[h.id] = 1 - model.hubStock.loss; r.fired.push(`hub-stock:${h.name}`); }
  }
  if (model.facilities) {
    for (const s of scenario.sites) if (keyedUniform(sim, index, 'site-down', s.id) < model.facilities.siteProbability) { r.closedSites.push(s.id); r.fired.push(`site-down:${s.name}`); }
  }
  return r;
}

/** The scenario as this realization left it. Road closures and conditions go in the ordinary lists so routing sees them. */
export function applyRealization(scenario: Scenario, r: Realization): Scenario {
  const down = new Set(r.hubDown);
  const hubs = (scenario.hubs ?? []).map((h) => ({
    ...h,
    stock: down.has(h.id) ? [] : h.stock.map((l) => ({ ...l, quantity: Math.floor(l.quantity * (r.hubScale[h.id] ?? 1)) })),
  }));
  const settings = r.handlingFactor === 1 ? scenario.settings : { ...scenario.settings, loadMinutes: scenario.settings.loadMinutes * r.handlingFactor, unloadMinutes: scenario.settings.unloadMinutes * r.handlingFactor };
  return {
    ...scenario,
    settings,
    sites: scenario.sites.map((s) => ({ ...s, demand: s.demand.map((d) => ({ ...d, quantity: Math.max(0, Math.round(d.quantity * (r.demandScale[`${s.id}|${d.itemId}`] ?? 1))) })) })),
    fleet: scenario.fleet.map((t) => ({ ...t, count: down.has(t.home ?? '') ? 0 : Math.max(0, t.count - (r.vehicleLoss[t.id] ?? 0)) })),
    hubs,
    transfers: (scenario.transfers ?? []).filter((t) => !down.has(t.hubId)),
    closures: [
      ...(scenario.closures ?? []),
      ...r.closures.map((location, i) => ({ id: `sim-road-${i + 1}`, name: `Simulated closure ${i + 1}`, kind: 'road' as const, location })),
      ...r.closedSites.map((siteId) => ({ id: `sim-site-${siteId}`, name: `Simulated closure of ${siteId}`, kind: 'site' as const, siteId })),
    ],
    conditions: [
      ...(scenario.conditions ?? []),
      ...r.conditions.map((c, i) => ({ id: `sim-slow-${i + 1}`, name: `Simulated slow section ${i + 1}`, kind: 'damaged' as const, location: c.location, factor: c.factor, bearingDeg: c.bearingDeg })),
    ],
  };
}

/** Regional speed reduction and leg-by-leg travel-time noise, applied to driving times of road legs. Distances are unchanged. */
export function perturbLegs(legs: LegMap, r: Realization): LegMap {
  if (r.speedFactor === 1 && r.noiseSigma === 0) return legs;
  const out = new Map<string, SiteLegs>();
  for (const [key, sl] of legs) {
    const scale = (leg: RouteLeg, dir: string): RouteLeg => {
      if (leg.status !== 'road' || leg.hours === undefined) return leg;
      return { ...leg, hours: (leg.hours * keyedFactor(r.noiseSigma, r.noiseSeed, 'leg', key, dir)) / r.speedFactor };
    };
    out.set(key, { outbound: scale(sl.outbound, 'out'), inbound: scale(sl.inbound, 'in') });
  }
  return out;
}

// ---- metrics ----
export interface SiteOutcome { siteId: string; requested: number; delivered: number; lastHours: number | null }
export interface CaseMetrics {
  /** null = nothing delivered. */
  finalHours: number | null;
  /** Hours to 90 % of the units within the horizon; null = not reached. */
  t90: number | null; t90p1: number | null;
  proxy: number; proxyP1: number;
  requested: number; delivered: number; unmet: number;
  /** Share of the requested units delivered within the horizon at the worst-served site. */
  worstShare: number;
  distanceKm: number; trips: number;
  /** Requested and delivered (within the horizon) units per priority 1, 2, 3. */
  priority: { requested: number; delivered: number }[];
  /** Illustrative operating cost of the plan (0 without cost rates). */
  cost: number;
  sites: SiteOutcome[];
}

export function caseMetrics(scenario: Scenario, plan: Plan, horizonHours: number): CaseMetrics {
  const s = summarise(scenario, plan, horizonHours);
  const m = s.measures;
  const last = new Map<string, number>();
  const got = new Map<string, number>();
  for (const d of deliveryRecords(plan)) {
    if (d.hours > horizonHours) continue;
    got.set(d.siteId, (got.get(d.siteId) ?? 0) + d.quantity);
    last.set(d.siteId, Math.max(last.get(d.siteId) ?? 0, d.hours));
  }
  const sites = scenario.sites.map((x): SiteOutcome => ({ siteId: x.id, requested: x.demand.reduce((n, l) => n + l.quantity, 0), delivered: got.get(x.id) ?? 0, lastHours: last.get(x.id) ?? null })).filter((x) => x.requested > 0);
  return {
    finalHours: s.finalDeliveryHours, t90: m.time90.all.hours, t90p1: m.time90.priority1.hours,
    proxy: m.proxy.total.unitHours, proxyP1: m.proxy.byPriority[1].unitHours,
    requested: m.requestedUnits, delivered: m.deliveredUnits, unmet: m.requestedUnits - m.deliveredUnits,
    worstShare: m.worstSite?.share ?? 1, distanceKm: s.distanceKm, trips: s.trips, sites,
    priority: PRIORITIES.map((p) => ({ requested: m.proxy.byPriority[p].requested, delivered: m.proxy.byPriority[p].delivered })), cost: transportCost(scenario, plan).total,
  };
}

/** A realization whose plan could not be made counts as a total failure of service, never as a missing value. */
export function failedMetrics(base: Scenario, horizonHours: number): CaseMetrics {
  const sites = base.sites.map((x): SiteOutcome => ({ siteId: x.id, requested: x.demand.reduce((n, l) => n + l.quantity, 0), delivered: 0, lastHours: null })).filter((x) => x.requested > 0);
  const requested = sites.reduce((n, x) => n + x.requested, 0);
  const prio = PRIORITIES.map((p) => ({ requested: base.sites.reduce((n, x) => n + x.demand.reduce((k, l) => k + (base.catalogue.find((i) => i.id === l.itemId)?.priority === p ? l.quantity : 0), 0), 0), delivered: 0 }));
  return { finalHours: null, t90: null, t90p1: null, proxy: requested * horizonHours, proxyP1: 0, requested, delivered: 0, unmet: requested, worstShare: 0, distanceKm: 0, trips: 0, priority: prio, cost: 0, sites };
}

export type CaseResult = { index: number; ok: true; metrics: CaseMetrics; fired: string[] } | { index: number; ok: false; error: string; fired: string[] };

// ---- statistics ----
/** A sample where null means the event did not happen in time (censored): it ranks above every number. */
export interface Dist {
  n: number; censored: number;
  /** Mean of the values that exist; null when none exists. */
  mean: number | null; sd: number | null;
  /** Nearest-rank quantiles; null when that quantile is censored. */
  p50: number | null; p90: number | null; p95: number | null; worst: number | null;
  /** Mean of the worst 5 % (at least one value); null when any of them is censored. */
  cvar95: number | null;
}

const rank = (sorted: readonly number[], q: number): number | null => {
  const v = sorted[Math.max(0, Math.ceil(q * sorted.length) - 1)];
  return v === undefined || !Number.isFinite(v) ? null : v;
};

export function distribution(values: readonly (number | null)[]): Dist {
  const sorted = values.map((v) => v ?? Infinity).sort((a, b) => a - b);
  const finite = sorted.filter(Number.isFinite);
  const mean = finite.length ? finite.reduce((n, v) => n + v, 0) / finite.length : null;
  const sd = mean !== null && finite.length > 1 ? Math.sqrt(finite.reduce((n, v) => n + (v - mean) ** 2, 0) / (finite.length - 1)) : null;
  const tail = sorted.slice(Math.max(0, sorted.length - Math.max(1, Math.ceil(sorted.length * 0.05))));
  return {
    n: sorted.length, censored: sorted.length - finite.length, mean, sd,
    p50: rank(sorted, 0.5), p90: rank(sorted, 0.9), p95: rank(sorted, 0.95), worst: rank(sorted, 1),
    cvar95: tail.length && tail.every(Number.isFinite) ? tail.reduce((n, v) => n + v, 0) / tail.length : null,
  };
}

export interface SiteRisk { siteId: string; requested: number; meanShare: number; pFull: number; pNone: number }
export interface Driver { label: string; times: number; meanProxyWith: number; meanProxyWithout: number }
export interface Resilience {
  total: number; completed: number; failed: { index: number; error: string }[];
  horizonHours: number;
  finalHours: Dist; t90: Dist; t90p1: Dist; proxy: Dist; proxyP1: Dist; unmet: Dist; worstShare: Dist;
  /** Shares over all realizations, failures counted as not served. */
  pT90: number; pT90p1: number; pFull: number;
  expectedUnmet: number;
  sites: SiteRisk[];
  drivers: Driver[];
}

export function summariseRuns(results: readonly CaseResult[], base: Scenario, horizonHours: number): Resilience {
  const all = results.map((r) => (r.ok ? r.metrics : failedMetrics(base, horizonHours)));
  const n = all.length;
  const share = (f: (m: CaseMetrics) => boolean): number => (n === 0 ? 0 : all.filter(f).length / n);
  const siteIds = [...new Set(all.flatMap((m) => m.sites.map((x) => x.siteId)))].sort();
  const sites = siteIds.map((id): SiteRisk => {
    const rows = all.map((m) => m.sites.find((x) => x.siteId === id));
    const shares = rows.map((x) => (x && x.requested > 0 ? x.delivered / x.requested : 0));
    return { siteId: id, requested: Math.max(...rows.map((x) => x?.requested ?? 0)), meanShare: shares.reduce((a, b) => a + b, 0) / Math.max(1, n), pFull: shares.filter((v) => v >= 1 - 1e-9).length / Math.max(1, n), pNone: shares.filter((v) => v === 0).length / Math.max(1, n) };
  });
  const labels = new Map<string, number[]>();
  results.forEach((r, i) => { for (const l of new Set(r.fired)) labels.set(l, [...(labels.get(l) ?? []), i]); });
  const proxies = all.map((m) => m.proxy);
  const drivers = [...labels.entries()].filter(([, at]) => at.length >= 2 && at.length < n).map(([label, at]): Driver => {
    const set = new Set(at);
    const w = at.map((i) => proxies[i] as number);
    const wo = proxies.filter((_, i) => !set.has(i));
    return { label, times: at.length, meanProxyWith: w.reduce((a, b) => a + b, 0) / w.length, meanProxyWithout: wo.reduce((a, b) => a + b, 0) / Math.max(1, wo.length) };
  }).sort((a, b) => (b.meanProxyWith - b.meanProxyWithout) - (a.meanProxyWith - a.meanProxyWithout) || (a.label < b.label ? -1 : 1)).slice(0, 12);
  return {
    total: n, completed: results.filter((r) => r.ok).length, failed: results.flatMap((r) => (r.ok ? [] : [{ index: r.index, error: r.error }])), horizonHours,
    finalHours: distribution(all.map((m) => m.finalHours)), t90: distribution(all.map((m) => m.t90)), t90p1: distribution(all.map((m) => m.t90p1)),
    proxy: distribution(proxies), proxyP1: distribution(all.map((m) => m.proxyP1)), unmet: distribution(all.map((m) => m.unmet)), worstShare: distribution(all.map((m) => m.worstShare)),
    pT90: share((m) => m.t90 !== null), pT90p1: share((m) => m.t90p1 !== null), pFull: share((m) => m.requested > 0 && m.unmet === 0),
    expectedUnmet: all.reduce((a, m) => a + m.unmet, 0) / Math.max(1, n),
    sites, drivers,
  };
}

// ---- matched comparison ----
export interface Paired {
  n: number; meanDifference: number | null; sd: number | null; ci95: [number, number] | null;
  /** Realizations where B is better, equal, worse (lower is better; a missing value is worse than any number). */
  bBetter: number; tie: number; bWorse: number;
}

/** B minus A over realizations that exist in both (same index), for a metric where lower is better. */
export function pairedDifference(a: readonly CaseMetrics[], b: readonly CaseMetrics[], pick: (m: CaseMetrics) => number | null): Paired {
  const n = Math.min(a.length, b.length);
  const diffs: number[] = [];
  let better = 0, tie = 0, worse = 0;
  for (let i = 0; i < n; i++) {
    const x = pick(a[i] as CaseMetrics);
    const y = pick(b[i] as CaseMetrics);
    const xv = x ?? Infinity, yv = y ?? Infinity;
    if (yv < xv) better++; else if (yv > xv) worse++; else tie++;
    if (x !== null && y !== null) diffs.push(y - x);
  }
  const mean = diffs.length ? diffs.reduce((p, c) => p + c, 0) / diffs.length : null;
  const sd = mean !== null && diffs.length > 1 ? Math.sqrt(diffs.reduce((p, c) => p + (c - mean) ** 2, 0) / (diffs.length - 1)) : null;
  const half = sd !== null && mean !== null ? 1.96 * sd / Math.sqrt(diffs.length) : null;
  return { n, meanDifference: mean, sd, ci95: mean !== null && half !== null ? [mean - half, mean + half] : null, bBetter: better, tie, bWorse: worse };
}
