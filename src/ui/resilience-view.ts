import type { App } from '../application/app';
import { regionFor } from '../application/regions';
import { criticalLinks, findLinks, simulate, simulateMatched, type CriticalAnalysis, type MatchedRun, type Pool, type Run } from '../application/simulation';
import { browserPool, defaultWorkers } from '../application/simulation-pool';
import type { Link } from '../domain/links';
import { DEFAULT_UNCERTAINTY, SIMULATION_LIMITS, type Scenario, type Uncertainty } from '../domain/model';
import { inBbox } from '../domain/road-graph';
import { failedMetrics, pairedDifference, type CaseMetrics, type CaseResult, type Dist, type Resilience } from '../domain/stochastic';
import { histogram } from './charts';
import { clear, h, keepFocus } from './dom';
import { fmtHours, fmtNum, fmtPct } from './format';
import { horizonField, PROXY_UNIT } from './measures-view';
import type { LinkMark, MapView } from './map';
import { kpi, select, table } from './widgets';

interface Field { key: string; label: string; min: number; max: number; step: number; pct?: boolean }
interface Group { key: keyof Uncertainty; title: string; help: string; defaults: Record<string, number | string>; fields: Field[]; effect?: boolean }

const P = (key: string, label: string): Field => ({ key, label: `${label} (%)`, min: 0, max: 100, step: 1, pct: true });
const GROUPS: Group[] = [
  { key: 'links', title: 'Independent road failures', help: 'Each road section (about one per section length along the routes the plans use) and each bridge closes on its own with the given chance.', defaults: { sectionKm: 10, probability: 0.01, bridgeProbability: 0.03 },
    fields: [{ key: 'sectionKm', label: 'Section length (km)', min: 1, max: 100, step: 1 }, P('probability', 'Section fails'), P('bridgeProbability', 'Bridge fails')] },
  { key: 'randomZones', title: 'Regional failures (correlated zones)', help: 'Zone centres are placed on routes by the scenario seed. If a zone is hit, many sections inside it fail together.', defaults: { count: 2, radiusKm: 15, probability: 0.2, effect: 'close', share: 0.5, factor: 0.4 }, effect: true,
    fields: [{ key: 'count', label: 'Zones', min: 0, max: 10, step: 1 }, { key: 'radiusKm', label: 'Radius (km)', min: 1, max: 200, step: 1 }, P('probability', 'Zone is hit'), P('share', 'Sections affected in a hit zone'), { key: 'factor', label: 'Speed left if slowed (× normal)', min: 0.05, max: 1, step: 0.05 }] },
  { key: 'regionalSpeed', title: 'Region-wide speed reduction', help: 'Winter conditions or congestion: all driving times are divided by a factor drawn from the range.', defaults: { probability: 0.2, factorMin: 0.6, factorMax: 0.9 },
    fields: [P('probability', 'Happens'), { key: 'factorMin', label: 'Lowest speed factor', min: 0.05, max: 1, step: 0.05 }, { key: 'factorMax', label: 'Highest speed factor', min: 0.05, max: 1, step: 0.05 }] },
  { key: 'travelTime', title: 'Travel-time variation', help: 'Each leg takes a random multiple of its time (lognormal, mean 1).', defaults: { sigma: 0.15 }, fields: [{ key: 'sigma', label: 'Spread (log scale)', min: 0, max: 1, step: 0.05 }] },
  { key: 'handling', title: 'Handling-time variation', help: 'Loading and unloading times are multiplied by one random factor per realization.', defaults: { sigma: 0.2 }, fields: [{ key: 'sigma', label: 'Spread (log scale)', min: 0, max: 1, step: 0.05 }] },
  { key: 'demand', title: 'Demand variation', help: 'Every demand line is multiplied by its own random factor (mean 1) and rounded to whole units.', defaults: { sigma: 0.2 }, fields: [{ key: 'sigma', label: 'Spread (log scale)', min: 0, max: 1, step: 0.05 }] },
  { key: 'vehicles', title: 'Vehicle unavailability', help: 'Each vehicle is out of service with the given chance.', defaults: { probability: 0.1 }, fields: [P('probability', 'Vehicle unavailable')] },
  { key: 'hubStock', title: 'Hub inventory loss', help: 'A hub loses part of its stock with the given chance.', defaults: { probability: 0.2, loss: 0.3 }, fields: [P('probability', 'Hub loses stock'), P('loss', 'Share lost')] },
  { key: 'facilities', title: 'Facility unavailability', help: 'A delivery site cannot be reached, or a hub is out of use (stock and vehicles based there).', defaults: { siteProbability: 0.03, hubProbability: 0.1 }, fields: [P('siteProbability', 'Site unavailable'), P('hubProbability', 'Hub unavailable')] },
];

const hoursOrNone = (v: number | null): string => (v === null ? 'not reached' : fmtHours(v));
const num = (v: number | null, d = 1): string => (v === null ? 'n/a' : fmtNum(v, d));

const ROWS: { label: string; get(d: Resilience): Dist; base(m: CaseMetrics): number | null; show(v: number | null): string }[] = [
  { label: 'Final delivery', get: (d) => d.finalHours, base: (m) => m.finalHours, show: hoursOrNone },
  { label: 'Time to 90 % delivered', get: (d) => d.t90, base: (m) => m.t90, show: hoursOrNone },
  { label: 'Time to 90 %, priority 1', get: (d) => d.t90p1, base: (m) => m.t90p1, show: hoursOrNone },
  { label: `Waiting proxy (${PROXY_UNIT})`, get: (d) => d.proxy, base: (m) => m.proxy, show: (v) => num(v) },
  { label: 'Units not delivered in the horizon', get: (d) => d.unmet, base: (m) => m.unmet, show: (v) => num(v, 0) },
  { label: 'Worst site: share delivered', get: (d) => d.worstShare, base: (m) => m.worstShare, show: (v) => (v === null ? 'n/a' : fmtPct(v)) },
];

export function createResilienceView(root: HTMLElement, app: App, map: MapView): { setActive(on: boolean): void } {
  let active = false;
  let pool: Pool | null = null;
  let controller: AbortController | null = null;
  let progress: { done: number; total: number; what: string } | null = null;
  let error: string | null = null;
  let links: { key: string; list: Link[] } | null = null;
  let run: { scenario: Scenario; value: Run } | null = null;
  let matched: { labels: [string, string]; value: MatchedRun; scenarios: [Scenario, Scenario] } | null = null;
  let critical: { scenario: Scenario; value: CriticalAnalysis } | null = null;
  let partner = '';
  let showSites = true;
  let topK = 8;

  const model = (): Uncertainty => app.state.scenario.uncertainty ?? DEFAULT_UNCERTAINTY;
  const save = (next: Uncertainty): void => app.setUncertainty(next);
  const poolOf = (): Pool => (pool ??= browserPool(defaultWorkers(), () => app.state.scenario.roadNetwork));
  const render = (): void => { if (active) keepFocus(root, build); };
  const siteName = (s: Scenario, id: string): string => s.sites.find((x) => x.id === id)?.name ?? id;
  let overlaid = false;
  const clearMarks = (): void => { map.setLinkMarks(null); if (overlaid) { map.setOverlay(null); overlaid = false; } };

  const unsupported = (s: Scenario): string | null => {
    if (s.settings.routingMode !== 'road') return 'The simulation needs road routing on the built-in network. Switch the scenario to road routing (Planning > Scenario).';
    if (!s.depot || s.sites.length === 0) return 'Add a depot and at least one delivery site.';
    const places = [s.depot.location, ...(s.hubs ?? []).map((x) => x.location), ...s.sites.map((x) => x.location)];
    if (!places.every((p) => inBbox(regionFor(app.state.scenario).bbox, p))) return 'The scenario reaches outside the built-in road data, which the simulation needs.';
    return null;
  };

  async function linksFor(scenarios: Scenario[], signal: AbortSignal): Promise<Link[]> {
    const m = model();
    const key = JSON.stringify([m.links?.sectionKm ?? 10, scenarios.map((s) => [s.depot?.location, s.hubs?.map((x) => x.location), s.sites.map((x) => x.location), s.fleet.filter((v) => v.count > 0).map((v) => v.maxSpeedKmh)])]);
    if (links?.key === key) return links.list;
    progress = { done: 0, total: 1, what: 'Finding road sections and bridges on the routes' };
    render();
    const list = await findLinks(poolOf(), scenarios, m.links?.sectionKm ?? 10, signal);
    links = { key, list };
    return list;
  }

  async function go(what: string, work: (signal: AbortSignal) => Promise<void>): Promise<void> {
    if (controller) return;
    controller = new AbortController();
    error = null;
    progress = { done: 0, total: 1, what };
    clearMarks();
    render();
    try { await work(controller.signal); } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) error = e instanceof Error ? e.message : 'The simulation failed.';
      else error = 'Cancelled. The cancelled run left no partial results; earlier results, if any, are unchanged.';
    } finally { controller = null; progress = null; render(); showOnMap(); }
  }
  const tick = (what: string) => (p: { done: number; total: number }): void => { progress = { ...p, what }; const el = root.querySelector('progress'); if (el) { el.max = p.total; el.value = p.done; const t = root.querySelector('.progress-text'); if (t) t.textContent = `${what}: ${p.done} of ${p.total}`; } };

  const simulateNow = (): Promise<void> => go('Simulating', async (signal) => {
    const scenario = structuredClone(app.state.scenario);
    const bad = unsupported(scenario);
    if (bad) throw new Error(bad);
    const found = await linksFor([scenario], signal);
    const value = await simulate(poolOf(), { scenario, model: model(), links: found, horizonHours: app.state.horizonHours }, signal, tick('Realizations'));
    run = { scenario, value };
    matched = null;
  });
  const matchedNow = (): Promise<void> => go('Simulating both configurations', async (signal) => {
    const a = structuredClone(app.state.scenario);
    const entry = app.state.library.find((e) => e.scenario.id === partner);
    if (!entry) throw new Error('Choose a saved scenario to compare with.');
    const b = structuredClone(entry.scenario);
    for (const s of [a, b]) { const bad = unsupported(s); if (bad) throw new Error(`${s.name}: ${bad}`); }
    const found = await linksFor([a, b], signal);
    const value = await simulateMatched(poolOf(), [{ id: 'a', label: a.name, scenario: a }, { id: 'b', label: b.name, scenario: b }], model(), found, app.state.horizonHours, signal, tick('Realizations'));
    matched = { labels: [a.name, b.name], value, scenarios: [a, b] };
    run = null;
  });
  const criticalNow = (): Promise<void> => go('Screening links', async (signal) => {
    const scenario = structuredClone(app.state.scenario);
    const bad = unsupported(scenario);
    if (bad) throw new Error(bad);
    const found = await linksFor([scenario], signal);
    const value = await criticalLinks(poolOf(), scenario, found, app.state.horizonHours, topK, signal, tick('Links'));
    critical = { scenario, value };
  });
  const cancel = (): void => { controller?.abort(); };

  // ---- map ----
  function showOnMap(): void {
    clearMarks();
    if (!active) return;
    if (critical && !run && !matched) {
      const rows = critical.value.rows.filter((r) => r.result !== null);
      map.setLinkMarks(rows.map((r, i): LinkMark => ({ location: r.link.location, weight: 1 - i / Math.max(1, rows.length), label: String(i + 1), tip: `${i + 1}. ${r.link.name || r.link.id}${r.link.bridge ? ' (bridge)' : ''}` })));
    }
    const r = run ?? (matched ? { scenario: matched.scenarios[0], value: matched.value.arms[0]?.run } : null);
    if (!r?.value) return;
    const total = r.value.realizations.length;
    const counts = new Map<string, { location: Link['location']; n: number }>();
    for (const x of r.value.realizations) for (const c of x.closures) { const k = `${c.lat},${c.lon}`; counts.set(k, { location: c, n: (counts.get(k)?.n ?? 0) + 1 }); }
    const top = [...counts.values()].sort((a, b) => b.n - a.n).slice(0, 60);
    map.setLinkMarks(top.map((c): LinkMark => ({ location: c.location, weight: Math.min(1, (c.n / total) * 4), label: `${Math.round((c.n / total) * 100)}`, tip: `Closed in ${c.n} of ${total} realizations` })));
    if (showSites) {
      overlaid = true;
      const bin = (p: number): number => (p >= 0.95 ? 0 : p >= 0.75 ? 1 : p >= 0.5 ? 2 : p >= 0.25 ? 3 : 4);
      map.setOverlay(new Map(r.value.resilience.sites.map((s) => [s.siteId, { text: `${Math.round(s.pFull * 100)} %`, cls: `ov bin-${bin(s.pFull)}`, detail: `fully served in ${Math.round(s.pFull * 100)} % of realizations, on average ${Math.round(s.meanShare * 100)} % of its units` }])));
    }
  }

  // ---- form ----
  function numberInput(label: string, value: number, min: number, max: number, step: number, onChange: (v: number) => void, pct = false): HTMLElement {
    const input = h('input', { type: 'number', min: String(min), max: String(max), step: String(step), value: String(pct ? Math.round(value * 1000) / 10 : value), 'aria-label': label });
    input.addEventListener('change', () => {
      const v = Number(input.value);
      const ok = Number.isFinite(v) && v >= min && v <= max;
      if (!ok) { input.value = String(pct ? Math.round(value * 1000) / 10 : value); app.say('error', `${label}: enter a number from ${min} to ${max}.`); return; }
      onChange(pct ? v / 100 : v);
    });
    return h('label', { class: 'field' }, h('span', {}, label), input);
  }

  function groupBlock(g: Group): HTMLElement {
    const m = model();
    const current = m[g.key] as Record<string, number | string> | undefined;
    const on = h('input', { type: 'checkbox', 'aria-label': g.title });
    on.checked = current !== undefined;
    on.addEventListener('change', () => { const next = { ...model() } as Record<string, unknown>; if (on.checked) next[g.key] = { ...g.defaults }; else delete next[g.key]; save(next as unknown as Uncertainty); render(); });
    const body = current === undefined ? [] : [
      ...g.fields.map((f) => numberInput(f.label, Number(current[f.key] ?? g.defaults[f.key]), f.min, f.max, f.step, (v) => save({ ...model(), [g.key]: { ...(model()[g.key] as object), [f.key]: v } }), f.pct)),
      ...(g.effect ? [select('Effect of a hit zone', [['close', 'Sections close'], ['slow', 'Sections slow down']], String(current.effect ?? 'close'), (v) => save({ ...model(), [g.key]: { ...(model()[g.key] as object), effect: v } }))] : []),
    ];
    return h('fieldset', { class: 'model-group' }, h('legend', {}, h('label', { class: 'check' }, on, ` ${g.title}`)), h('p', { class: 'muted small' }, g.help), ...body);
  }

  function criticalNamed(): HTMLElement {
    const m = model();
    const list = m.critical ?? [];
    const candidates = (links?.list ?? []).filter((l) => l.bridge && !list.some((c) => c.id === l.id));
    const pick = h('select', { 'aria-label': 'Link to add' }, ...candidates.map((l) => h('option', { value: l.id }, `${l.name || l.id} (${l.location.lat.toFixed(3)}, ${l.location.lon.toFixed(3)})`)));
    const add = h('button', { type: 'button', class: 'btn', disabled: candidates.length === 0, onclick: () => {
      const l = candidates.find((x) => x.id === pick.value);
      if (l && list.length < 20) { save({ ...model(), critical: [...list, { id: l.id, name: l.name || l.id, location: l.location, probability: 0.3 }] }); render(); }
    } }, 'Add');
    return h('fieldset', { class: 'model-group' }, h('legend', {}, 'Named critical links'),
      h('p', { class: 'muted small' }, 'Give a particular bridge its own failure chance. Bridges are listed after the first run or critical-link search has found the bridges on the routes.'),
      ...list.map((c) => h('div', { class: 'row' }, h('span', {}, c.name), numberInput(`${c.name}: fails (%)`, c.probability, 0, 100, 1, (v) => save({ ...model(), critical: (model().critical ?? []).map((x) => (x.id === c.id ? { ...x, probability: v } : x)) }), true),
        h('button', { type: 'button', class: 'btn', onclick: () => { const rest = (model().critical ?? []).filter((x) => x.id !== c.id); const next = { ...model() }; if (rest.length) next.critical = rest; else delete next.critical; save(next); render(); } }, 'Remove'))),
      candidates.length ? h('div', { class: 'row' }, pick, add) : h('p', { class: 'muted small' }, 'No bridge candidates yet.'));
  }

  // ---- results ----
  function distTable(d: Resilience, base: CaseMetrics | null): HTMLElement {
    const rows = ROWS.map((r) => {
      const x = r.get(d);
      return [r.label, base ? r.show(r.base(base)) : 'n/a', r.show(x.mean), r.show(x.p50), r.show(x.p90), r.show(x.p95), r.show(x.worst), r.show(x.cvar95)];
    });
    return table(['Measure', 'Undisturbed', 'Mean', 'Median', '90th percentile', '95th percentile', 'Worst', 'Mean of worst 5 %'], rows);
  }

  function runBlock(s: Scenario, r: Run): HTMLElement {
    const d = r.resilience;
    const base = r.baseline?.ok ? r.baseline.metrics : null;
    const out = h('div', {});
    if (d.failed.length > 0) {
      out.append(h('div', { class: 'notice warn', role: 'status' }, `${d.failed.length} of ${d.total} realizations could not be planned (${[...new Set(d.failed.map((f) => f.error))].slice(0, 2).join('; ')}). They count as no service in every figure below.`));
    }
    out.append(h('div', { class: 'kpis wide' },
      kpi('Realizations', fmtNum(d.total), `${d.completed} planned · seed ${model().simulationSeed}`),
      kpi('90 % delivered within the horizon', fmtPct(d.pT90), `${fmtNum(d.horizonHours)} h horizon`),
      kpi('Priority 1: 90 % delivered', fmtPct(d.pT90p1), 'within the horizon'),
      kpi('Everything delivered', fmtPct(d.pFull), 'within the horizon'),
      kpi('Expected undelivered units', fmtNum(d.expectedUnmet, 1), 'average over realizations')));
    out.append(h('h3', {}, 'Distribution of outcomes'), distTable(d, base));
    out.append(h('p', { class: 'muted small' }, '"Not reached" means the event did not happen within the horizon in that share of realizations; it ranks as worse than any time. Percentiles use the nearest-rank rule. Demand varies between realizations when demand variation is on, so waiting proxy and undelivered units then mix demand and service effects.'));
    const finals = r.results.map((x: CaseResult) => (x.ok ? x.metrics.finalHours : null));
    out.append(h('h3', {}, 'Final delivery time'), histogram(finals, base?.finalHours ?? null, 'hours'));
    out.append(h('h3', {}, 'Sites at risk'), table(['Site', 'Requested units', 'Average share delivered', 'Fully served', 'Nothing delivered'],
      [...d.sites].sort((a, b) => a.pFull - b.pFull || (a.siteId < b.siteId ? -1 : 1)).map((x) => [siteName(s, x.siteId), fmtNum(x.requested), fmtPct(x.meanShare), fmtPct(x.pFull), fmtPct(x.pNone)])));
    if (d.drivers.length > 0) {
      out.append(h('h3', {}, 'What went with the worst outcomes'),
        h('p', { class: 'muted small' }, 'Average waiting proxy in realizations where the event happened compared with those where it did not. An association in this sample, not proof of cause: events often happen together.'),
        table(['Event', 'Realizations', `With (${PROXY_UNIT})`, `Without (${PROXY_UNIT})`], d.drivers.map((x) => [x.label, String(x.times), fmtNum(x.meanProxyWith, 1), fmtNum(x.meanProxyWithout, 1)])));
    }
    out.append(h('p', { class: 'muted small' }, 'On the map: circles mark road sections that closed (number = percent of realizations); site labels show the share of realizations in which the site was fully served.'));
    return out;
  }

  function matchedBlock(m: NonNullable<typeof matched>): HTMLElement {
    const [a, b] = m.value.arms;
    if (!a || !b) return h('div', {});
    const ok = (r: Run, scenario: Scenario): CaseMetrics[] => r.results.map((x) => (x.ok ? x.metrics : failedMetrics(scenario, app.state.horizonHours)));
    const out = h('div', {}, h('h3', {}, 'Matched comparison'),
      h('p', { class: 'muted small' }, `Both configurations faced the same ${a.run.results.length} disruptions (same seeds, same road sections). B minus A; lower is better. A = ${m.labels[0]}, B = ${m.labels[1]}.`));
    const pairs: [string, (x: CaseMetrics) => number | null, (v: number) => string][] = [
      ['Final delivery', (x) => x.finalHours, (v) => fmtHours(Math.abs(v))], ['Time to 90 %', (x) => x.t90, (v) => fmtHours(Math.abs(v))],
      [`Waiting proxy (${PROXY_UNIT})`, (x) => x.proxy, (v) => fmtNum(Math.abs(v), 1)], ['Units not delivered', (x) => x.unmet, (v) => fmtNum(Math.abs(v), 1)],
    ];
    const rows = pairs.map(([label, pick, f]) => {
      const p = pairedDifference(ok(a.run, m.scenarios[0]), ok(b.run, m.scenarios[1]), pick);
      const sign = (v: number): string => `${v < 0 ? '−' : '+'}${f(v)}`;
      return [label, p.meanDifference === null ? 'n/a' : sign(p.meanDifference), p.ci95 ? `${sign(p.ci95[0])} to ${sign(p.ci95[1])}` : 'n/a', `${p.bBetter} / ${p.tie} / ${p.bWorse}`];
    });
    out.append(table(['Measure', 'Mean difference (B − A)', '95 % interval of the mean', 'B better / equal / worse'], rows));
    const sa = a.run.resilience, sb = b.run.resilience;
    out.append(table(['Configuration', '90 % within horizon', 'Everything delivered', 'Median final delivery', '95th percentile final delivery', 'Expected undelivered units'],
      [[m.labels[0], fmtPct(sa.pT90), fmtPct(sa.pFull), hoursOrNone(sa.finalHours.p50), hoursOrNone(sa.finalHours.p95), fmtNum(sa.expectedUnmet, 1)],
        [m.labels[1], fmtPct(sb.pT90), fmtPct(sb.pFull), hoursOrNone(sb.finalHours.p50), hoursOrNone(sb.finalHours.p95), fmtNum(sb.expectedUnmet, 1)]]));
    out.append(h('p', { class: 'muted small' }, 'The interval is a normal approximation over the realizations with a value in both runs; where a time is "not reached" in only one of them, the pair is counted in the better/worse tally but not in the mean.'));
    return out;
  }

  function criticalBlock(c: NonNullable<typeof critical>): HTMLElement {
    const base = c.value.baseline?.ok ? c.value.baseline.metrics : null;
    const rows = c.value.rows.map((r, i) => {
      const m = r.result?.ok ? r.result.metrics : null;
      const planned = r.result !== null;
      return [`${i + 1}. ${r.link.name || r.link.id}${r.link.bridge ? ' (bridge)' : ''}`, r.screening.cutOffUnits > 0 ? `${r.screening.cutOff.map((id) => siteName(c.scenario, id)).slice(0, 3).join(', ')}${r.screening.cutOff.length > 3 ? '…' : ''} (${fmtNum(r.screening.cutOffUnits)} units)` : 'none',
        fmtNum(r.screening.delayUnitHours, 0), !planned ? 'not planned' : m ? hoursOrNone(m.finalHours) : 'failed', !planned || !m || !base ? '' : `${m.unmet > base.unmet ? '+' : ''}${fmtNum(m.unmet - base.unmet, 0)}`,
        !planned || !m || !base ? '' : `${m.proxy - base.proxy >= 0 ? '+' : '−'}${fmtNum(Math.abs(m.proxy - base.proxy), 1)}`];
    });
    return h('div', {}, h('h3', {}, 'Critical links'),
      h('p', { class: 'muted small' }, `${c.value.screened} road sections and bridges on the routes were screened by closing each one and comparing the best driving time to every site. The ${c.value.evaluated} worst were then planned in full with only that link closed. Ranked by units cut off, then by delay. Undisturbed final delivery: ${base ? hoursOrNone(base.finalHours) : 'n/a'}.`),
      table(['Link', 'Sites cut off', 'Delay (unit-hours)', 'Final delivery with the link closed', 'Undelivered units vs undisturbed', `Waiting proxy vs undisturbed`], rows,
        (i) => { const r = c.value.rows[i]; if (r) map.focus(r.link.location); }),
      h('p', { class: 'muted small' }, 'Screening uses the fastest vehicle and the nearest origin per site; a cut-off site shown here has no road route at all. Click a link name to centre the map on it.'));
  }

  function build(): void {
    clear(root);
    const s = app.state.scenario;
    root.append(h('h2', { class: 'panel-title' }, 'Disruption simulation and resilience'));
    root.append(h('p', { class: 'muted' }, 'Runs the same plan many times under random disruptions you define, on the built-in road network. The seeds fix the draws, so a run can be repeated exactly and two configurations can be compared on identical disruptions. Results describe the model you set up, not a forecast.'));
    const bad = unsupported(s);
    if (bad) root.append(h('div', { class: 'notice warn', role: 'status' }, bad));
    const m = model();
    root.append(h('div', { class: 'filters' },
      numberInput('Realizations', m.realizations, 1, SIMULATION_LIMITS.realizations, 1, (v) => save({ ...model(), realizations: Math.round(v) })),
      numberInput('Simulation seed', m.simulationSeed, 0, 4294967295, 1, (v) => save({ ...model(), simulationSeed: Math.round(v) })),
      numberInput('Scenario seed', m.scenarioSeed, 0, 4294967295, 1, (v) => save({ ...model(), scenarioSeed: Math.round(v) })),
      horizonField(app)));
    root.append(h('details', { class: 'explain', open: 'true' }, h('summary', {}, 'Disruption model'), ...GROUPS.map(groupBlock), criticalNamed()));
    const lib = app.state.library.filter((e) => e.scenario.id !== s.id);
    if (lib.length > 0 && !lib.some((e) => e.scenario.id === partner)) partner = (lib[0] as typeof lib[number]).scenario.id;
    const busy = controller !== null;
    root.append(h('div', { class: 'row actions' },
      h('button', { type: 'button', class: 'btn primary', disabled: busy || bad !== null, onclick: () => void simulateNow() }, 'Run simulation'),
      h('label', { class: 'field inline' }, h('span', {}, 'Critical links to plan'), numberInput('Critical links to plan', topK, 1, 20, 1, (v) => { topK = Math.round(v); })),
      h('button', { type: 'button', class: 'btn', disabled: busy || bad !== null, onclick: () => void criticalNow() }, 'Find critical links'),
      lib.length > 0 ? select('Compare with', lib.map((e) => [e.scenario.id, e.scenario.name] as [string, string]), partner, (v) => { partner = v; }) : h('span', { class: 'muted small' }, 'Save a second scenario to run a matched comparison.'),
      lib.length > 0 ? h('button', { type: 'button', class: 'btn', disabled: busy || bad !== null, onclick: () => void matchedNow() }, 'Run matched comparison') : null,
      busy ? h('button', { type: 'button', class: 'btn', onclick: cancel }, 'Cancel') : null));
    if (progress) {
      root.append(h('div', { class: 'progress', role: 'status' }, h('progress', { max: String(progress.total), value: String(progress.done) }), h('span', { class: 'progress-text' }, `${progress.what}: ${progress.done} of ${progress.total}`)));
    }
    if (error) root.append(h('div', { class: 'notice error', role: 'alert' }, error));
    if (run) root.append(runBlock(run.scenario, run.value));
    if (matched) root.append(matchedBlock(matched));
    if (critical) root.append(criticalBlock(critical));
    if (run || matched) {
      const sites = h('input', { type: 'checkbox' });
      sites.checked = showSites;
      sites.addEventListener('change', () => { showSites = sites.checked; showOnMap(); });
      root.append(h('label', { class: 'check' }, sites, ' Show site risk on the map'));
    }
  }

  app.subscribe((e) => { if (e === 'structure') { run = null; matched = null; critical = null; links = null; if (active) { clearMarks(); render(); } } });
  return { setActive(on) { active = on; if (on) { render(); showOnMap(); } else clearMarks(); } };
}
