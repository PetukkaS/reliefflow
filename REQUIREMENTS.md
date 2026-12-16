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
| R-08 | Verified (local only) | since v0.2 live routing is limited to localhost (SPEC §5.2 amendment): southeast.test.ts, e2e public host; mocked OSRM: tests/unit/routing.test.ts; live check on v0.1, 2026-12-02: 6 requests to the public demo server returned geometry and distance, road legs drawn, playback made no further requests |
| R-09 | Implemented | e2e: stale, selection; unit metrics |
| R-10 | Verified | validation tests and e2e import/export |
| R-11 | Implemented | e2e serves dist under /reliefflow/; deployed to https://petukkas.github.io/reliefflow/ and checked live (assets 200, tiles, plan, playback, themes, import/export); v0.2.0 deployed and smoke tested 2026-12-03 with mocked tiles (AUDIT.md) |
| R-12 | Implemented | results panel text and road disclosure dialog |
| R-13 | Implemented | labels, aria, keyboard; axe-core (WCAG 2 A/AA and best-practice rules) on the deployed app: 0 violations in light, dark and 1024 px; v0.2 build, 2026-12-03: axe-core, 64 passes over the views, dialogs and editor tabs in light and dark at four sizes: 0 violations; no assistive-technology testing |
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
| R-21 | Four views, themes, tablet widths | Verified | e2e visits 3 themes x 3 widths x 4 views; screenshots of 4 views x light and dark x 1440, 1280, 1024, 820 px inspected 2026-12-03; axe-core 0 violations |
| R-22 | Schema v2, v1 migration, browser data preserved | Verified | scheduling.test.ts golden v0.1 plans and migration; library.test.ts; southeast.test.ts; e2e v0.1 storage keeps every site, item and vehicle |
| R-23 | Selectable examples including Southeast Finland | Verified | southeast.test.ts; e2e load, plan, playback, analysis, comparison, sensitivity, export, import |
| R-24 | Stored routes invalidated; live routing gated; notice visible | Verified | southeast.test.ts; e2e public host and notice at four sizes |

R-06, R-07, R-09, R-10 and R-14 keep their evidence; the same tests pass with v2 types.

## v0.3 (docs/SPEC.md §5.8)

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| R-25 | Built-in road routing with provenance | Verified | tests/unit/road.test.ts (synthetic and committed graph, recorded routes); e2e public host, no requests |
| R-26 | Closures change the plan; unreachable is explicit | Verified | road.test.ts "planning on the road graph"; e2e closures by coordinates, map click, site connection |
| R-27 | Open versus closed comparison | Verified | road.test.ts compare; e2e disruption impact |
| R-28 | Playback follows road geometry | Verified | road.test.ts playback |
| R-29 | Accessibility view | Implemented | road.test.ts drive distances; e2e legend; screenshots inspected |
| R-30 | Guided case study | Verified | road.test.ts closures on named bridges; e2e walkthrough |

## v0.4 (docs/SPEC.md §5.9)

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| R-31 | Graph format 2 with speeds and documented defaults | Verified | tools/test_build_road_graph.py (6 tests); docs/ROAD_DATA.md (60.8 % default share); two builds byte-identical |
| R-32 | Routing by travel time with vehicle maximum speed; legs once per distinct speed | Verified | tests/unit/road-synthetic.test.ts (longer fast road wins; slower maximum can change the route; no closure or condition makes a leg faster, randomized) |
| R-33 | Damaged and congested conditions with direction | Verified | road-synthetic.test.ts (outbound changes, return unchanged; one-way roads); tests/unit/conditions.test.ts; e2e walkthrough |
| R-34 | Schema 3, migration from 1 and 2, maxSpeedKmh 80 stated | Verified | scheduling.test.ts "schema 3"; library.test.ts legacy keys; e2e v0.1 browser data kept |
| R-35 | Case study unchanged on the new graph | Verified | road.test.ts: closures lie on named bridges, exactly the two Kotka sites unreachable; recorded routes with drive times |
| R-36 | Planning time of the 20-site example measured in a browser | Verified | docs/ROAD_DATA.md (about 1 s, Chrome, 5 runs) |

## v0.6 (docs/SPEC.md §5.11)

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| R-40 | Truck takes 100 boxes to a hub, two vans deliver 60 and 40, no van leaves early, final delivery 100 | Verified | tests/unit/hubs.test.ts |
| R-41 | Stock never negative and conserved; vehicles end at home | Verified | hubs.test.ts; checkInvariants on every plan |
| R-42 | Distinct unmet reasons (no stock, unreachable, drive-time limit) | Verified | hubs.test.ts |
| R-43 | Scenarios without hubs plan as in v0.5 | Verified | golden tests in scheduling.test.ts |
| R-44 | Hubs added, edited and stocked in the UI; stock table; access view from several sources | Verified | e2e hub checks; hubs.test.ts (earliest) |
| R-45 | Hub example reported as it comes out (hubs do not help under the shortest-time rule) | Verified | CHANGELOG v0.6 |

## v0.5 (docs/SPEC.md §5.10)

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| R-37 | Waiting proxy, time to 90 % and worst-served site, hand-calculated | Verified | tests/unit/measures.test.ts "hand-calculated" |
| R-38 | No vehicles gives proxy = requested x H and "not reached"; deterministic | Verified | measures.test.ts |
| R-39 | Measures in results, analysis, comparison, sensitivity; different requested amounts stated | Verified | measures.test.ts; e2e measures checks |

## v0.9 (docs/SPEC.md §5.15, 5.16)

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| R-46 | Facility location results labelled exact or heuristic; missing routes never replaced by straight lines | Verified | optimize.test.ts |
| R-47 | Fleet total and stock totals conserved by every configuration | Verified | optimize.test.ts; design-run.test.ts |
| R-48 | Finite central stock conserved by the scheduler; unlimited depot unchanged | Verified | finite-stock.test.ts; golden tests |
| R-49 | Two-stage design run is reproducible for 1 and 3 workers, cancellable, and returns errors as results | Verified | design-run.test.ts |
| R-50 | Matched Monte Carlo evaluation keeps failed plans and matches vehicle outages across splits | Verified | design-run.test.ts |
| R-51 | Optimization view: candidates, run, ranking, Pareto, open in planner | Verified | e2e optimization checks (Chromium) |
| R-52 | Service-area, risk and difference maps for candidates | Deferred | not implemented |

## v1.0 (docs/SPEC.md §5.17)

| ID | Requirement | Status | Evidence |
|---|---|---|---|
| R-53 | Three regional road packages, lazily loaded, with provenance, licence and attribution | Verified | regions.test.ts; e2e gallery checks; docs/ROAD_DATA.md |
| R-54 | Every bundled scenario's sites and candidate hubs have a road and a route from the depot | Verified | regions.test.ts |
| R-55 | Gallery with launch, guided experiment, download, document link | Verified | e2e gallery checks (Chromium) |
| R-56 | Reproducible case-study experiments with seeds and engine version; findings only where supported | Verified | docs/case-studies/results/*.json; `npm run experiment` (run once per case, 2026-12-16) |
| R-57 | Browser verification in Chromium, Firefox and WebKit | See AUDIT.md | AUDIT.md |
