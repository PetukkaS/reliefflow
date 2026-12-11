import type { App } from '../application/app';
import { expandVehicles } from '../domain/scheduler';
import { buildPlayback, evaluate, type PlaybackFrame, type PlaybackModel, type VehicleStatus } from '../domain/playback';
import { h, icon } from './dom';
import { fmtClock } from './format';
import type { MapView } from './map';

const SPEEDS = [1, 10, 60, 300, 1200];
const TEXT_INTERVAL_MS = 100;
const SUMMARY: Record<VehicleStatus, string> = {
  idle: 'idle', waiting: 'waiting at depot', loading: 'loading', outbound: 'outbound', delivering: 'unloading', returning: 'returning', finished: 'finished', 'no-geometry': 'no geometry',
};

/**
 * Browser playback: derives state from the pure evaluator using frame timestamps.
 * No routing requests, no scenario writes, no autoplay; the frame loop stops on pause/completion/stale plan.
 */
export type PlaybackListener = (frame: PlaybackFrame | null, timeSeconds: number) => void;

export function createPlayback(root: HTMLElement, app: App, map: MapView, onUpdate: PlaybackListener): void {
  let model: PlaybackModel | null = null;
  let labels = new Map<string, string>();
  let time = 0;
  let speed = 300;
  let playing = false;
  let raf = 0;
  let lastTs = 0;
  let lastText = -Infinity;

  const playBtn = h('button', { type: 'button', class: 'icon-btn primary round', 'aria-label': 'Play', title: 'Play (Space)' }, icon('play', 20));
  const restartBtn = h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Restart', title: 'Restart at t = 0' }, icon('restart'));
  const slider = h('input', { type: 'range', min: '0', max: '0', step: '1', value: '0', 'aria-label': 'Elapsed simulated time', class: 'scrub' });
  const speedSel = h('select', { 'aria-label': 'Playback speed' }, ...SPEEDS.map((s) => h('option', { value: String(s), selected: s === speed }, `${s}×`)));
  const clock = h('output', { class: 'clock', 'aria-live': 'off' }, '00:00:00 / 00:00:00');
  const status = h('div', { class: 'pb-status', role: 'status', 'aria-live': 'polite' }, 'Plan a scenario to enable playback.');
  root.append(h('div', { class: 'pb-row' }, restartBtn, playBtn, slider, clock, h('label', { class: 'speed' }, h('span', { class: 'visually-hidden' }, 'Speed'), speedSel)), status);

  const endSec = (): number => model?.endSeconds ?? 0;

  function frameNow(): PlaybackFrame | null { return model ? evaluate(model, time) : null; }

  function paint(announce: boolean): void {
    const f = frameNow();
    slider.value = String(Math.round(time));
    clock.textContent = `${fmtClock(time)} / ${fmtClock(endSec())}`;
    slider.setAttribute('aria-valuetext', clock.textContent);
    if (!f || !model) return;
    map.setVehicles(f.vehicles, labels);
    if (announce) {
      onUpdate(f, time);
      const counts = new Map<VehicleStatus, number>();
      for (const v of f.vehicles) counts.set(v.status, (counts.get(v.status) ?? 0) + 1);
      const parts = [...counts].map(([s, n]) => `${n} ${SUMMARY[s]}`).join(', ');
      status.textContent = `Trips delivered ${f.deliveredTrips}/${model.tripCount} · ${parts}` + (time >= endSec() ? ' · plan complete (assigned trips only)' : '');
    }
  }

  function setPlaying(on: boolean): void {
    playing = on;
    playBtn.replaceChildren(icon(on ? 'pause' : 'play', 20));
    playBtn.setAttribute('aria-label', on ? 'Pause' : 'Play');
    playBtn.title = on ? 'Pause (Space)' : 'Play (Space)';
    cancelAnimationFrame(raf);
    if (on) { lastTs = 0; raf = requestAnimationFrame(tick); }
    paint(true);
  }

  function tick(ts: number): void {
    if (!playing) return;
    if (lastTs > 0) time = Math.min(endSec(), time + ((ts - lastTs) / 1000) * speed);
    lastTs = ts;
    const done = time >= endSec();
    const announce = ts - lastText >= TEXT_INTERVAL_MS || done;
    if (announce) lastText = ts;
    paint(announce);
    if (done) { setPlaying(false); return; }
    raf = requestAnimationFrame(tick);
  }

  function disable(msg: string): void {
    setPlaying(false);
    model = null; time = 0;
    map.clearVehicles();
    onUpdate(null, 0);
    slider.max = '0'; slider.value = '0'; slider.disabled = true; playBtn.disabled = true; restartBtn.disabled = true; speedSel.disabled = true;
    clock.textContent = '00:00:00 / 00:00:00';
    status.textContent = msg;
  }

  function load(): void {
    const { plan, scenario } = app.state;
    if (!plan || !scenario.depot || app.isStale()) return disable(plan ? 'Plan is out of date. Press Plan to enable playback.' : 'Plan a scenario to enable playback.');
    const vehicles = expandVehicles(scenario.fleet);
    const hubAt = new Map((scenario.hubs ?? []).map((x) => [x.id, x.location]));
    const typeHome = new Map(scenario.fleet.map((v) => [v.id, v.home !== undefined ? hubAt.get(v.home) : undefined]));
    model = buildPlayback(plan, scenario.depot.location, vehicles.map((v) => { const home = typeHome.get(v.typeId); return home ? { ...v, home } : v; }));
    labels = new Map(vehicles.map((v) => [v.id, v.id.replace(/^.*#/, '')]));
    time = 0;
    const empty = model.endSeconds <= 0;
    slider.max = String(Math.ceil(model.endSeconds)); slider.disabled = empty; playBtn.disabled = empty; restartBtn.disabled = false; speedSel.disabled = false;
    map.clearVehicles();
    paint(true);
    if (empty) status.textContent = plan.trips.length === 0 ? 'No trips to animate (nothing was assigned).' : 'Zero-duration plan: nothing to animate.';
    else if (model.unusableLegs > 0) status.textContent += ` · ${model.unusableLegs} leg(s) have no usable geometry and will not animate.`;
  }

  playBtn.addEventListener('click', () => { if (!model) return; if (!playing && time >= endSec()) time = 0; setPlaying(!playing); });
  restartBtn.addEventListener('click', () => { time = 0; setPlaying(false); paint(true); });
  slider.addEventListener('input', () => { time = Math.min(endSec(), Number(slider.value)); paint(true); });
  speedSel.addEventListener('change', () => { speed = Number(speedSel.value); });
  document.addEventListener('visibilitychange', () => { if (document.hidden && playing) setPlaying(false); });
  document.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement;
    if (e.code === 'Space' && model && !(t instanceof HTMLInputElement && t.type !== 'range') && !(t instanceof HTMLSelectElement) && !(t instanceof HTMLButtonElement) && !(t instanceof HTMLTextAreaElement) && !t.closest('summary, a')) {
      e.preventDefault(); playBtn.click();
    }
  });

  app.subscribe((e) => { if (e === 'plan' || e === 'structure' || e === 'values') load(); });
  load();
}
