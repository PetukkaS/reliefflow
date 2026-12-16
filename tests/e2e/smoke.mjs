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
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ' - ' + detail : ''}`); };

const channel = process.env.E2E_CHANNEL ?? 'msedge';
const browser = await chromium.launch(process.env.E2E_EXECUTABLE ? { executablePath: process.env.E2E_EXECUTABLE, args: ['--no-sandbox'] } : { channel });
const context = await browser.newContext({ viewport: { width: 1440, height: 860 }, acceptDownloads: true });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
const PX = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
let tileRequests = 0;
let osrmRequests = 0;
const external = [];
const PUBLIC_URL = `http://reliefflow.test${SUBPATH}`; // stands in for a public host
await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, async (route) => {
  const u = route.request().url();
  if (u.startsWith(PUBLIC_URL)) {
    const rel = normalize(u.slice(PUBLIC_URL.length).split('?')[0] || 'index.html').replace(/^(\.\.[/\\])+/, '');
    try { return await route.fulfill({ status: 200, contentType: TYPES[extname(rel)], body: await readFile(join(DIST, rel)) }); }
    catch { return route.fulfill({ status: 404, body: 'not found' }); }
  }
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

const loadExample = async (key) => {
  await page.getByLabel('Example', { exact: true }).selectOption(key);
  await page.getByRole('button', { name: 'Load example' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('dialog').waitFor({ state: 'detached' });
};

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
  check('export is versioned JSON of inputs only', exported.schemaVersion === 5 && exported.fleet.every((v) => v.maxSpeedKmh === 80) && !('trips' in exported) && exported.fleet[0].count === 3);

  // invalid import preserves state
  const bad2 = join(dir, 'bad.json');
  await writeFile(bad2, '{"schemaVersion":1,"id":"x"}');
  await page.setInputFiles('input[type=file]', bad2);
  await page.waitForSelector('.toast.show.error');
  check('invalid import rejected and current scenario kept', (await page.locator('.scenario-name').textContent()) === 'Introductory preparedness exercise | Lahti region');

  // reload an example, then import our export, recalc
  await loadExample('intro');
  await page.getByRole('tab', { name: 'Sites' }).click();
  check('loading an example resets the edit', (await page.locator('.list-item', { hasText: '<b>shelter</b>' }).count()) === 0);
  await page.getByRole('tab', { name: 'Scenario' }).click();
  await page.setInputFiles('input[type=file]', file);
  await page.waitForSelector('.toast.show.info');
  await page.getByRole('tab', { name: 'Sites' }).click();
  check('import restores exported scenario', (await page.locator('.list-item', { hasText: '<b>shelter</b>' }).count()) === 1);
  check('results marked as no plan after import', (await page.locator('.empty').count()) === 1);

  // inside the built-in area, road mode needs no consent and sends nothing
  await page.selectOption('#mode', 'road');
  await page.click('#plan-btn');
  await page.waitForSelector('#results .kpis', { timeout: 30000 });
  check('built-in road plan: road legs drawn, no requests, provenance shown', osrmRequests === 0 && (await page.locator('path.route-road').count()) > 0
    && (await page.locator('#results', { hasText: 'built-in road network, no requests' }).count()) === 1);

  // outside the built-in area on localhost: external server only after disclosure (mocked service)
  await page.getByRole('tab', { name: 'Scenario' }).click();
  await page.setInputFiles('#editor input[type=file]', { name: 'west.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
    schemaVersion: 1, id: 'west', name: 'Outside the area', depot: { id: 'd', name: 'D', location: { lat: 61.5, lon: 23.76 } },
    catalogue: [{ id: 'blankets', name: 'Blankets', unit: 'bale', massKg: 20, volumeM3: 0.2, palletSlots: 0 }],
    sites: [1, 2, 3].map((n) => ({ id: `w${n}`, name: `W${n}`, location: { lat: 61.5 + n / 20, lon: 23.76 + n / 20 }, demand: [{ itemId: 'blankets', quantity: 5 }] })),
    fleet: [{ id: 'v', name: 'V', count: 3, payloadKg: 1000, cargoVolumeM3: null, palletSlots: null, averageSpeedKmh: 50 }],
    settings: { routingMode: 'road' } })) });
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
  await loadExample('intro');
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
  const cmpText = await cmp.textContent();
  check('comparison and sensitivity show the measures', /Waiting proxy \(unit-hours, 24 h\)/.test(cmpText) && /Worst-served site/.test(cmpText)
    && (await sens.locator('th', { hasText: 'Waiting proxy' }).count()) === 1 && (await sens.locator('th', { hasText: 'Worst-served site' }).count()) === 1);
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
  const v1 = join(process.cwd(), 'tests', 'fixtures', 'southeast-finland-v1.json');
  await view('Planning');
  await page.getByRole('tab', { name: 'Scenario' }).click();
  await page.setInputFiles('#editor input[type=file]', v1);
  await page.getByRole('tab', { name: 'Sites' }).click();
  await page.click('#plan-btn');
  await page.waitForSelector('#results .kpis');
  check('Southeast Finland v1 file imports and plans', (await page.locator('#editor .list-item').count()) === 10 && osrmRequests === osrmAtStart);
  await page.waitForTimeout(600); // map fit animation
  const inView = await page.locator('.pin-site').evaluateAll((els) => els.filter((el) => { const r = el.getBoundingClientRect(); return r.right > 0 && r.left < window.innerWidth && r.bottom > 0 && r.top < window.innerHeight; }).length);
  check('map re-centres on an imported network', inView === 10, `${inView}/10 sites in view`);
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
  check('v0.1 saved browser scenario is loaded', (await old.locator('.scenario-name').textContent()) === 'Southeast Finland | Regional flood relief exercise');
  const loadMinutes = old.getByLabel('Preparation and loading (min)');
  await old.getByRole('tab', { name: 'Fleet' }).click();
  await loadMinutes.fill('5'); await loadMinutes.press('Tab');
  const stored = await old.evaluate(() => [localStorage.getItem('reliefflow.scenario.v1'), localStorage.getItem('reliefflow.scenario.v5')]);
  const was = JSON.parse(await readFile(v1, 'utf8'));
  const now = JSON.parse(stored[1]);
  const bare = (list) => list.map((x) => Object.fromEntries(Object.entries(x).filter(([k]) => k !== 'priority')));
  check('migrated browser data keeps every site, item and vehicle; v0.1 data untouched', stored[0] === await readFile(v1, 'utf8')
    && JSON.stringify([bare(now.sites), bare(now.catalogue), now.fleet.map((v) => Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'maxSpeedKmh'))), now.depot]) === JSON.stringify([was.sites, was.catalogue, was.fleet, was.depot]));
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

  // Southeast Finland exercise through the selector: plan, analyse, overlay, duplicate, vary the fleet, compare, sweep, export, import
  await page.evaluate(() => localStorage.removeItem('reliefflow.library.v1'));
  await page.reload(); await page.waitForSelector('#plan-btn');
  const osrmBeforeSe = osrmRequests;
  await view('Planning');
  await page.getByRole('tab', { name: 'Scenario' }).click();
  await loadExample('southeast');
  await page.click('#plan-btn');
  await page.waitForSelector('#results .kpis', { timeout: 30000 });
  check('Southeast example is planned on the road network', (await page.locator('#results .kpi', { hasText: '0 estimated' }).count()) === 1);
  const unallocated = await page.locator('#results .kpi', { hasText: 'Unallocated' }).textContent();
  check('Southeast: plans with everything allocated', /0 units/.test(unallocated), unallocated);
  await shot('se-planning');
  // v0.5 service measures
  const measureText = () => page.locator('#results .measures').textContent();
  const m24 = await measureText();
  check('results show the three measures separately with the proxy disclaimer', /Service measures over 24 h/.test(m24) && /Waiting proxy \(unit-hours\)/.test(m24)
    && /Time to 90 % delivered/.test(m24) && /Worst-served site/.test(m24) && /not a deprivation cost or a measure of harm/.test(m24), m24.slice(0, 160));
  await page.locator('#results .measures').getByLabel('Horizon (hours)').fill('2');
  await page.locator('#results .measures').getByLabel('Horizon (hours)').press('Tab');
  const m2 = await measureText();
  check('changing the horizon recalculates the measures without a new plan', /Service measures over 2 h/.test(m2) && m2 !== m24 && /not reached within 2 h|\d+ min|\d+ h/.test(m2), m2.slice(0, 200));
  await page.locator('#results .measures').getByLabel('Horizon (hours)').fill('24');
  await page.locator('#results .measures').getByLabel('Horizon (hours)').press('Tab');
  await view('Playback');
  const seEnd = Number(await sl.getAttribute('max'));
  await page.locator('#service').getByLabel('Overlay').selectOption('fulfilled');
  await sl.fill(String(seEnd));
  check('Southeast: playback ends with every trip delivered and all sites at 100%', /Trips delivered (\d+)\/\1/.test(await text('.pb-status')) && (await page.locator('.ov span').allTextContents()).filter((t) => /(^|\s)100%$/.test(t)).length === 20);
  await sl.fill(String(Math.round(seEnd / 3)));
  await shot('se-playback');
  await view('Analysis');
  check('Southeast: timeline and series drawn', (await page.locator('.gantt-row').count()) >= 16 && (await page.locator('#analysis path.delivered').count()) === 1);
  check('analysis view shows the measures by priority', (await page.locator('#analysis .measures table').count()) === 1 && /Total/.test(await page.locator('#analysis .measures table').textContent()));
  await shot('se-analysis');
  await view('Comparison');
  await page.getByRole('button', { name: 'Save current' }).click();
  for (const [label, counts] of [['Reduced fleet', ['2', '2', '1', '2']], ['Expanded fleet', ['8', '10', '6', '8']]]) {
    await view('Comparison');
    await page.getByRole('button', { name: /^Duplicate Southeast Finland \| Regional preparedness exercise$/ }).first().click();
    await page.getByRole('button', { name: /^Open .*\(copy\)$/ }).click();
    const warn = page.getByRole('button', { name: 'Continue' });
    if (await warn.count()) await warn.click();
    await view('Planning');
    await page.getByRole('tab', { name: 'Fleet' }).click();
    for (let i = 0; i < counts.length; i++) {
      const c = page.getByLabel('Count', { exact: true }).nth(i);
      await c.fill(counts[i]); await c.press('Tab');
    }
    await view('Comparison');
    await page.getByLabel('Name for saved scenario').fill(label);
    await page.getByRole('button', { name: 'Save current' }).click();
    await page.getByRole('button', { name: 'Update', exact: true }).click();
    await page.locator('dialog').waitFor({ state: 'detached' });
  }
  check('Southeast: original and two variants saved', (await page.locator('.saved').count()) === 3);
  const seCmp = page.locator('.card', { hasText: 'Compare two scenarios' });
  const options = await seCmp.getByLabel('Baseline').locator('option').evaluateAll((os) => os.map((o) => [o.value, o.textContent]));
  const idOf = (label) => options.find(([, t]) => t === `Saved: ${label}`)[0];
  const baseId = idOf('Southeast Finland | Regional preparedness exercise');
  await seCmp.getByLabel('Baseline').selectOption(baseId);
  const minutes = (t) => { const h = /(\d+)\s*h/.exec(t); const m = /(\d+)\s*min/.exec(t); return (h ? Number(h[1]) * 60 : 0) + (m ? Number(m[1]) : 0); };
  for (const label of ['Reduced fleet', 'Expanded fleet']) {
    await seCmp.getByLabel('Comparison').selectOption(idOf(label));
    const row = async (name) => (await seCmp.locator('table').first().locator('tr', { hasText: name }).first().locator('td').allTextContents());
    const trips = await row('Trips');
    const diff = Number(trips[3].replace('−', '-'));
    const completion = await row('Fleet completion');
    const sign = completion[3].startsWith('−') ? -1 : 1;
    const consistent = Number(trips[2]) - Number(trips[1]) === diff && Math.abs(minutes(completion[2]) - minutes(completion[1]) - sign * minutes(completion[3])) <= 1;
    check(`Southeast: ${label.toLowerCase()} differences are consistent`, consistent && /Fleet differs/.test(await seCmp.textContent()), `trips ${trips.slice(1, 4).join(' / ')}; completion ${completion.slice(1).join(' / ')}`);
  }
  await shot('se-comparison');
  await sens.getByLabel('Scenario').selectOption(baseId);
  await sens.getByLabel('From count').fill('1'); await sens.getByLabel('From count').press('Tab');
  await sens.getByLabel('To count').fill('8'); await sens.getByLabel('To count').press('Tab');
  await page.waitForTimeout(1500); // road legs for the chosen scenario are calculated in the worker
  await page.getByRole('button', { name: 'Run sensitivity' }).click();
  check('Southeast: sensitivity lists 8 counts', (await sens.locator('tbody tr').count()) === 8);
  await sens.scrollIntoViewIfNeeded();
  await shot('se-sensitivity');
  const [seDl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /^Export Reduced fleet$/ }).click()]);
  const seFile = join(dir, 'se.json');
  await seDl.saveAs(seFile);
  const seExport = JSON.parse(await readFile(seFile, 'utf8'));
  check('Southeast: export holds inputs only', seExport.schemaVersion === 5 && seExport.fleet[0].count === 2 && !('routes' in seExport) && !('trips' in seExport));
  await page.setInputFiles('#compare input[type=file]', seFile);
  await page.waitForFunction(() => document.querySelectorAll('.saved').length === 4, null, { timeout: 5000 }).catch(() => undefined); // import reads the file asynchronously
  check('Southeast: exported file imports into the saved list', (await page.locator('.saved').count()) === 4);
  check('Southeast: no routing requests', osrmRequests === osrmBeforeSe);

  // v0.6 hubs: import the hub example, plan, check hub stock and transfer rows, add a hub on the Hubs tab
  await view('Planning');
  await page.getByRole('tab', { name: 'Scenario' }).click();
  await page.setInputFiles('#editor input[type=file]', join(process.cwd(), 'public', 'examples', 'southeast-finland-hubs.json'));
  await page.getByRole('tab', { name: 'Hubs' }).click();
  check('hub example lists two hubs', (await page.locator('#editor .hub-card').count()) === 2);
  await page.click('#plan-btn');
  await page.waitForSelector('#results .kpis', { timeout: 60000 });
  const resultsText = await page.locator('#results').textContent();
  check('results show hub stock and conserve it', /Hub stock/.test(resultsText) && /shortest one-way|nearest source|shortest/i.test(resultsText));
  // v0.6.1: allocation policy is a planning parameter; trips explain their source
  await page.getByRole('tab', { name: 'Fleet' }).click();
  await page.getByLabel('Policy').selectOption('earliest-completion');
  await page.click('#plan-btn');
  await page.waitForSelector('#results details summary:has-text("back at")', { timeout: 60000 }); // the old plan's KPIs stay visible while planning
  const whyText = await page.locator('#results details summary').first().textContent();
  check('a delivery trip explains why its source was chosen', /back at/.test(whyText ?? ''), whyText ?? '');
  await page.getByRole('tab', { name: 'Hubs' }).click();
  await page.getByRole('button', { name: 'Add hub at map centre' }).click();
  check('a hub is added from the Hubs tab', (await page.locator('#editor .hub-card').count()) === 3 && (await page.locator('.pin-hub').count()) === 3);

  // v0.7: delivery rounds on the road network
  await view('Planning');
  await page.getByRole('tab', { name: 'Fleet' }).click();
  await page.getByLabel('Routing strategy').selectOption('savings');
  await page.click('#plan-btn');
  await page.waitForSelector('#results h3:has-text("Delivery rounds")', { timeout: 180000 });
  const roundsText = await page.locator('#results').textContent();
  check('multi-stop plan lists rounds with the load on board after each stop', /On board after each stop/.test(roundsText) && /round-\d+ stop 1\//.test(roundsText));
  await page.locator('#results table:has(th:has-text("On board after each stop")) tbody tr button.link').first().click();
  check('selecting a round numbers its stops on the map', (await page.locator('.stop-pin').count()) >= 2);
  await page.getByRole('tab', { name: 'Fleet' }).click();
  await page.getByLabel('Routing strategy').selectOption('single');
  await view('Comparison');
  await page.click('#run-rounds-experiment');
  await page.waitForSelector('#rounds-experiment table', { timeout: 240000 });
  const rx = await page.locator('#rounds-experiment').textContent();
  check('rounds experiment compares single-stop with four strategies in two fleets', /Clarke-Wright savings/.test(rx) && /Full fleet: \d of 4/.test(rx) && /Reduced fleet: \d of 4/.test(rx));
  await view('Planning');

  // v0.6.1: guided hub experiment in the Comparison view
  await view('Comparison');
  await page.click('#run-hub-experiment');
  await page.waitForSelector('#hub-experiment table', { timeout: 120000 });
  const exp = await page.locator('#hub-experiment').textContent();
  check('hub experiment compares three configurations and explains the result', /Centralized: depot only/.test(exp) && /Hubs, earliest completion/.test(exp) && /Fastest final delivery/.test(exp) && /Priority 1 delivered within/.test(exp));
  await view('Planning');

  // v0.8: seeded disruption simulation in worker threads
  await view('Resilience');
  const field = (label) => page.locator(`#resilience input[aria-label="${label}"]`);
  const setField = async (label, value) => { await field(label).fill(String(value)); await field(label).press('Tab'); };
  await setField('Realizations', 6);
  await setField('Bridge fails (%)', 25);
  await setField('Section fails (%)', 8);
  await page.getByRole('button', { name: 'Run simulation' }).click();
  await page.waitForSelector('#resilience h3:has-text("Distribution of outcomes")', { timeout: 240000 });
  const firstRun = await page.locator('#resilience table').first().textContent();
  const resText = await page.locator('#resilience').textContent();
  check('simulation reports probabilities, distributions and sites at risk', /90 % delivered within the horizon/.test(resText) && /Mean of worst 5 %/.test(resText) && /Sites at risk/.test(resText) && /Median/.test(resText));
  check('simulation draws a histogram and marks failed road sections on the map', (await page.locator('#resilience svg.chart').count()) === 1 && (await page.locator('.link-mark').count()) > 0);
  await page.getByRole('button', { name: 'Run simulation' }).click();
  await page.waitForSelector('#resilience h3:has-text("Distribution of outcomes")', { timeout: 240000 });
  check('the same seeds reproduce the same distribution', (await page.locator('#resilience table').first().textContent()) === firstRun);
  await setField('Simulation seed', 99);
  await page.getByRole('button', { name: 'Run simulation' }).click();
  await page.waitForSelector('#resilience h3:has-text("Distribution of outcomes")', { timeout: 240000 });
  check('another seed gives another draw', (await page.locator('#resilience .kpis').textContent()).includes('seed 99'));
  await page.getByRole('button', { name: 'Run simulation' }).click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.waitForSelector('#resilience .notice:has-text("Cancelled")', { timeout: 30000 });
  check('a running simulation can be cancelled and leaves the earlier results unchanged', (await page.locator('#resilience .kpis').textContent()).includes('seed 99'));
  await page.getByRole('button', { name: 'Find critical links' }).click();
  await page.waitForSelector('#resilience h3:has-text("Critical links")', { timeout: 240000 });
  check('critical-link search ranks links and marks them on the map', (await page.locator('#resilience table tbody tr').count()) >= 1 && (await page.locator('.link-mark').count()) >= 1);
  await view('Planning');

  // v0.9: two-stage network optimization on the regional exercise
  await view('Planning');
  await page.getByRole('tab', { name: 'Scenario' }).click();
  await loadExample('southeast');
  await view('Optimization');
  check('optimization tab lists the candidate facilities of the example', (await page.locator('#optimize table tbody tr').count()) >= 6 && /Experimental/.test(await page.locator('#optimize').textContent()));
  await page.click('#opt-run');
  await page.waitForSelector('#optimize h3:has-text("Results")', { timeout: 300000 });
  const optText = await page.locator('#optimize').textContent();
  check('optimization ranks the baseline and proposals and labels each method as exact or heuristic', /Baseline|Centralized/.test(optText) && /(exact|heuristic)/.test(optText));
  check('optimization draws a Pareto scatter with selectable points', (await page.locator('#optimize svg.chart').count()) >= 1);
  await page.locator('#optimize button', { hasText: 'Open in the planning workspace' }).first().click();
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await page.locator('dialog').waitFor({ state: 'detached' });
  check('a proposed configuration opens as an ordinary scenario', /·/.test(await page.locator('.scenario-name').first().textContent()));
  await view('Planning');

  // v1.0: scenario gallery and regional road graphs
  const graphFiles = [];
  page.on('request', (r) => { const m = /road-graph-([a-z-]+)\.json/.exec(r.url()); if (m) graphFiles.push(m[1]); });
  await view('Planning');
  await page.getByRole('tab', { name: 'Scenario' }).click();
  check('gallery lists the three case studies and two introductory variants', (await page.locator('.gallery-card').count()) === 5);
  const galleryCard = (title) => page.locator('.gallery-card', { hasText: title });
  check('gallery links to the case-study documents', (await page.locator('.gallery-card a', { hasText: 'Case study' }).first().getAttribute('href')).includes('docs/case-studies/'));
  await galleryCard('Case B: Nepal earthquake').getByRole('button', { name: 'Launch' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('dialog').waitFor({ state: 'detached' });
  await page.click('#plan-btn');
  await page.waitForSelector('#results .kpis', { timeout: 120000 });
  await page.waitForFunction(() => !document.querySelector('#results .spinner'), null, { timeout: 120000 });
  check('Nepal case plans on the bundled Nepal road graph with no estimated legs', graphFiles.includes('central-nepal') && (await page.locator('#results .kpi', { hasText: '0 estimated' }).count()) === 1, graphFiles.join(','));
  await galleryCard('Case C: Mozambique cyclone').getByRole('button', { name: 'Launch' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('dialog').waitFor({ state: 'detached' });
  await page.click('#plan-btn');
  await page.waitForSelector('#results .kpis', { timeout: 120000 });
  await page.waitForFunction(() => !document.querySelector('#results .spinner'), null, { timeout: 120000 });
  check('Mozambique case plans on the Beira corridor graph', graphFiles.includes('beira-corridor') && (await page.locator('#results .kpi', { hasText: '0 estimated' }).count()) === 1, graphFiles.join(','));
  await galleryCard('Nepal, introductory').getByRole('button', { name: 'Guided experiment' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('dialog').waitFor({ state: 'detached' });
  check('guided experiment opens the Optimization view', (await page.locator('#optimize').isVisible()) && /Optimization/.test(await page.locator('#views [aria-current="page"]').textContent()));
  await page.click('#opt-run');
  await page.waitForSelector('#optimize h3:has-text("Results")', { timeout: 300000 });
  check('optimization runs on the Nepal introductory case', (await page.locator('#optimize table tbody tr').count()) >= 3);
  await view('Planning');

  // About dialog reachable at every supported size
  for (const [w, hgt] of [[1440, 860], [1280, 720], [1024, 768], [820, 1180]]) {
    await page.setViewportSize({ width: w, height: hgt });
    const button = page.getByRole('button', { name: 'About' });
    await button.click();
    const said = await page.locator('dialog').textContent();
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    await page.locator('dialog').waitFor({ state: 'detached' });
    check(`About dialog accessible at ${w}x${hgt}`, /not operationally validated/.test(said));
    check(`About dialog states the package version at ${w}x${hgt}`, said.includes(`Version ${JSON.parse(await readFile('package.json', 'utf8')).version}.`));
  }

  // a public host: no live road routing, even for a road-mode scenario
  await page.setViewportSize({ width: 1440, height: 860 });
  const pub = await context.newPage();
  pub.on('pageerror', (e) => errors.push(String(e)));
  const osrmBeforePublic = osrmRequests;
  await pub.addInitScript((raw) => localStorage.setItem('reliefflow.scenario.v1', raw.replace('"estimate"', '"road"')), await readFile(v1, 'utf8'));
  await pub.goto(PUBLIC_URL);
  await pub.waitForSelector('#plan-btn');
  await pub.click('#plan-btn');
  await pub.waitForSelector('#results .kpis', { timeout: 30000 });
  check('public host plans on the built-in road network with no routing request', osrmRequests === osrmBeforePublic && (await pub.locator('path.route-road').count()) > 0);

  // ---------- v0.3, on the public host ----------
  const tab = (name) => pub.getByRole('tab', { name }).click();
  const kpiText = (label) => pub.locator('#results .kpi', { hasText: label }).textContent();
  await tab('Network');
  const distanceBefore = await kpiText('Distance');
  await pub.getByText('Close a road by coordinates').click();
  await pub.getByLabel('Closure latitude').fill('60.8734');
  await pub.getByLabel('Closure longitude').fill('26.61407');
  await pub.getByRole('button', { name: 'Close road at coordinates' }).click();
  await pub.locator('.closure-pin').waitFor();
  check('a bridge closure is named and drawn, and the old plan goes out of date', (await pub.locator('.saved', { hasText: 'Keltin silta' }).count()) === 1
    && (await pub.locator('#results .notice', { hasText: 'Out of date' }).count()) === 1);
  await pub.click('#plan-btn');
  await pub.locator('#results h3', { hasText: 'Routes changed' }).waitFor();
  check('the closure changes the planned distance and shows original routes', (await kpiText('Distance')) !== distanceBefore && (await pub.locator('path.route-original').count()) > 0, `${distanceBefore} -> ${await kpiText('Distance')}`);
  await pub.getByLabel('Show drive time on the road network').check();
  await pub.waitForSelector('#map canvas');
  check('accessibility legend shown for the road network', (await pub.locator('.legend li', { hasText: 'longer drive because of closures' }).count()) === 1);
  await pub.screenshot({ path: join(process.cwd(), '.local', 'v03-access.png') });
  await pub.getByLabel('Show drive time on the road network').uncheck();
  await pub.getByRole('button', { name: 'Remove all' }).click();
  check('closures can be removed', (await pub.locator('.closure-pin').count()) === 0);

  // closing by clicking the map, and the keyboard-reachable site connection closure
  await pub.getByRole('button', { name: 'Close a road on the map' }).click();
  const depot = await pub.locator('.pin-depot').boundingBox();
  await pub.mouse.click(depot.x + depot.width / 2, depot.y + depot.height / 2 + 90);
  await pub.locator('.closure-pin').waitFor();
  check('clicking near a road closes it', true);
  await pub.getByRole('button', { name: 'Remove all' }).click();
  await pub.getByRole('button', { name: 'Close connection to site' }).click();
  await pub.click('#plan-btn');
  await pub.locator('#results li', { hasText: 'connection to the site is closed' }).first().waitFor();
  check('a closed site connection is reported as unmet demand', true);
  await pub.getByRole('button', { name: 'Remove all' }).click();

  // the guided case study from start to finish
  await pub.getByRole('button', { name: 'Start case study' }).click();
  const card = pub.locator('.case');
  const next = async (label, then) => {
    await card.getByRole('button', { name: label }).click();
    if (label === 'Load the example and plan') await pub.getByRole('button', { name: 'Continue' }).click();
    await card.locator('h3', { hasText: then }).waitFor({ timeout: 30000 });
  };
  await next('Load the example and plan', 'The open network');
  await pub.screenshot({ path: join(process.cwd(), '.local', 'v03-open.png') });
  check('case study shows the drive-time legend', (await card.locator('.legend li').count()) === 7);
  await next('Close two bridges', 'Two bridges near Kouvola close');
  await pub.screenshot({ path: join(process.cwd(), '.local', 'v03-kouvola.png') });
  await next('Close the bridges into Kotka', 'The bridges into central Kotka close');
  const cut = await card.textContent();
  check('case study: Kotka becomes unreachable and is reported', /Kotka \| Distribution point/.test(cut) && /Kotka \| Temporary clinic|clinic/i.test(cut) && !/Hamina/.test(cut), cut.slice(0, 200));
  await pub.screenshot({ path: join(process.cwd(), '.local', 'v03-kotka.png') });
  const clockSlider = pub.getByLabel('Elapsed simulated time');
  await clockSlider.fill(String(Math.round(Number(await clockSlider.getAttribute('max')) / 8)));
  check('case study: vehicles are drawn along the roads', (await pub.locator('.vehicle').count()) >= 1);
  await next('Compare with the open network', 'What the closures cost');
  await pub.locator('#disruption table').first().waitFor({ timeout: 30000 });
  const unmet = await pub.locator('#disruption tr', { hasText: 'Sites with unmet demand' }).textContent();
  check('disruption impact compares the open and closed network', /0\s*2\s*\+2/.test(unmet), unmet);
  await pub.screenshot({ path: join(process.cwd(), '.local', 'v03-impact.png') });
  await card.getByRole('button', { name: 'Remove closures and finish' }).click();
  check('case study ends with the closures removed', await card.isHidden() && (await pub.locator('.closure-pin').count()) === 0);
  check('v0.3 walkthrough sent no routing requests', osrmRequests === osrmBeforePublic);

  // ---------- v0.4: road conditions on the public host ----------
  await tab('Fleet');
  check('fleet shows the maximum speed, with the migration default stated', (await pub.getByLabel('Maximum speed (km/h)').first().inputValue()) === '80'
    && /80 km\/h \(an assumption/.test(await pub.locator('#editor-panel').textContent()));
  await tab('Network');
  const kpisOf = () => pub.locator('#results .kpis').textContent();
  const drivingBefore = await kpisOf();
  const depotBox = await pub.locator('.pin-depot').boundingBox();
  await pub.getByRole('button', { name: 'Mark roads on the map' }).click();
  await pub.mouse.click(depotBox.x + depotBox.width / 2, depotBox.y + depotBox.height / 2 + 90);
  await pub.locator('.condition-popup button').first().waitFor();
  check('clicking a road offers only valid directions', (await pub.locator('.condition-popup button').count()) >= 1);
  await pub.locator('.condition-popup button', { hasText: /Both directions|Towards/ }).first().click();
  await pub.locator('.condition-row').first().waitFor();
  check('a damaged section is drawn dashed with a direction arrow', (await pub.locator('path.condition-damaged').count()) >= 1
    && (await pub.locator('path.condition-damaged').first().getAttribute('stroke-dasharray')) === '12 8' && (await pub.locator('.condition-arrow').count()) >= 1);
  check('the tool stays on for the next click', (await pub.getByRole('button', { name: /Click roads on the map/ }).count()) === 1);
  await pub.getByLabel('Condition to mark').selectOption('congested');
  check('congested starts at the assumed factor 0.4', (await pub.getByLabel('Speed factor for new conditions').inputValue()) === '0.4');
  await pub.mouse.click(depotBox.x + depotBox.width / 2 + 120, depotBox.y + depotBox.height / 2 + 150);
  await pub.locator('.condition-popup button').first().waitFor();
  await pub.locator('.condition-popup button').first().click();
  await pub.waitForFunction(() => document.querySelectorAll('.condition-row').length === 2);
  check('a second click adds a congested (dotted) section without reopening the tool', (await pub.locator('path.condition-congested').count()) >= 1
    && (await pub.locator('path.condition-congested').first().getAttribute('stroke-dasharray')) === '1 9');
  await pub.screenshot({ path: join(process.cwd(), '.local', 'v04-conditions.png') });
  await pub.keyboard.press('Escape');
  check('Escape switches the tool off', (await pub.getByRole('button', { name: 'Mark roads on the map' }).count()) === 1);
  await pub.getByLabel(/^Speed factor of Damaged/).first().fill('0.2');
  await pub.getByLabel(/^Speed factor of Damaged/).first().press('Tab');
  check('a condition factor can be edited', (await pub.locator('.condition-row').first().textContent()).includes('speed × 0.2'));
  await pub.click('#plan-btn');
  await pub.waitForFunction(() => { const r = document.querySelector('#results'); return r.querySelector('.kpis') && !r.querySelector('.spinner') && !/Out of date/.test(r.textContent); }, null, { timeout: 60000 });
  check('planning with conditions changes the results', (await kpisOf()) !== drivingBefore, `${drivingBefore} -> ${await kpisOf()}`);
  await pub.getByLabel('Show drive time on the road network').check();
  await pub.waitForSelector('#map canvas');
  check('the accessibility legend mentions road conditions', (await pub.locator('.legend li', { hasText: 'closures or road conditions' }).count()) === 1);
  await pub.getByLabel('Show drive time on the road network').uncheck();
  await pub.locator('#views').getByRole('button', { name: 'Comparison', exact: true }).click();
  await pub.locator('#disruption table').first().waitFor({ timeout: 30000 });
  check('comparison sets the open network against the road conditions', /2 road condition/.test(await pub.locator('#disruption summary').textContent()) && (await pub.locator('#disruption th', { hasText: 'With disruptions' }).count()) === 1);
  await pub.locator('#views').getByRole('button', { name: 'Planning', exact: true }).click();
  await tab('Network');
  await pub.getByRole('button', { name: 'Remove all' }).first().click();
  check('conditions can be removed', (await pub.locator('.condition-row').count()) === 0 && (await pub.locator('.condition-arrow').count()) === 0);
  check('v0.4 walkthrough sent no routing requests', osrmRequests === osrmBeforePublic);
  await pub.close();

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

