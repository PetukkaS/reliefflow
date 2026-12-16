# Architecture

Static TypeScript/Vite, vanilla DOM, Leaflet; no backend. See SPEC sections 4 to 6.

## v1.0 gallery and experiments (implemented)

`application/examples.ts` holds the bundled scenarios and the `GALLERY` metadata (card text, case-study document, guided view); `ui/scenario-editor.ts` renders the gallery and `main.ts` wires launch, guided experiment and download. `experiments/` holds TypeScript scripts run with vitest as a runner (`npm run experiment`, `npm run benchmark`); they are not part of `npm test` and write `docs/case-studies/results/`. They use the same application and domain modules as the browser.

## v0.9 network optimization (implemented)

`domain/optimize/` is pure: `facility.ts` (location), `fleet.ts`, `inventory.ts`, `configuration.ts` (a configuration and `applyConfiguration`, which turns it into an ordinary Scenario), `costs.ts`, `objectives.ts`, `evaluation.ts` (ranking, requirement checks, Pareto views, explanations), `pareto.ts`, `stage1.ts` (proposals from a road travel matrix). `application/network-design.ts` and `optimization.ts` build the matrix, run stage 1, plan the shortlist and evaluate robustness through the worker pool (`simulation-task.ts` kinds `design` and `nominal`). `application/regions.ts` maps a scenario to one of three bundled road graphs (loaded lazily, at most two cached per worker). `ui/optimize-view.ts` is the Optimization view. The scheduler gained an optional finite depot ledger; scenarios without `depotStock` plan as before (golden tests). Layers are unchanged.

## v0.8 simulation (implemented)

`domain/stochastic.ts` (keyed random draws, realizations, metrics, statistics) and `domain/links.ts` (candidate links, screening) are pure. `application/simulation-task.ts` runs one task against a graph; `simulation.ts` splits work over a `Pool`; `simulation-pool.ts` and `simulation.worker.ts` provide Web Workers (each holds the road graph) and an in-thread pool for tests. UI: `ui/resilience-view.ts`.

## v0.7 delivery rounds (implemented)

`domain/vrp.ts` holds pure route primitives (insertion, savings, 2-opt, relocate, exchange, exact references). `domain/scheduler.ts` builds a round with `extendRound`, commits it as chained trips sharing `Trip.round`, and optionally replans after `improveRoutes`. `infrastructure/road-network.ts` serves one-to-many routes (`routes` worker op); `application/planner.ts` prefetches per origin and draws geometry only for used legs. Layer rules unchanged.

## v0.6.1 allocation policies (implemented)

`scheduler.ts` ranks candidates with `pick(choices, policy, sitePriority, skipped)`: source-level policies (shortest-time, shortest-feasible, load-balanced) pick a source and then the usual load; the others rank every candidate. The result carries an `Allocation` (policy, chosen source, reason, rejected alternatives) onto the trip. `application/experiment.ts` plans several configurations on the same road legs (used by the Comparison view's hub experiment). Schema 5 adds `settings.allocationPolicy`; schema 5 is the single schema through v1.0 and gains optional fields as milestones land (nothing is released as schema 5 before v1.0).

## v0.6 hubs (implemented)

Domain: `Hub`, `Transfer`, vehicle `home` and `maxDriveHours` in `model.ts`; `scheduler.ts` plans transfers first, then deliveries from the eligible source with the shortest one-way time, checks stock invariants and exposes `stockReport`. Legs are keyed by origin, destination and speed (`legPairs`), so hub legs come from the same road provider. Application: `planner.ts` resolves hub legs; `access.ts` takes the earliest arrival from all sources for the accessibility view. UI: Hubs tab, hub pins, stock table. Schema 4; migration v3 to v4 is a version bump.

## v0.4 roads (implemented)

- Graph format 2 carries a speed per edge. `domain/road-graph.ts` runs Dijkstra on time: edge hours = length / (min(edge speed, vehicle maximum speed) x condition factor), with the path's metres carried alongside and a deterministic tie-break by node. `RoadState` holds closed edges and per-direction factors; `OPEN_ROADS` is the open network.
- Conditions are scenario inputs. `matchConditions` finds the same candidate edges as closures; a stored compass bearing selects the direction. The lowest factor per direction wins.
- Legs are keyed by `legKey(origin, site, maxSpeedKmh)` and computed once per distinct speed (`distinctSpeeds`). Non-local providers are resolved once and aliased across speeds. The scheduler looks up legs per vehicle type and uses `leg.hours` where present, otherwise distance / average speed.
- Schema 3 adds `maxSpeedKmh` and `conditions`; migration chain v1 -> v2 -> v3. Browser data is written under new keys (`reliefflow.scenario.v3`, `reliefflow.library.v2`); old keys stay untouched so a rollback loses nothing.
- Layers are unchanged: domain stays pure; the worker and its request types are infrastructure.

## v0.3 road network

- `domain/road-graph.ts`: pure graph validation, snapping, closures, shortest paths, accessibility distances.
- `infrastructure/road-network.ts` and `road-network.worker.ts`: the worker owns the graph (`public/data/`, built offline by `tools/build_road_graph.py`); `createRoadNetworkProvider` exposes it as a `RoutingProvider`. Calls time out and a crashed worker is replaced. Tests call the same request handler directly.
- A `local` provider has no throttle, budget or cache, and its failure stops planning. `application/network.ts` selects built-in graph or external server.
- Closures are inputs in the scenario; road legs from the graph are recalculated, never stored in route snapshots. Comparison receives them as precomputed legs, so the domain still takes no provider.

- `src/domain/`: pure functions. model, validation (Ajv plus semantic) and migration (v1 to v2), load-planner (candidate loads), scheduler (heuristic and invariants), metrics, playback (evaluator), analysis (service levels, series, overlay state), comparison (route snapshots, differences, sensitivity), geo. No DOM, network, storage or clock.
- `src/application/`: `planner.ts` resolves directed legs (throttle, cache, request cap, fallback) then calls the domain; `app.ts` is the state/actions hub with a small event bus.
- `src/infrastructure/`: OSRM provider, localStorage persistence (current scenario and saved scenario list).
- `src/ui/`: map, editor, results, playback controller (rAF, state derived from the pure evaluator), service panel (map overlay), analysis and comparison views, charts (HTML and SVG, no chart library), theme, dom helpers (text only, never HTML from data).
- Decisions: example JSON is bundled via import (path independent); dark map = CSS-filtered OSM tiles; plans are never persisted; a plan carries the scenario revision and is stale when it differs.

## v0.2 decisions

- **Trip phases are the schedule.** `Trip.phases` (load, outbound, unload, return) is the single source for playback, charts and overlays. Later transfers or dependent tasks can add phase kinds or trip prerequisites; nothing for them exists now.
- **Schema v2, v1 frozen.** Two schema files; v1 input is validated against v1 and migrated in one pure function.
- **Storage keys.** `reliefflow.scenario.v2` and `reliefflow.library.v1`. The v0.1 key is read-only, so a rollback to v0.1 still finds its data (without later edits).
- **Route snapshots change "no route data persisted".** Saved scenarios keep road distances and no-route flags (no geometry) so alternatives can be compared without new requests. Browser-local, dated, never exported, never used by Plan. Each leg records the routing server and profile and is dropped on load if they differ from the current ones.
- **Live road routing is gated by host** (`infrastructure/routing.ts`, `roadRoutingAllowed`): localhost only, until provider permission for a public site is established. A hostname check keeps one build for local use and publication.
- **Examples** live in `public/examples/`, listed in `application/examples.ts`.
- **Comparison lives in the domain** and takes no routing provider, so it cannot make requests.
- **Future readiness:** the single `depot` and fleet-by-type model are unchanged. Multiple depots, vehicle home locations and inventories need a schema v3 and are not pre-built.
