# Requirements status

Authoritative requirement text: `docs/SPEC.md` §2. Statuses: not started, in progress, implemented, verified, blocked. Record evidence references, not duplicate requirement wording.

| ID | Status | Evidence |
|---|---|---|
| R-01 | Implemented | e2e: map, attribution, example, restore/new, storage fallback |
| R-02 | Implemented | e2e and manual: edit, drag, coordinates, add/delete |
| R-03 | Implemented | delete blocked while referenced (application/app.ts) |
| R-04 | Implemented | null = not modelled; planner tests |
| R-05 | Implemented | validation tests |
| R-06 | Verified | tests/unit/planner.test.ts |
| R-07 | Verified | planner tests (parallel vehicles, makespan) |
| R-08 | Verified | mocked OSRM: tests/unit/routing.test.ts; live check 2026-12-02: 6 requests to the public demo server returned geometry and distance, road legs drawn, playback made no further requests |
| R-09 | Implemented | e2e: stale, selection; unit metrics |
| R-10 | Verified | validation tests and e2e import/export |
| R-11 | Implemented | e2e serves dist under /reliefflow/; deployed to https://petukkas.github.io/reliefflow/ and checked live (assets 200, tiles, plan, playback, themes, import/export) |
| R-12 | Implemented | results panel text and road disclosure dialog |
| R-13 | Implemented | labels, aria, keyboard; axe-core (WCAG 2 A/AA and best-practice rules) on the deployed app: 0 violations in light, dark and 1024 px; no assistive-technology testing |
| R-14 | Verified | tests/unit/playback.test.ts and e2e |
| R-15 | Implemented | inspected light, dark and 1024px tablet width in Edge |

## v0.2 (docs/SPEC.md §5.4 to §5.7)

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| R-16 | Handling phases and time totals | Verified | tests/unit/scheduling.test.ts; e2e loading phase and Gantt |
| R-17 | Site and item priorities | Verified | scheduling.test.ts "priorities" |
| R-18 | Saved scenarios, comparison, sensitivity | Verified | library.test.ts, analysis.test.ts; e2e comparison, delete, no requests |
| R-19 | Timeline and delivery analysis | Verified | analysis.test.ts; e2e Gantt, series, filters |
| R-20 | Map service-level overlays | Verified | analysis.test.ts "map overlay state"; e2e seek both ways |
| R-21 | Four views, themes, tablet widths | Implemented | e2e visits 3 themes x 3 widths x 4 views; screenshots inspected for a subset |
| R-22 | Schema v2, v1 migration, browser data preserved | Verified | scheduling.test.ts golden v0.1 plans and migration; library.test.ts; e2e v0.1 storage |

R-06, R-07, R-09, R-10 and R-14 keep their evidence; the same tests pass with v2 types.
