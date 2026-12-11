import type { App } from '../application/app';
import { KOTKA_BRIDGES, KOUVOLA_BRIDGES } from '../application/case-study';
import type { Closure } from '../domain/model';
import { h, icon, iconButton } from './dom';
import { fmtHours, fmtKm, fmtNum } from './format';
import type { MapView } from './map';
import { accessLegend } from './network-layers';

export interface CaseStudyActions { setView(view: 'plan' | 'playback' | 'compare'): void; confirmDiscard(what: string): Promise<boolean> }

interface Step {
  title: string;
  /** Paragraphs shown once the step has run. */
  text(): string[];
  /** What pressing the button on the previous step does. */
  button: string;
  run(): Promise<boolean>;
}

/** A guided walk through one fictional disruption. It only uses ordinary application actions. */
export function createCaseStudy(root: HTMLElement, app: App, map: MapView, actions: CaseStudyActions): { start(): void } {
  const card = h('section', { class: 'case glass', 'aria-label': 'Guided case study', hidden: true });
  root.append(card);
  let step = 0;
  let working = false;
  let open = '';

  const plan = async (closures: readonly Closure[]): Promise<boolean> => {
    app.setClosures(closures);
    await app.plan();
    return app.state.plan !== null && !app.isStale();
  };
  const outcome = (): string => {
    const m = app.state.plan?.metrics;
    if (!m) return '';
    return `${m.tripCount} trips, ${fmtKm(m.totalDistanceKm)} driven, last vehicle back after ${fmtHours(m.makespanHours)}, ${fmtNum(m.unallocatedUnits)} units not delivered.`;
  };

  const steps: Step[] = [
    {
      title: 'A fictional winter preparedness run', button: 'Load the example and plan',
      text: () => ['A warehouse in Lahti supplies twenty sites in Southeast Finland. Imagine a prolonged power outage in severe winter weather. You will plan the deliveries on the open road network, then close bridges on the Kymijoki river in turn.', 'The roads and bridges are real map features; the outage, the weather, the closures and all demand are fictional. This replaces the current scenario.'],
      run: () => Promise.resolve(true),
    },
    {
      title: 'The open network', button: 'Close two bridges',
      text: () => [`All sites are served. ${outcome()}`, 'Roads are coloured by one-way drive time from the warehouse. Try the Playback view: vehicles follow the road geometry.'],
      run: async () => {
        if (!(await actions.confirmDiscard('Load the case study scenario?'))) return false;
        app.loadExample('southeast');
        actions.setView('plan');
        if (!(await plan([]))) return false;
        open = outcome();
        return true;
      },
    },
    {
      title: 'Two bridges near Kouvola close', button: 'Close the bridges into Kotka',
      text: () => [`Vehicles now take another crossing. ${outcome()}`, `Before: ${open}`, 'Red crosses mark the closures; dotted lines show the routes that are no longer available. The results panel lists the detour per site. Fleet totals can move either way, because the planner reassigns trips among vehicles.'],
      run: () => plan(KOUVOLA_BRIDGES),
    },
    {
      title: 'The bridges into central Kotka close', button: 'Compare with the open network',
      text: () => {
        const cut = [...new Set(app.state.plan?.unallocated.map((u) => app.state.scenario.sites.find((s) => s.id === u.siteId)?.name ?? u.siteId) ?? [])];
        return [`No road of the dataset leads to: ${cut.join('; ')}. Their cargo is reported as not delivered rather than sent along a straight line.`, outcome()];
      },
      run: () => plan([...KOUVOLA_BRIDGES, ...KOTKA_BRIDGES]),
    },
    {
      title: 'What the closures cost', button: 'Remove closures and finish',
      text: () => ['The table compares the same demand and fleet with and without the closures. Note that a shorter total can simply mean that less is delivered.', 'Real decisions need current road authority information, vehicle limits and local knowledge. None of that is modelled here.'],
      run: async () => { actions.setView('compare'); document.getElementById('disruption')?.scrollIntoView(); return true; },
    },
  ];

  const show = (visible: boolean): void => {
    card.hidden = !visible;
    root.classList.toggle('case-open', visible);
  };
  function close(): void { show(false); map.showAccess(null); }

  /** Steps after the introduction and before the comparison colour the roads. */
  const coloured = (): boolean => step > 0 && step < steps.length - 1;

  function render(): void {
    const s = steps[step] as Step;
    const next = steps[step + 1];
    card.replaceChildren(
      h('div', { class: 'card-head' }, h('small', { class: 'muted' }, `Case study · ${step + 1} of ${steps.length}`), iconButton('x', 'Close case study', close)),
      h('h3', {}, s.title), ...s.text().map((t) => h('p', {}, t)),
      ...(coloured() ? [accessLegend()] : []),
      h('div', { class: 'btn-row' }, h('button', { type: 'button', class: 'btn primary', disabled: working, onclick: () => { void advance(); } }, icon('route', 16), working ? 'Calculating…' : next ? s.button : 'Remove closures and finish')));
  }

  async function advance(): Promise<void> {
    if (working) return;
    const next = steps[step + 1];
    if (step > 0 && !app.state.scenario.id.startsWith('southeast-finland-exercise')) {
      app.say('info', 'The case study ended because another scenario was opened.');
      return close();
    }
    if (!next) { app.clearClosures(); actions.setView('plan'); void app.plan(); return close(); }
    working = true;
    render();
    const ok = await next.run();
    working = false;
    if (card.hidden) return;
    if (ok) {
      step++;
      const speed = app.state.scenario.fleet[0]?.maxSpeedKmh;
      map.showAccess(speed !== undefined && coloured() ? { speedKmh: speed } : null);
    }
    render();
  }

  return {
    start() { step = 0; working = false; show(true); render(); },
  };
}
