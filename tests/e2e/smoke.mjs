// Browser smoke test: edit -> Plan -> inspect -> play/seek/pause -> export -> import -> recalc.
// Serves ./dist under /reliefflow/ (GitHub Pages style subpath). Tile and routing services are mocked; no live network.
// Usage: npm run build && npm run e2e   (uses installed Microsoft Edge or Chrome via playwright-core)
import { createServer } from 'node:http';
import { readFile, writeFile, mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { chromium } from 'playwright-core';

const SUBPATH = '/reliefflow/';
const DIST = join(process.cwd(), 'dist');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' };
const server = createServer(async (req, res) => {
  const path = decodeURIComponent((req.url ?? '/').split('?')[0]);
  if (!path.startsWith(SUBPATH)) { res.writeHead(404).end('outside subpath'); return; }
  const rel = normalize(path.slice(SUBPATH.length) || 'index.html').replace(/^(\.\.[/\\])+/, '');
  try {
    const body = await readFile(join(DIST, rel));
    res.writeHead(200, { 'content-type': TYPES[extname(rel)] ?? 'application/octet-stream' }).end(body);
  } catch { res.writeHead(404).end('not found'); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}${SUBPATH}`;

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' â€” ' + detail : ''}`); };

const channel = process.env.E2E_CHANNEL ?? 'msedge';
const browser = await chromium.launch({ channel });
const context = await browser.newContext({ viewport: { width: 1440, height: 860 }, acceptDownloads: true });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
const PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
let tileRequests = 0;
let osrmRequests = 0;
const external = [];
await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, async (route) => {
  const u = route.request().url();
  if (u.includes('tile.openstreetmap.org')) { tileRequests++; return route.fulfill({ status: 200, contentType: 'image/png', body: PX }); }
  if (u.includes('router.project-osrm.org/route/v1/driving/')) {
    osrmRequests++;
    const m = u.match(/driving\/([\d.]+),([\d.]+);([\d.]+),([\d.]+)/);
    const [a, b, c, d] = m.slice(1).map(Number);
    const mid = [(a + c) / 2 + 0.01, (b + d) / 2 + 0.01];
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ code: 'Ok', routes: [{ distance: 25000, geometry: { coordinates: [[a, b], mid, [c, d]] } }] }) });
  }
  external.push(u);
  return route.abort();
});

try {
  await page.goto(url);
  await page.waitForSelector('#plan-btn');
  check('app loads under subpath with example scenario', (await page.locator('.list-item').count()) === 3);
  check('map and OSM attribution present', (await page.locator('.leaflet-control-attribution', { hasText: 'OpenStreetMap' }).count()) === 1);

  // edit: rename site 1 and change fleet count via UI
  await page.locator('.list-item').first().click();
  const nameInput = page.locator('.card', { hasText: 'Selected site' }).getByLabel('Name');
  await nameInput.fill('Edited <b>shelter</b>');
  await nameInput.press('Tab');
  check('site name edit is shown as text, not HTML', (await page.locator('.list-item', { hasText: '<b>shelter</b>' }).count()) === 1 && (await page.locator('.list-item b').count()) === 0);
  await page.getByRole('tab', { name: 'Fleet' }).click();
  const count = page.getByLabel('Count').first();
  await count.fill('3'); await count.press('Tab');
  const bad = page.getByLabel('Payload (kg)').first();
  await bad.fill('-5'); await bad.press('Tab');
  check('invalid value shows an error and is not applied', (await bad.getAttribute('aria-invalid')) === 'true');

  // plan (estimate-only: no routing requests)
  await page.click('#plan-btn');
  await page.waitForSelector('.kpis');
  check('estimate plan produced with no OSRM requests', osrmRequests === 0 && (await page.locator('.kpi').count()) === 6);
  check('estimate provenance visible', (await page.locator('.warnings li', { hasText: 'straight-line' }).count()) === 1);

  // inspect: select a trip highlights; edit makes plan stale
  await page.locator('button.link', { hasText: /^trip-1$/ }).click();
  check('trip selection highlights a row', (await page.locator('tr.active').count()) >= 1);

  // playback
  const slider = page.getByLabel('Elapsed simulated time');
  const clock = page.locator('.clock');
  check('playback is not autoplaying', ((await clock.textContent()) ?? '').startsWith('00:00:00'));
  await page.getByRole('button', { name: 'Play' }).click();
  await page.waitForTimeout(1200);
  await page.getByRole('button', { name: 'Pause' }).click();
  const paused = await clock.textContent();
  await page.waitForTimeout(400);
  check('play advances time and pause holds it', !paused.startsWith('00:00:00') && (await clock.textContent()) === paused, paused);
  check('vehicle markers rendered', (await page.locator('.vehicle').count()) >= 1);
  const max = Number(await slider.getAttribute('max'));
  await slider.fill(String(max));
  check('seek to end shows all trips delivered', /Trips delivered (\d+)\/\1/.test((await page.locator('.pb-status').textContent()) ?? ''), await page.locator('.pb-status').textContent());
  await slider.fill('0');
  check('seek back to start resets deliveries', /Trips delivered 0\//.test((await page.locator('.pb-status').textContent()) ?? ''));
  await page.getByRole('button', { name: 'Restart' }).click();
  check('restart returns to t=0 paused', ((await clock.textContent()) ?? '').startsWith('00:00:00'));

  // theme persistence
  await page.getByRole('button', { name: 'Dark' }).click();
  check('dark theme applied', (await page.evaluate(() => document.documentElement.dataset.theme)) === 'dark');
  await page.reload(); await page.waitForSelector('#plan-btn');
  check('theme preference persists across reload', (await page.evaluate(() => document.documentElement.dataset.theme)) === 'dark');
  check('scenario edits persist across reload', (await page.locator('.list-item', { hasText: '<b>shelter</b>' }).count()) === 1);

  // export
  await page.getByRole('tab', { name: 'Scenario' }).click();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export JSON' }).click()]);
  const dir = await mkdtemp(join(tmpdir(), 'rf-'));
  const file = join(dir, 'export.json');
  await dl.saveAs(file);
  const exported = JSON.parse(await readFile(file, 'utf8'));
  check('export is versioned JSON of inputs only', exported.schemaVersion === 1 && !('trips' in exported) && exported.fleet[0].count === 3);

  // invalid import preserves state
  const bad2 = join(dir, 'bad.json');
  await writeFile(bad2, '{"schemaVersion":1,"id":"x"}');
  await page.setInputFiles('input[type=file]', bad2);
  await page.waitForSelector('.toast.show.error');
  check('invalid import rejected and current scenario kept', (await page.locator('.scenario-name').textContent()) === 'Fictional Finnish flood relief exercise');

  // restore example, then import our export, recalc
  await page.getByRole('button', { name: 'Restore example' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('tab', { name: 'Sites' }).click();
  check('restore example resets the edit', (await page.locator('.list-item', { hasText: '<b>shelter</b>' }).count()) === 0);
  await page.getByRole('tab', { name: 'Scenario' }).click();
  await page.setInputFiles('input[type=file]', file);
  await page.waitForSelector('.toast.show.info');
  await page.getByRole('tab', { name: 'Sites' }).click();
  check('import restores exported scenario', (await page.locator('.list-item', { hasText: '<b>shelter</b>' }).count()) === 1);
  check('results marked as no plan after import', (await page.locator('.empty').count()) === 1);

  // road routing with disclosure, mocked service
  await page.selectOption('#mode', 'road');
  await page.click('#plan-btn');
  await page.getByRole('button', { name: 'Send and plan' }).waitFor();
  check('road mode requires disclosure before any request', osrmRequests === 0);
  await page.getByRole('button', { name: 'Send and plan' }).click();
  await page.waitForSelector('.kpis', { timeout: 30000 });
  check('road plan used service legs (3 sites x 2 directions)', osrmRequests === 6, `requests=${osrmRequests}`);
  const before = osrmRequests;
  await page.getByRole('button', { name: 'Play' }).click();
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'Pause' }).click();
  check('playback makes no routing requests', osrmRequests === before);
  check('road routes marked as road', (await page.locator('path.route-road').count()) > 0);

  // stale invalidation
  await page.getByRole('tab', { name: 'Fleet' }).click();
  const c2 = page.getByLabel('Count').first();
  await c2.fill('1'); await c2.press('Tab');
  const outCount = await page.locator('.notice', { hasText: 'Out of date' }).count();
  const playDisabled = await page.getByRole('button', { name: 'Play' }).isDisabled();
  check('editing marks results out of date and disables playback', outCount === 1 && playDisabled, `notices=${outCount} playDisabled=${playDisabled}`);

  check('no unexpected external requests', external.length === 0, external.join(','));
  check('no uncaught page errors', errors.length === 0, errors.join(' | '));
  check('tiles were requested via mock only', tileRequests > 0);
} catch (e) {
  check('smoke run completed', false, String(e));
  await page.screenshot({ path: join(process.cwd(), '.local', 'e2e-failure.png') }).catch(() => undefined);
} finally {
  await browser.close();
  server.close();
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);

