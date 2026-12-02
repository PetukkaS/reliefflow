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
  await page.waitForSelector('#results .kpis');
  check('estimate plan produced with no OSRM requests', osrmRequests === 0 && (await page.locator('#results .kpi').count()) === 8);
  check('estimate provenance visible', (await page.locator('.warnings li', { hasText: 'straight-line' }).count()) === 1);

  // inspect: select a trip highlights; edit makes plan stale
  await page.locator('button.link', { hasText: /^trip-1$/ }).click();
  check('trip selection highlights a row', (await page.locator('tr.active').count()) >= 1);

  // playback
  const slider = page.getByLabel('Elapsed simulated time');
  const clock = page.locator('.clock');
  check('playback is not autoplaying', ((await clock.textContent()) ?? '').startsWith('00:00:00'));
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await page.waitForTimeout(1200);
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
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
  check('export is versioned JSON of inputs only', exported.schemaVersion === 2 && !('trips' in exported) && exported.fleet[0].count === 3);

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
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  check('playback makes no routing requests', osrmRequests === before);
  check('road routes marked as road', (await page.locator('path.route-road').count()) > 0);

  // stale invalidation
  await page.getByRole('tab', { name: 'Fleet' }).click();
  const c2 = page.getByLabel('Count').first();
  await c2.fill('1'); await c2.press('Tab');
  const outCount = await page.locator('#results .notice', { hasText: 'Out of date' }).count();
  const playDisabled = await page.getByRole('button', { name: 'Play', exact: true }).isDisabled();
  check('editing marks results out of date and disables playback', outCount === 1 && playDisabled, `notices=${outCount} playDisabled=${playDisabled}`);

  // ---------- v0.2 ----------
  const view = (name) => page.locator('#views').getByRole('button', { name, exact: true }).click();
  const text = async (sel) => (await page.locator(sel).first().textContent()) ?? '';
  const shot = (name) => page.screenshot({ path: join(process.cwd(), '.local', `${name}.png`) });

  // start from the bundled example (20 min loading, 15 min unloading), estimate mode
  await page.getByRole('tab', { name: 'Scenario' }).click();
  await page.getByRole('button', { name: 'Restore example' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.selectOption('#mode', 'estimate');
  const osrmAtStart = osrmRequests;
  await page.click('#plan-btn');
  await page.waitForSelector('#results .kpis');
  await shot('planning-light');
  check('playback starts in the loading phase', /loading/.test(await text('.pb-status')), await text('.pb-status'));

  // playback view with map overlay, forwards and backwards
  await view('Playback');
  const overlayText = async () => (await page.locator('.ov span').allTextContents()).join('|');
  const sl = page.getByLabel('Elapsed simulated time');
  const end = Number(await sl.getAttribute('max'));
  const atStart = await overlayText();
  await sl.fill(String(end));
  const atEnd = await overlayText();
  await shot('playback-light');
  await sl.fill('0');
  check('map overlay follows seeking forwards and backwards', atStart.includes('0%') && atEnd.includes('100%') && (await overlayText()) === atStart, `${atStart} / ${atEnd}`);
  check('overlay legend and site table shown', (await page.locator('#service .legend').count()) >= 1 && (await page.locator('#service tbody tr').count()) === 3);
  await page.locator('#service').getByLabel('Overlay').selectOption('first');
  check('first-delivery overlay shows scheduled times', /\d:\d\d/.test(await overlayText()), await overlayText());
  await page.locator('#service').getByLabel('Overlay').selectOption('item');
  check('item availability overlay shows counts', /\d+\/\d+/.test(await overlayText()), await overlayText());

  // analysis
  await view('Analysis');
  check('overlay removed outside playback view', (await page.locator('.ov').count()) === 0);
  check('Gantt has phase segments of all four kinds', (await Promise.all(['load', 'outbound', 'unload', 'return'].map((k) => page.locator(`.gantt .phase-${k}`).count()))).every((n) => n > 0));
  check('cumulative and remaining lines drawn', (await page.locator('#analysis path.delivered').count()) === 1 && (await page.locator('#analysis path.remaining').count()) === 1);
  await shot('analysis-light');
  await page.locator('#analysis').getByLabel('Cargo item').selectOption('water');
  await page.locator('#analysis').getByLabel('Measure').selectOption('units');
  check('item filter allows a quantity measure', /pallet/.test(await text('#analysis .kpis')));
  await page.locator('#analysis').getByLabel('Vehicle', { exact: true }).selectOption('van#1');
  check('vehicle filter hides remaining demand', (await page.locator('#analysis path.remaining').count()) === 0);

  // keyboard focus survives a view re-render
  const siteFilter = page.locator('#analysis').getByLabel('Site', { exact: true });
  await siteFilter.focus();
  await siteFilter.selectOption({ index: 1 });
  check('focus stays on the filter after re-render', await page.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Site'));

  // scenarios: save, duplicate, open, edit, compare
  await view('Comparison');
  await page.getByRole('button', { name: 'Save current' }).click();
  await page.getByRole('button', { name: /^Duplicate / }).first().click();
  await page.getByRole('button', { name: /^Open .*\(copy\)$/ }).click();
  await view('Planning');
  await page.getByRole('tab', { name: 'Fleet' }).click();
  const loadMin = page.getByLabel('Preparation and loading (min)');
  await loadMin.fill('90'); await loadMin.press('Tab');
  await view('Comparison');
  await page.getByRole('button', { name: 'Save current' }).click();
  await page.getByRole('button', { name: 'Update', exact: true }).click();
  await page.locator('dialog').waitFor({ state: 'detached' });
  const cmp = page.locator('.card', { hasText: 'Compare two scenarios' });
  const ids = await cmp.getByLabel('Baseline').locator('option').evaluateAll((os) => os.map((o) => o.value).filter(Boolean));
  await cmp.getByLabel('Baseline').selectOption(ids[0]);
  await cmp.getByLabel('Comparison').selectOption(ids[1]);
  const opRow = (await cmp.locator('tr', { hasText: 'Total operating time' }).textContent()) ?? '';
  check('comparison shows a difference and names the changed assumption', /\+/.test(opRow) && /Handling times differ/.test(await cmp.textContent()), opRow);
  const sens = page.locator('.card', { hasText: 'Fleet sensitivity' });
  await sens.getByLabel('To count').fill('4'); await sens.getByLabel('To count').press('Tab');
  await page.getByRole('button', { name: 'Run sensitivity' }).click();
  check('sensitivity lists every vehicle count', (await sens.locator('tbody tr').count()) === 5);
  await shot('comparison-light');
  await page.getByRole('button', { name: /^Delete / }).first().click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).last().click();
  await page.locator('dialog').waitFor({ state: 'detached' });
  const kept = await page.locator('.saved').count();
  await page.getByRole('button', { name: /^Delete / }).first().click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.locator('dialog').waitFor({ state: 'detached' });
  check('delete asks for confirmation', kept === 2 && (await page.locator('.saved').count()) === 1);
  check('planning, comparison and sensitivity sent no routing requests', osrmRequests === osrmAtStart);

  // v0.1 browser data and files
  const v1 = join(process.cwd(), 'tests', 'fixtures', 'synthetic-southeast-v1.json');
  await view('Planning');
  await page.getByRole('tab', { name: 'Scenario' }).click();
  await page.setInputFiles('#editor input[type=file]', v1);
  await page.getByRole('tab', { name: 'Sites' }).click();
  await page.click('#plan-btn');
  await page.waitForSelector('#results .kpis');
  check('larger v1 network imports and plans', (await page.locator('#editor .list-item').count()) === 12 && osrmRequests === osrmAtStart);
  await page.waitForTimeout(600); // map fit animation
  const inView = await page.locator('.pin-site').evaluateAll((els) => els.filter((el) => { const r = el.getBoundingClientRect(); return r.right > 0 && r.left < window.innerWidth && r.bottom > 0 && r.top < window.innerHeight; }).length);
  check('map re-centres on an imported network', inView === 12, `${inView}/12 sites in view`);
  await view('Analysis');
  await shot('analysis-large');
  await view('Playback');
  await page.locator('#service').getByLabel('Overlay').selectOption('complete');
  await sl.fill(String(Number(await sl.getAttribute('max')) / 2 | 0));
  await shot('playback-large');
  const old = await context.newPage();
  await old.addInitScript((raw) => { localStorage.clear(); localStorage.setItem('reliefflow.scenario.v1', raw); }, await readFile(v1, 'utf8'));
  await old.goto(url);
  await old.waitForSelector('#plan-btn');
  check('v0.1 saved browser scenario is loaded', (await old.locator('.scenario-name').textContent()) === 'Synthetic southeast test network');
  await old.close();

  // themes and viewports: no horizontal overflow, view switcher reachable
  for (const theme of ['Light', 'Dark', 'Follow system']) {
    await page.getByRole('button', { name: theme }).click();
    for (const [w, hgt] of [[1440, 860], [1024, 768], [820, 1180]]) {
      await page.setViewportSize({ width: w, height: hgt });
      for (const v of ['Planning', 'Playback', 'Analysis', 'Comparison']) {
        await view(v);
        await page.waitForTimeout(350);
        if (theme === 'Dark' || (theme === 'Light' && w < 1440)) await shot(`${theme.toLowerCase()}-${w}-${v.toLowerCase()}`);
        const over = await page.evaluate(() => {
          const bad = [...document.querySelectorAll('.toolbar, .views, .sheet:not([hidden])')].filter((el) => { const r = el.getBoundingClientRect(); return r.left < -1 || r.right > window.innerWidth + 1; });
          return bad.map((el) => el.className).join(',');
        });
        if (v === 'Planning' || v === 'Playback') {
          const hidden = await page.evaluate(() => {
            const r = document.querySelector('.leaflet-control-attribution').getBoundingClientRect();
            const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return !top?.closest('.leaflet-control-attribution');
          });
          if (hidden) check(`${theme} ${w} ${v} keeps map attribution visible`, false);
        }
        if (over) check(`${theme} ${w} ${v} fits the viewport`, false, over);
      }
    }
  }
  check('themes and viewports visited', true);

  // review corrections, in the real UI
  await page.setViewportSize({ width: 1440, height: 860 });
  await view('Planning');
  await page.click('#plan-btn');
  await page.waitForSelector('#results .kpis');
  await view('Playback');
  await page.locator('#service').getByLabel('Overlay').selectOption('item');
  await page.locator('#service').getByLabel('Cargo item').selectOption('medical');
  await view('Planning');
  await page.getByRole('tab', { name: 'Cargo' }).click();
  await page.getByRole('tab', { name: 'Scenario' }).click();
  await page.setInputFiles('#editor input[type=file]', { name: 'other.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
    schemaVersion: 1, id: 'other', name: 'Other cargo', depot: { id: 'd', name: 'D', location: { lat: 60, lon: 25 } },
    catalogue: [{ id: 'blankets', name: 'Blankets', unit: 'bale', massKg: 20, volumeM3: 0.2, palletSlots: 0 }],
    sites: [{ id: 's', name: 'S', location: { lat: 60.1, lon: 25.1 }, demand: [{ itemId: 'blankets', quantity: 5 }] }],
    fleet: [{ id: 'v', name: 'V', count: 1, payloadKg: 1000, cargoVolumeM3: null, palletSlots: null, averageSpeedKmh: 50 }],
    settings: { routingMode: 'estimate' } })) });
  await page.click('#plan-btn');
  await page.waitForSelector('#results .kpis');
  await view('Playback');
  check('overlay drops an item filter from a previous scenario', /\/5/.test((await page.locator('.ov span').allTextContents()).join('|')), (await page.locator('.ov span').allTextContents()).join('|'));

  await view('Analysis');
  const summary = page.locator('#analysis summary').first();
  await summary.focus();
  const clockBefore = await clock.textContent();
  await page.keyboard.press('Space');
  await page.waitForTimeout(300);
  check('space opens a focused disclosure without starting playback', (await page.locator('#analysis details').first().getAttribute('open')) !== null && (await clock.textContent()) === clockBefore);

  await view('Planning');
  await page.getByRole('tab', { name: 'Fleet' }).click();
  const c3 = page.getByLabel('Count', { exact: true }).first();
  await c3.fill('2'); await c3.press('Tab');
  await view('Analysis');
  check('stale analysis shows only the notice', (await page.locator('#analysis .notice', { hasText: 'Out of date' }).count()) === 1 && (await page.locator('#analysis table, #analysis .gantt').count()) === 0);

  await view('Comparison');
  const nameBox = page.getByLabel('Name for saved scenario');
  await nameBox.fill('My typed name');
  const cmpCard = page.locator('.card', { hasText: 'Compare two scenarios' });
  await cmpCard.getByLabel('Baseline').selectOption({ index: 0 });
  check('typed save name survives a re-render', (await nameBox.inputValue()) === 'My typed name');
  const sensCard = page.locator('.card', { hasText: 'Fleet sensitivity' });
  await page.getByRole('button', { name: 'Run sensitivity' }).click();
  await sensCard.getByLabel('To count').fill('3'); await sensCard.getByLabel('To count').press('Tab');
  check('changing the range removes the old sensitivity table', (await sensCard.locator('table').count()) === 0);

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

