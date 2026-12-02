# Audit

Record verified commands, results, environment and requirement references for each release checkpoint. Distinguish not run, passed, failed and blocked. Record publication and external provider checks separately.

## Audit scope (before each release)

Architecture drift, dead code, duplicated sources of truth, dependency licences and vulnerabilities, function and module size, skipped or weakened tests, documentation drift (README commands still work), unbounded resource use, privacy (data leaving the browser), and simplification opportunities. Base findings on evidence; label suspicions as such.

## v0.1.0 verification (2026-12-02, Windows 11, Node 26.13.1, npm 11.20.0)

- Clean copy of the tree (no node_modules, dist or .git), `npm ci`: 148 packages, 0 vulnerabilities. In that copy: `npm run check` passed (typecheck, eslint, 51 unit tests, build) and `npm run e2e` passed 29/29 (Edge, mocked tiles and OSRM, dist served under `/reliefflow/`).
- Same checks passed in the working tree.
- Repository content scan before the first commit: no credentials, private paths or unrelated-project references in tracked files. The private shared standard blocks and BUILD_PROMPT.md are not published.
- Deployed-site verification, live OSRM check and automated accessibility audit: see below.
- Vitest fails when started from a shell reporting a lowercase drive letter (`d:`); use PowerShell or VS Code tasks.
