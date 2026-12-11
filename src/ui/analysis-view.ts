import type { App } from '../application/app';
import { amounts, deliveryRecords, deliverySeries, filterTrips, siteService, utilisationOf, type Filter, type Measure } from '../domain/analysis';
import { measuresOf } from '../domain/measures';
import { PHASE_KINDS } from '../domain/model';
import { expandVehicles } from '../domain/scheduler';
import { gantt, PHASE_LABEL, stepChart } from './charts';
import { clear, h, keepFocus } from './dom';
import { fmtHours, fmtNum } from './format';
import { measuresBlock } from './measures-view';
import { kpi, select, table, utilisationBar } from './widgets';

const MEASURE_UNIT: Record<Measure, string> = { massKg: 'kg', volumeM3: 'm³', slots: 'pallet positions', units: 'units' };
const MAX_PHASE_ROWS = 200;

export function createAnalysisView(root: HTMLElement, app: App): { setActive(on: boolean): void } {
  let filter: Filter = {};
  let measure: Measure = 'massKg';
  let active = false;

  function render(): void {
    if (active) keepFocus(root, build);
  }

  function build(): void {
    clear(root);
    const { plan, scenario } = app.state;
    root.append(h('h2', { class: 'panel-title' }, 'Timeline and delivery analysis'));
    if (!plan) { root.append(h('p', { class: 'muted' }, 'No plan yet. Press Plan to analyse the schedule.')); return; }

    if (app.isStale()) {
      root.append(h('div', { class: 'notice warn', role: 'status' }, 'Out of date: the scenario changed after this plan was calculated. Press Plan to update the analysis.'));
      return;
    }

    const siteName = (id: string): string => scenario.sites.find((x) => x.id === id)?.name ?? id;
    const item = scenario.catalogue.find((x) => x.id === filter.itemId);
    const vehicles = expandVehicles(scenario.fleet).map((v) => v.id);
    // drop filters that point at something that no longer exists
    filter = {
      vehicleId: vehicles.includes(filter.vehicleId ?? '') ? filter.vehicleId : undefined,
      siteId: scenario.sites.some((x) => x.id === filter.siteId) ? filter.siteId : undefined,
      itemId: item?.id,
    };
    if (measure === 'units' && !item) measure = 'massKg';
    const set = (patch: Filter): void => { filter = { ...filter, ...patch }; render(); };
    const measures: [string, string][] = [['massKg', 'Mass (kg)'], ['volumeM3', 'Volume (m³)'], ['slots', 'Pallet positions']];
    if (item) measures.push(['units', `Quantity (${item.unit})`]);
    root.append(h('div', { class: 'filters' },
      select('Vehicle', [['', 'All vehicles'], ...vehicles.map((v) => [v, v] as [string, string])], filter.vehicleId ?? '', (v) => set({ vehicleId: v || undefined })),
      select('Site', [['', 'All sites'], ...scenario.sites.map((x) => [x.id, x.name] as [string, string])], filter.siteId ?? '', (v) => set({ siteId: v || undefined })),
      select('Cargo item', [['', 'All items'], ...scenario.catalogue.map((x) => [x.id, x.name] as [string, string])], filter.itemId ?? '', (v) => set({ itemId: v || undefined })),
      select('Measure', measures, measure, (v) => { measure = v as Measure; render(); })));

    if (plan.unallocated.length > 0) {
      root.append(h('div', { class: 'notice warn' }, `Incomplete plan: ${fmtNum(plan.metrics.unallocatedUnits)} unit(s) are unallocated. Times below cover assigned trips only.`));
    }

    root.append(measuresBlock(app, measuresOf(scenario, plan, app.state.horizonHours), siteName));
    const trips = filterTrips(plan, filter);
    const records = deliveryRecords(plan).filter((r) => (!filter.vehicleId || r.vehicleId === filter.vehicleId) && (!filter.siteId || r.siteId === filter.siteId) && (!filter.itemId || r.itemId === filter.itemId));
    const series = deliverySeries(scenario, plan, filter, measure);
    const unit = measure === 'units' ? `${item?.unit ?? 'unit'}(s)` : MEASURE_UNIT[measure];
    const delivered = series.points[series.points.length - 1]?.delivered ?? 0;
    const when = (hours: number | undefined): string => (hours === undefined ? 'none' : fmtHours(hours));
    const wrap = h('div', {});
    wrap.append(h('div', { class: 'kpis wide' },
      kpi('First delivery', when(records[0]?.hours), 'unload completed'),
      kpi('Final delivery', when(records[records.length - 1]?.hours), series.unallocated ? 'demand still unmet' : 'unload completed'),
      kpi('Last return', when(trips.length ? Math.max(...trips.map((t) => t.endHours)) : undefined), 'of the selected trips'),
      kpi('Delivered', `${fmtNum(delivered, 1)} ${unit}`, series.requested === null ? 'by this vehicle' : `of ${fmtNum(series.requested, 1)} requested · ${fmtNum(series.unallocated ?? 0, 1)} unallocated`)));

    wrap.append(h('h3', {}, 'Vehicle timeline'),
      gantt(trips, filter.vehicleId ? [filter.vehicleId] : vehicles, plan.metrics.makespanHours, siteName));
    const phaseRows = trips.slice(0, MAX_PHASE_ROWS).map((t) => [t.id, t.vehicleInstanceId, siteName(t.siteId),
      ...PHASE_KINDS.map((k) => `${fmtHours(t.phases[k].startHours)} – ${fmtHours(t.phases[k].endHours)}`)]);
    wrap.append(h('details', { class: 'explain' }, h('summary', {}, `Phase times as a table${trips.length > MAX_PHASE_ROWS ? ` (first ${MAX_PHASE_ROWS} trips)` : ''}`),
      table(['Trip', 'Vehicle', 'Site', ...PHASE_KINDS.map((k) => PHASE_LABEL[k])], phaseRows)));

    wrap.append(h('h3', {}, `Delivered and remaining over time (${unit})`));
    if (filter.vehicleId) wrap.append(h('p', { class: 'muted small' }, 'Remaining demand is not shown for a single vehicle: demand does not belong to a vehicle.'));
    wrap.append(stepChart(series, plan.metrics.makespanHours, unit));

    const services = siteService(scenario, plan, { itemId: filter.itemId, fraction: 1 }).filter((x) => !filter.siteId || x.siteId === filter.siteId);
    const progress = services.map((x) => {
      const asLines = (key: 'requested' | 'delivered' | 'unallocated'): number => {
        if (measure === 'units') return x.items.reduce((n, i) => n + i[key], 0);
        return amounts(scenario, x.items.map((i) => ({ itemId: i.itemId, quantity: i[key] })))[measure];
      };
      const requested = asLines('requested');
      const planned = asLines('delivered');
      const share = requested > 0 ? planned / requested : null;
      const meter = share === null ? h('span', {}, 'N/A') : h('div', {},
        h('div', { class: 'meter', role: 'img', 'aria-label': `${Math.round(share * 100)} percent planned` }, h('i', { style: `width:${share * 100}%` })),
        h('small', {}, `${fmtNum(planned, 1)} of ${fmtNum(requested, 1)}`));
      const status = x.items.length === 0 ? 'No demand' : x.completionHours !== null ? `✓ ${fmtHours(x.completionHours)}`
        : `✕ Incomplete: ${x.items.reduce((n, i) => n + i.unallocated, 0)} unit(s) unallocated`;
      return [siteName(x.siteId), meter, x.firstDeliveryHours === null ? 'none' : fmtHours(x.firstDeliveryHours), status];
    });
    wrap.append(h('h3', {}, `Delivery progress by site (${unit}, whole plan)`),
      filter.vehicleId ? h('p', { class: 'muted small' }, 'Covers all vehicles.') : '',
      table(['Site', 'Planned delivery', 'First delivery', 'Complete at'], progress));

    const u = utilisationOf(trips);
    wrap.append(h('h3', {}, 'Capacity utilisation of the selected trips'),
      filter.itemId ? h('p', { class: 'muted small' }, 'Whole loads of trips that carry the selected item.') : '',
      utilisationBar('Mass', u.mass, 'kg'), utilisationBar('Volume', u.volume, 'm³'), utilisationBar('Pallet positions', u.slots, 'slots'));
    root.append(wrap);
  }

  app.subscribe((e) => { if (e === 'plan' || e === 'structure' || e === 'values' || e === 'horizon') render(); });
  return { setActive(on) { active = on; render(); } };
}
