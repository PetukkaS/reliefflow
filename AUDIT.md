# Audit

Record verified commands, results, environment and requirement references for each release checkpoint. Distinguish not run, passed, failed and blocked. Record publication and external provider checks separately.

## Audit scope (before each release)

Architecture drift, dead code, duplicated sources of truth, dependency licences and vulnerabilities, function and module size, skipped or weakened tests, documentation drift (README commands still work), unbounded resource use, privacy (data leaving the browser), and simplification opportunities. Base findings on evidence; label suspicions as such.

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
