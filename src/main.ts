import './styles.css';
import { createApp, exampleScenario } from './application/app';
import { GALLERY } from './application/examples';
import { roadClosurePoints, usesBuiltInNetwork } from './application/network';
import type { Scenario } from './domain/model';
import { DEFAULT_OSRM_URL } from './infrastructure/routing';
import { exportJson } from './infrastructure/persistence';
import { dialog, h, icon } from './ui/dom';
import { createMap } from './ui/map';
import { createPlayback } from './ui/playback-controller';
import { createAnalysisView } from './ui/analysis-view';
import { createCaseStudy } from './ui/case-study';
import { createCompareView } from './ui/compare-view';
import { createOptimizeView } from './ui/optimize-view';
import { createResilienceView } from './ui/resilience-view';
import { createResults } from './ui/results';
import { createServicePanel } from './ui/service-panel';
import { createEditor } from './ui/scenario-editor';
import { createThemeSwitch } from './ui/theme';

const app = createApp();
const $ = (id: string): HTMLElement => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing #${id}`);
  return el;
};

const map = createMap($('map'), app);
const leftPanel = $('panel-left');
const rightPanel = $('panel-right');

async function confirmDiscard(what: string): Promise<boolean> {
  return (await dialog(what, [h('p', {}, 'This replaces the current scenario. Export it first if you want to keep a copy.')], [
    { label: 'Cancel', value: 'cancel' }, { label: 'Continue', value: 'ok', primary: true }])) === 'ok';
}

function showAbout(): void {
  void dialog('About ReliefFlow', [
    h('p', {}, 'ReliefFlow is an experimental humanitarian logistics planning and analysis application. It plans deliveries from depots and hubs on a built-in road network and measures the result.'),
    h('p', {}, 'Limitations: the models and the bundled fictional scenarios are not operationally validated. Road routes are passenger-car routes without vehicle size, weight or turn restrictions, so they do not establish truck or bridge access. Closures and demand are your own assumptions.'),
    h('p', { id: 'app-version' }, `Version ${__APP_VERSION__}. Source-available for noncommercial use under the PolyForm Noncommercial License 1.0.0 (see LICENSE.txt in the site root).`),
    h('p', {}, 'Road data © OpenStreetMap contributors, ',
      h('a', { href: 'https://opendatacommons.org/licenses/odbl/1-0/', target: '_blank', rel: 'noopener' }, 'Open Database License 1.0'), '. ',
      h('a', { href: 'data/README.txt', target: '_blank', rel: 'noopener' }, 'About the data file'), '.'),
  ], [{ label: 'Close', value: 'close', primary: true }]);
}

function exportFile(scenario: Scenario = app.state.scenario): void {
  const blob = new Blob([exportJson(scenario)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: `${scenario.id}.json` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

createEditor($('editor'), app, map, {
  exportJson: () => exportFile(),
  loadExample: (key) => { void confirmDiscard('Load the example scenario?').then((ok) => { if (ok) app.loadExample(key); }); },
  launchGuided: (key) => {
    const g = GALLERY.find((x) => x.key === key);
    void confirmDiscard('Load the example scenario?').then((ok) => { if (ok && g) { app.loadExample(key); setView(g.view); app.say('info', g.guide); } });
  },
  downloadExample: (key) => {
    const url = URL.createObjectURL(new Blob([exportJson(exampleScenario(key))], { type: 'application/json' }));
    const a = h('a', { href: url, download: `${key}.json` });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
  newScenario: () => { void confirmDiscard('Start a new scenario?').then((ok) => { if (ok) app.newScenario(); }); },
  startCaseStudy: () => caseStudy.start(),
});
const results = createResults($('results'), app);
const service = createServicePanel($('service'), app, map);
createPlayback($('playback'), app, map, (frame, time) => { results.updateLive(frame); service.update(time); });
const analysis = createAnalysisView($('analysis'), app);
const compare = createCompareView($('compare'), app, { exportScenario: exportFile, confirmDiscard });
const resilience = createResilienceView($('resilience'), app, map);
const optimize = createOptimizeView($('optimize'), app, map);
const caseStudy = createCaseStudy($('app'), app, map, { setView: (v) => setView(v), confirmDiscard });

// ---- toolbar ----
const planBtn = h('button', { type: 'button', class: 'btn primary big', id: 'plan-btn' }, icon('route', 18), 'Plan');
const cancelBtn = h('button', { type: 'button', class: 'btn big', hidden: true }, 'Cancel');
const modeSel = h('select', { id: 'mode', 'aria-label': 'Routing mode' },
  h('option', { value: 'estimate' }, 'Straight-line estimate'), h('option', { value: 'road' }, 'Road network'));
const unavail = h('label', { class: 'check small', hidden: true }, h('input', { type: 'checkbox', id: 'unavail' }), 'If no road route, use hypothetical straight line');
const nameEl = h('span', { class: 'scenario-name' });
$('toolbar').append(
  h('div', { class: 'brand' }, h('span', { class: 'logo', 'aria-hidden': 'true' }, icon('route', 18)), h('strong', {}, 'ReliefFlow'), h('button', { type: 'button', class: 'disclaimer', 'aria-haspopup': 'dialog', onclick: showAbout }, 'About'), nameEl),
  h('div', { class: 'toolbar-mid' }, h('label', { class: 'visually-hidden', for: 'mode' }, 'Routing mode'), modeSel, unavail),
  h('div', { class: 'toolbar-end' }, planBtn, cancelBtn, createThemeSwitch()));

function syncToolbar(): void {
  nameEl.textContent = app.state.scenario.name;
  modeSel.value = app.state.scenario.settings.routingMode;
  // a hypothetical straight line may replace "no road route" only while nothing is closed
  unavail.hidden = modeSel.value !== 'road' || roadClosurePoints(app.state.scenario).length > 0;
  const busy = app.state.busy !== null;
  planBtn.disabled = busy;
  cancelBtn.hidden = !busy;
  document.title = `${app.state.scenario.name} · ReliefFlow`;
}

modeSel.addEventListener('change', () => {
  app.state.scenario.settings.routingMode = modeSel.value === 'road' ? 'road' : 'estimate';
  app.edited('values');
});
(unavail.querySelector('input') as HTMLInputElement).addEventListener('change', (e) => { app.state.unavailableAsEstimate = (e.target as HTMLInputElement).checked; });
cancelBtn.addEventListener('click', () => app.cancelPlan());

planBtn.addEventListener('click', () => {
  if (app.state.scenario.settings.routingMode === 'road' && !usesBuiltInNetwork(app.state.scenario) && !app.state.roadAcknowledged) {
    void dialog('Send coordinates to a routing service?', [
      h('p', {}, 'This scenario reaches outside the built-in Southeast Finland road data.'),
      h('p', {}, `Road routing sends the depot and site coordinates (not names or cargo) to the public routing server at ${DEFAULT_OSRM_URL}. Requests are throttled and limited to 20 per plan; the demo server is for light, non-commercial use and uses a car profile, which does not prove truck access.`),
      h('p', {}, 'Do not use real or sensitive locations unless you accept this. Estimate-only mode sends nothing.')],
    [{ label: 'Cancel', value: 'cancel' }, { label: 'Use estimate only', value: 'estimate' }, { label: 'Send and plan', value: 'ok', primary: true }]).then((v) => {
      if (v === 'ok') { app.state.roadAcknowledged = true; void app.plan(); }
      else if (v === 'estimate') { app.state.scenario.settings.routingMode = 'estimate'; app.edited('values'); void app.plan(); }
    });
    return;
  }
  void app.plan();
});

// ---- views ----
const VIEWS = [['plan', 'Planning'], ['playback', 'Playback'], ['analysis', 'Analysis'], ['compare', 'Comparison'], ['resilience', 'Resilience'], ['optimize', 'Optimization']] as const;
type View = (typeof VIEWS)[number][0];
const viewButtons = VIEWS.map(([id, label]) => [id, h('button', { type: 'button', class: 'tab', onclick: () => setView(id) }, label)] as const);
$('views').append(...viewButtons.map(([, b]) => b));

function setView(view: View): void {
  $('app').dataset.view = view;
  for (const [id, b] of viewButtons) b.setAttribute('aria-current', id === view ? 'page' : 'false');
  $('results').hidden = view === 'playback';
  $('service').hidden = view !== 'playback';
  $('sheet').hidden = view !== 'analysis' && view !== 'compare' && view !== 'resilience' && view !== 'optimize';
  $('analysis').hidden = view !== 'analysis';
  $('compare').hidden = view !== 'compare';
  $('resilience').hidden = view !== 'resilience';
  $('optimize').hidden = view !== 'optimize';
  service.setActive(view === 'playback');
  analysis.setActive(view === 'analysis');
  compare.setActive(view === 'compare');
  resilience.setActive(view === 'resilience');
  optimize.setActive(view === 'optimize');
}
setView('plan');

// ---- panels ----
function panelToggle(panel: HTMLElement, name: 'panelLeft' | 'panelRight', label: string, startCollapsed: boolean): HTMLButtonElement {
  const btn = h('button', { type: 'button', class: 'icon-btn', 'aria-label': label, title: label, 'aria-controls': panel.id, 'aria-expanded': String(!startCollapsed) }, icon(name));
  panel.classList.toggle('collapsed', startCollapsed);
  btn.addEventListener('click', () => {
    const collapsed = panel.classList.toggle('collapsed');
    btn.setAttribute('aria-expanded', String(!collapsed));
  });
  return btn;
}
const leftToggle = panelToggle(leftPanel, 'panelLeft', 'Toggle scenario panel', window.innerWidth < 760);
const rightToggle = panelToggle(rightPanel, 'panelRight', 'Toggle results panel', window.innerWidth < 1000);
$('toolbar').querySelector('.brand')?.before(leftToggle);
$('toolbar').querySelector('.toolbar-end')?.append(rightToggle);

// ---- messages ----
const toast = $('toast');
let toastTimer = 0;
function syncToast(): void {
  const m = app.state.message;
  toast.replaceChildren();
  toast.className = 'toast glass' + (m ? ` show ${m.kind}` : '');
  if (!m) return;
  toast.append(h('span', {}, m.text), h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Dismiss message', onclick: () => app.clearMessage() }, icon('x', 16)));
  window.clearTimeout(toastTimer);
  if (m.kind === 'info') toastTimer = window.setTimeout(() => app.clearMessage(), 6000);
}

app.subscribe((e) => {
  if (e === 'status' || e === 'structure' || e === 'values') syncToolbar();
  if (e === 'status') syncToast();
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && app.state.placing) app.setPlacing(null); });
syncToolbar();
syncToast();
