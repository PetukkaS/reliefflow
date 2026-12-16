# Audit

Record verified commands, results, environment and requirement references for each release checkpoint. Distinguish not run, passed, failed and blocked. Record publication and external provider checks separately.

## Audit scope (before each release)

Architecture drift, dead code, duplicated sources of truth, dependency licences and vulnerabilities, function and module size, skipped or weakened tests, documentation drift (README commands still work), unbounded resource use, privacy (data leaving the browser), and simplification opportunities. Base findings on evidence; label suspicions as such.

## v0.3.0 publication (2026-12-10)

- PR #3 published by fast-forwarding main to 0993e54, with the owner's approval. CI on the PR and the CI and Pages run 48635017854 (check and deploy) succeeded.
- Production check of https://petukkas.github.io/reliefflow/ (Edge, map tiles mocked): road graph and its licence notice served; case study ran from loading the example to the disruption comparison (14 closures, 2 sites with unmet demand, 54,660 kg unallocated).
- Hosts requested: petukkas.github.io and tile.openstreetmap.org only, so no routing service. No page or console errors, no failed responses.
- Tag v0.3.0 on 0993e54 and GitHub pre-release created, at the owner's request.
- Not verified on the deployed site: live map tiles, screen readers, touch devices, non-Chromium browsers.

## v0.3.0 candidate verification (2026-12-10, Windows 11, Node 26.14.0)

- Baseline before changes (main at 2412684): `npm run check` passed; `npm run e2e` 70/70.
- Candidate: `npm run check` passed (131 unit tests); `npm run e2e` 83/83 (Edge, mocked tiles and OSRM); `npm audit --omit=dev` 0 vulnerabilities. No new runtime dependency.
- Road data: Finland extract MD5 matched Geofabrik's; two builds byte-identical. Licence terms rechecked (docs/REFERENCES.md).
- Test changes: the Southeast tests pin estimate mode because the example now defaults to road mode; the public-host test now expects built-in road legs instead of estimates; the browser consent flow uses a scenario outside the road data area.
- Fresh-context review: see REVIEW.md; all seven findings corrected.
- Screenshots of the case study (1440 px) and tablet layout (820 px) inspected; map tiles replaced by a plain colour.
- Not run: live map tiles, live OSRM, axe or other accessibility audit of the new controls, screen reader, touch devices, non-Chromium browsers, performance on mobile hardware, clean-clone install.

## v0.2.0 publication (2026-12-03)

- PR #1 merged as f11f197; CI and Pages run 47090369762: check and deploy succeeded. Licence change head b990bea: `npm run check`, `npm run e2e` 70/70 and CI passed.
- Production smoke test of https://petukkas.github.io/reliefflow/ (Edge, map tiles mocked), 30/30: bundle matches a local build of main; v0.1 browser data migrates, old key untouched; both examples plan (Southeast Finland: 62 trips, 15 h 38 min); loading minutes; road option disabled; playback; overlays; analysis; comparison with a reduced fleet (28 h 38 min); sensitivity; light and dark; JSON export and import; disclaimer; licence and notice files served.
- No request to a routing service; no external host besides map tiles; no page or console errors.
- Tag v0.2.0 on f11f197 and GitHub pre-release created; v0.1.0 unchanged.
- Not verified on the deployed site: live map tiles, live OSRM, screen readers, touch devices, non-Chromium browsers.

## v0.2.0 release acceptance (2026-12-03, same machine and toolchain)

- Southeast Finland file (tests/fixtures/southeast-finland-v1.json): imports as version 1; with zero handling it reproduces the v0.1.0 planner exactly (58 trips, nothing unallocated). The v2 example (30 min loading, 20 min unloading, priorities): 62 trips, 1,947 units and 281,435 kg delivered, nothing unallocated, final delivery 13 h 32 min, fleet completion 15 h 38 min, 9,432 km straight-line.
- Variants: reduced fleet (7 vehicles) 63 trips, completion 28 h 38 min; expanded fleet (32 vehicles) 67 trips, completion 9 h 32 min. Heavy-truck sensitivity 1 to 8: completion 22 h 20 min down to 9 h 48 min. No routing requests.
- `npm run check` passed (105 unit tests); `npm run e2e` 70/70; axe-core (wcag2a/aa, wcag21a/aa, best-practice) 64 passes, 0 violations. axe does not decide contrast over every translucent surface.
- Screenshots of the four views in light and dark at 1440x860, 1280x720, 1024x768 and 820x1180 inspected.
- Clean clone at b7f5f38: `npm ci` 0 vulnerabilities; `npm run check` 105 unit tests; `npm run e2e` 70/70.
- Routing terms rechecked (docs/REFERENCES.md): unresolved. No live routing or tile requests were made.
- Content check of newly published files: fictional scenario data at town-level coordinates; no credentials or personal data.
- Test changes: the 12-site stand-in fixture was replaced by the real file; e2e uses the example selector instead of the removed button; one assertion gained the new provider field.
- Not run: live OSRM, deployed site, screen reader, touch devices, non-Chromium browsers, system theme under both OS settings.

## v0.2.0 release candidate verification (2026-12-02, Windows 11, Node 26.13.1, npm 11.20.0)

- Clean clone of `feature/v0.2-logistics-analysis` at f3a9509: `npm ci` 148 packages, 0 vulnerabilities; `npm run check` passed (typecheck, eslint, 94 unit tests, build); `npm run e2e` passed 53/53 (Edge, mocked tiles and OSRM, `dist` served under `/reliefflow/`).
- v0.1 compatibility: plans recorded from the v0.1.0 planner on the original flood exercise and a synthetic 12-site network are reproduced exactly (`tests/fixtures/baseline-v0.1-plans.json`).
- The larger Southeast Finland exercise file was **not available**; `synthetic-southeast-v1.json` is a stand-in, not that scenario.
- e2e visits light, dark and system themes at 1440, 1024 and 820 px in all four views and checks toolbar, view switcher and sheet stay inside the viewport and map attribution is not covered. A subset of screenshots was inspected by eye. System theme was exercised with the machine's current preference only.
- No new runtime dependencies. No live routing or tile requests were made.
- Not run: live OSRM road mode, deployed Pages site, axe or other accessibility audit of the new views, screen reader, touch devices, non-Chromium browsers.

## v0.1.0 verification (2026-12-02, Windows 11, Node 26.13.1, npm 11.20.0)

- Clean copy of the tree (no node_modules, dist or .git), `npm ci`: 148 packages, 0 vulnerabilities. In that copy: `npm run check` passed (typecheck, eslint, 51 unit tests, build) and `npm run e2e` passed 29/29 (Edge, mocked tiles and OSRM, dist served under `/reliefflow/`).
- Same checks passed in the working tree.
- Repository content scan before the first commit: no credentials, private paths or unrelated-project references in tracked files. The private shared standard blocks and BUILD_PROMPT.md are not published.
- Vitest fails when started from a shell reporting a lowercase drive letter (`d:`); use PowerShell or VS Code tasks.

### Publication and live checks (2026-12-02)

- Repository https://github.com/PetukkaS/reliefflow (public); Pages source: GitHub Actions. CI run on the first push: check job (npm ci, typecheck, lint, 51 tests, build) and deploy job succeeded.
- Deployed app https://petukkas.github.io/reliefflow/ checked with a real Edge session: same-origin assets 200 under /reliefflow/, 52/52 OSM tiles 200, example loads, estimate plan with no routing requests, playback, dark theme persisted across reload, JSON export and import, consent dialog before any routing request, no console errors.
- Live OSRM (single road plan of the fictional example, 6 requests, app-throttled, about 6 s, browser user agent and referrer): all HTTP 200, code Ok, geometries of 311 to 476 points, leg distances 11.1 to 19.1 km, durations 989 to 1792 s. Road legs were drawn and playback made no further requests. The app ignores OSRM durations by design: time = distance / entered average speed.
- Accessibility: axe-core (wcag2a, wcag2aa, wcag21a, wcag21aa, best-practice) run on the deployed app in light (estimate and road plan), dark and 1024 px: 0 violations. Not covered: screen-reader and keyboard-only sessions by users.
- OSRM demo terms are not fully certain (see docs/REFERENCES.md); the check was run once, with requests spaced about 1 s apart.

### v1.0.0 release verification (2026-12-16)

- `npm run check` on the release candidate: typecheck, eslint (0 warnings), 309 unit tests (24 files), build. `npm run e2e` (Chromium 1243 from /opt/pw-browsers via `E2E_EXECUTABLE`): 128 checks passed, including the gallery, Nepal and Mozambique planning on their own road graphs, the Optimization view and the About version. `npm audit`: 0 vulnerabilities (also with `--omit=dev`).
- Firefox and WebKit: not installed in the build environment and not tested. Real touch devices and assistive technology: not tested. Tablet (820 px) and mobile (390 px) layouts were inspected in Chromium screenshots of the Optimization view; the mobile view bar overflow found there was fixed.
- Case-study experiments run once per case on 2026-12-16 (`docs/case-studies/results/`); `tests/unit/regions.test.ts` checks the three road packages.
- **Independent review.** A separate agent with no access to the implementation conversation reviewed `e8553f0..HEAD` read-only (typecheck, lint and all unit tests clean; e2e and experiments not run by it). It found no blockers. Findings and handling: (1) Mozambique finite-stock wording gave an unsupported reason: reworded; (2) README overstated the Finland inventory result: reworded; (3) a scenario with `depotStock` was optimised in legacy mode when the finite option was off: finite mode is now forced when `depotStock` is present (`optimize-view.ts`); (4) fleet ids containing `-at-` share one outage stream: documented in SPEC 5.15, not rejected, because generated configurations use that id form. Areas it did not check: browser behaviour, road-graph contents and checksums, the build tool, the v0.8 comparison figure.
