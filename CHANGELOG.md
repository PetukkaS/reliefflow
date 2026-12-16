# Changelog

## Unreleased

### v0.9.0 and v0.9.1 network optimization and robust design

- **Optimization view** (SPEC 5.15, 5.16): candidate depots and hubs (locations from the map, illustrative cost and storage), vehicle costs, budgets and service requirements are stored in the optional `design` block of schema 5 (no version bump). Real geography and illustrative assumptions are labelled as such.
- **Stage 1, cheap approximations:** road travel-time matrix per vehicle speed, then facility location (demand-weighted p-median, p-center, maximal covering, priority-weighted and cheapest-covering variants) by exhaustive enumeration for small problems and greedy + swap local search with seeded restarts otherwise; each result is labelled exact or heuristic. Capacitated assignment is greedy and always labelled heuristic. Sites with no road route are unserved; there is no straight-line substitute. Fleet allocation (vehicle total preserved; centralized comparator) and inventory strategies (central, proportional, priority-first, central reserve; two passes so regional minimums are met for every item) follow. **Stage 2** plans the shortlist with the full planner.
- **Finite central stock** (`depotStock`): optional. Without it the depot is unlimited (legacy mode), and the optimizer says so instead of presenting redistribution of unlimited stock as an inventory result.
- **Candidates are ordinary scenarios:** a configuration (hubs, vehicle homes as `<type>-at-<hub>`, stock, transfers, policy) opens in the planning workspace, downloads as a scenario file, and is compared with the baseline with plain-language reasons.
- **Robust evaluation (v0.9.1):** every shortlisted configuration is planned under the same keyed disruption realizations (matched), vehicle outages are drawn per original type so splits are comparable, failed plans stay in the statistics. Objectives: expected delivered share, probability of meeting the target, mean time to 90 %, priority 1 share, worst-served site, waiting proxy (a delay indicator, not a measure of harm), 95th percentile final time, cost, 95th percentile and CVaR of unmet units. The ranking is over a finite sample and is not a proof of robust optimality. Empirical Pareto scatter charts (keyboard accessible) show the non-dominated configurations that were evaluated; they do not claim a complete frontier.
- **Workers:** the design run, nominal plans and robust evaluation run in the worker pool with progress and cancellation; results are identical for 1 and 3 workers (tested).
- **Regional road graphs:** `application/regions.ts` selects one of three bundled packages by the scenario's `roadNetwork` (or its extent): Southeast Finland (default), central Nepal and the Beira corridor (Mozambique). Graphs load lazily; workers keep at most two. Built by `tools/build_road_graph.py` (now region-aware, with speed profiles and a GeoPackage reader); OpenStreetMap-derived, ODbL.
- **Limits raised** for case studies: 100 sites, 200 vehicles (40 types), 40,000 units, 100 closures and conditions, 20 hubs, 60 transfers, 2 MiB files.
- **Measured (Southeast Finland example, 6 candidate hubs, road graph, headless Chromium):** 21 proposals, 10 planned in about 4.5 to 5 s. Nominal plans: the depot-only baseline delivers 100 % within 24 h with time to 90 % of 10.8 h; no hub configuration beat it on that time (best 11.2 h, Kouvola + Lappeenranta); the cheapest feasible configuration costs 27,856 against 34,213 (Kotka + Lappeenranta, 13.4 h). Illustrative costs; nominal plans only. All ten shortlisted configurations deliver 100 % within 24 h, so the default ranking (expected share) is tied and the time and cost columns decide; this is one fictional scenario with nominal plans.
- **Fixes found while building:** a stage-1 proxy that favoured resupply variants the planner rejected (stock-aware fleet masses and a carry term added); finite-stock conservation against hub totals; inventory minimums starved by item-by-item allocation; mobile view bar overflowed the screen (it now scrolls inside itself).
- Tests: 298 unit tests (30 optimizer, 5 finite stock, 8 design run, 11 audit sweep), browser smoke test 118 checks including the Optimization view.

### v0.8.0 stochastic disruption and resilience

- **Seeded Monte Carlo simulation** (SPEC 5.14), Resilience view: random road and bridge failures, named critical links, correlated circular zones, region-wide speed reduction, travel-time, handling and demand variation, vehicle loss, hub stock loss and facility outages. Two seeds (scenario structure, realizations); every draw is a keyed hash, so results are identical for any number of workers and matched across configurations. Stored as the optional `uncertainty` block of schema 5; it never makes a plan stale.
- **Resilience measures:** distribution (mean, median, 90th and 95th percentile, worst, mean of worst 5 %), probability of 90 % delivered within the horizon, per-site risk, event association table, histogram, map circles for failure frequency. Failed realizations are listed and count as no service.
- **Matched comparison** with paired differences and 95 % interval; **critical-link search** (screening of up to 400 links, full plans for the worst 8).
- **Execution:** Web Worker pool (at most 4), progress, cancellation, limits (500 realizations).
- **Measured, Southeast Finland, 100 realizations, same disruptions for all three configurations** (links 1 %, bridges 3 %, region-wide slowdown 20 % of runs at 0.6 to 0.9, travel-time spread 0.15, vehicles 10 % out, hubs 10 % out; 24 h horizon; 400 candidate links). Final delivery, undisturbed / median / 95th percentile: depot only 13.7 / 16.0 / 21.7 h; hubs with earliest completion 12.2 / 14.2 / 18.7 h; hubs with shortest travel time 33.3 / 42.4 / 62.5 h. 90 % delivered within 24 h: 100 %, 100 %, 5 % of realizations. Paired, hubs with earliest completion minus depot only: mean −2.1 h (95 % interval −2.4 to −1.8), better in 89 of 100 realizations. Hubs with the shortest-time rule were worse than depot only in all 100 (mean +28.8 h). The v0.6.1 finding therefore holds under disruption: the allocation rule, not the hubs, decides. One fictional scenario; the disruption model is an assumption, not a forecast.
- **Cost:** 300 plans in 345 s in one thread (about 1.1 s each on average; depot only about 0.5 s). Candidate-link search 2.6 s.
- Tests: 244 unit tests (keyed randomness, matching, statistics, worker-count independence, cancellation, critical links on the real graph), browser smoke test 114 checks including worker simulation, reproducibility, cancel and critical links.

### v0.7.0 multi-stop delivery rounds

- **Rounds** (SPEC 5.13): strategies nearest-neighbour, Clarke-Wright savings, cheapest insertion, priority-aware insertion, plus optional local search (2-opt, relocate, exchange, inter-round moves). Limits: stops, round hours, round kilometres, capacity. Load on board is explicit after every stop; partial deliveries; conservation and capacity verified per stop by `checkInvariants`. Single-stop plans are unchanged (golden tests).
- **Performance**: one-to-many routing (`routesFrom`, worker op `routes`) and geometry drawn only for legs actually used. Nine Southeast Finland plans take 16 to 19 s.
- **UI**: Planning > Fleet > Delivery rounds; "Delivery rounds" table in results (stops, delivered, on board after each stop, distance, time); selecting a round isolates it on the map and numbers its stops; Comparison > rounds experiment.
- **Measured (Southeast Finland, road graph, max 4 stops).** Full 28-vehicle fleet: single stop 13.7 h final delivery, 21,135 km, waiting proxy 20,419; nearest-neighbour 17.1 h, 20,654 km, 21,683; savings 15.6 h, 20,038 km, 21,549; cheapest insertion 15.8 h, 20,107 km, 21,704; priority insertion 15.8 h, 20,106 km, 21,529. Quarter fleet: single 47.0 h, 21,251 km, 54,445; nearest-neighbour 47.5 h, 20,981 km, 53,250; savings 45.9 h, 20,170 km, 53,382; cheapest 52.3 h, 22,040 km, 52,648; priority 49.8 h, 21,314 km, 52,490. **Finding: multi-stop rounds cut driving by up to 5 % but delayed the final delivery by 1.9 to 3.4 h with the full fleet, because the last stop of a chain waits for the earlier ones; with scarce vehicles savings rounds finished 1.1 h earlier and every strategy lowered the waiting proxy, but cheapest insertion finished 5.3 h later.** One fictional scenario; local search made no change on these instances.
- Heuristic quality (seeded random instances against exact solvers, `tests/unit/vrp.test.ts`): savings 1.2 % mean gap, 0.34 % after local search.
- Tests: 224 unit tests, browser smoke test 108 checks.

### v0.6.1 baseline, identity and allocation policies

- **Repository reconciliation.** `feature/v0.4-roads`, `feature/v0.5-measures` and `feature/v0.6-hubs` are fully contained in main (0 commits ahead); main (5b90738) passed CI. The only discrepancy was stale text: `package.json` said 0.3.0 and ROADMAP and ARCHITECTURE called v0.4 and v0.5 unmerged. Fixed. Verified baseline before changes: `npm run check` 185 tests, build passed.
- **Source allocation policies** (SPEC 5.12): shortest-time (the v0.6 baseline, default), shortest-feasible, earliest-delivery, earliest-completion (with vehicle availability), capacity-aware, priority-weighted and load-balanced. Chosen in Planning > Fleet > Source allocation, stored as `settings.allocationPolicy`. Every delivery trip explains its source and lists rejected alternatives ("Why this source" in the trip table). Plans without the setting are unchanged (golden tests).
- **Hub experiment** (Comparison view, computed on demand): same demand, same 28 vehicles, same roads. Actual output of this build: depot only 13.7 h final delivery, 10.8 h to 90 %, waiting proxy 20,419 unit-hours; hubs with shortest-time 33.3 h, 90 % not reached within 24 h, 27,428; hubs with earliest-completion 12.2 h, 8.7 h, 16,660. The figures documented for v0.6 are reproduced exactly; nothing is stored or hard-coded. Across all policies on the hub scenario the final delivery ranges from 11.3 h (priority-weighted) to 33.3 h (shortest-time).
- **Priority service levels**: the waiting-proxy rows now also carry the units delivered within the horizon, per priority.
- **Product identity.** The "Education only" label and dialog are replaced by an unobtrusive **About** dialog with a concise limitations statement; descriptions, README and SPEC say "experimental humanitarian logistics planning and analysis application".
- **Finnish examples without flood narratives.** Bundled scenarios, the guided case study ("Close two bridges", "Close the bridges into Kotka") and documentation now describe a fictional prolonged power outage in severe winter weather with closed bridges; the roads and bridges are real map data, outage, weather, closures and demand are fictional. Demand quantities are unchanged, so regression comparisons still hold. Example key `flood` is now `intro`; the introductory scenario id is `finland-intro-exercise`. The original v1 Southeast Finland file moved to `tests/fixtures/southeast-finland-v1.json` (unchanged bytes) as a compatibility fixture. Users can still make their own flood scenarios.
- **Scenario schema version 5** (`docs/schemas/scenario-v5.schema.json`); 1 to 4 still read, migration v4 to v5 is a version bump. Browser data: `reliefflow.scenario.v5`, `reliefflow.library.v4`; older keys are read and never modified. Version 0.6 cannot read version 5 files.
- Tests: 200 unit tests (policy behaviour, explanations, determinism, migration, hub experiment on the real graph); browser smoke test 105 checks (Chromium, mocked tiles).

### v0.6 hubs

- **Pre-stocked hubs.** A hub holds stock per catalogue item; the main depot stays unlimited. Hubs are added on the Hubs tab or by clicking the map, and dragged to move. Each vehicle type has a home (depot or a hub) where its vehicles load and to which they return; a type is split in two entries to base it in two places. An optional longest one-way drive (hours, on current road conditions) limits where a type may go.
- **Source rule (assumption, SPEC 5.11).** A site is served from the eligible source with the shortest one-way travel time that still has stock; it ignores queueing and the size of the vehicles based there.
- **Truck resupply.** Manual depot to hub transfers (item and quantity, two levels only). A hub load starts only after the stock has been unloaded there. Cargo delivered to a hub is not final delivery: metrics, measures, comparison and playback count only deliveries to sites.
- **Distinct unmet reasons:** no stock, no road route, beyond the drive-time limit, no vehicle with capacity. Results show a hub stock table (at start, received, loaded out, left).
- **Accessibility view** takes the earliest arrival from any eligible source.
- **Scenario schema version 4** (`hubs`, `transfers`, vehicle `home` and `maxDriveHours`); 1 to 3 still read. Browser data: `reliefflow.scenario.v4`, `reliefflow.library.v3`; older keys read and never modified. Version 0.5 cannot read version 4 files.
- **Example** `southeast-finland-hubs.json`: hubs at Kouvola and Lappeenranta, same 28 vehicles as the no-hub example. **Finding: with the shortest-travel-time rule the hubs do not help.** Open roads: final delivery 33.3 h against 13.7 h without hubs, waiting proxy 27,428 against 20,419 unit-hours, 90 % not reached within 24 h against 10.8 h; with the Kouvola bridges closed the hub variant is still worse (33.7 h against 14.4 h). Cause: the rule sends 225 of 250 trips to the small hub-based vans and light trucks. An experiment that picks the source by earliest completion instead (not shipped, not the brief's rule) gave 12.2 h and 16,660 unit-hours on open roads and 11.8 h with the Kouvola bridges closed, better than no hubs; the result depends on the source rule and on the fleet split, one example only.
- Plans of scenarios without hubs are unchanged (golden tests).

### v0.5 measures

- **Three service measures over a horizon** (default 24 h, user-set): waiting proxy in unit-hours (per priority and total; a simple indicator, not a deprivation cost or a measure of harm), time to 90 % of requested units delivered (all units and priority 1; "not reached" is a result), and the worst-served site. Shown separately in results, analysis, comparison, disruption impact and fleet sensitivity; no combined score.
- A comparison states when two scenarios request different amounts. A unit takes the more urgent of its site's and its cargo item's priority.
- The horizon is not stored in the scenario file or the browser. No existing figure changes: plans are untouched.

### v0.4 roads

- **Routing by travel time.** The road graph (format 2) has a speed in km/h on every edge: OpenStreetMap `maxspeed` where usable, otherwise a per-class default (60.8 % of road length, assumption; table in docs/ROAD_DATA.md). Edge time is length / (min(road speed, vehicle maximum speed) x condition factor). Routes are now the fastest, no longer the shortest; legs are computed once per distinct vehicle maximum speed.
- **Vehicles have a maximum speed** (`maxSpeedKmh`, 5 to 140). `averageSpeedKmh` stays for straight-line and OSRM modes. Files and browser data from earlier versions load with `maxSpeedKmh` = 80 km/h, an assumption stated in the editor.
- **Damaged and congested road sections**, each with a speed factor 0.05 to 1 (starting values 0.3 and 0.4, assumptions, editable) and a direction (both, or one heading). One-way roads accept only their own direction; the lowest factor wins where several apply. Click a road, choose the direction, keep clicking. Conditions are drawn with a pattern as well as colour, with arrows. Comparison, accessibility view and playback use the new times.
- **Scenario schema version 3** (`conditions`, `maxSpeedKmh`); versions 1 and 2 are still read. Browser data is written to `reliefflow.scenario.v3` and `reliefflow.library.v2`; the old keys are read and never modified. Version 0.3 cannot read version 3 files.
- **New road data**: format 2 graph from the OpenStreetMap France Finland extract of 2026-12-11 (Geofabrik was unreachable); 50,938 nodes and 63,899 edges. `tests/fixtures/southeast-road-routes.json` re-recorded, now with drive times. The case study still leaves exactly the two Kotka sites unreachable.
- **Figures changed.** All Southeast Finland figures differ from 0.3: routes are fastest rather than shortest, the snapshot is newer and speeds apply (for example Hamina clinic from the depot: 114.1 km in 1.53 h; 109.2 km in 0.3).
- **Fixed**: a cancelled plan could show progress again and leave the Plan button disabled; the popup for choosing a road direction could open under a side panel.
- Planning the 20-site example takes about 1 s in Chrome including graph start-up (docs/ROAD_DATA.md).

- Southeast Finland example enlarged from 10 to 20 sites and from 16 to 28 vehicles. The original ten sites and the version 1 file are unchanged; figures differ from 0.3.0.
- Roadmap redirected towards a humanitarian logistics portfolio.

## 0.3.0 - 2026-12-10 (preview)

[GitHub pre-release](https://github.com/PetukkaS/reliefflow/releases/tag/v0.3.0).

- Built-in road routing for Southeast Finland from an OpenStreetMap extract, searched in a Web Worker; no key or requests, also on the public site. Passenger-car profile, shortest distance. Not truck routing.
- Manual road and site-connection closures that change the plan; unreachable demand is reported, never replaced by a straight line.
- Open-versus-closed comparison, routes changed by closures, accessibility view, guided fictional bridge-closure case study.
- The Southeast Finland example now uses the road network, so its figures differ from 0.2.0. Saved or imported road-mode scenarios inside the area also use it.
- Scenario files may contain `closures` (schema version 2). Version 0.2 rejects files that have them. Version 1 and 2 files are still read.
- Road data is licensed ODbL 1.0.
- Fixed: a plan could fail on borderline fractional loads; playback memory grew with trips times route points; editing could autosave an over-limit scenario that did not reload; a later "no route" answer left an older stored distance; an item filter could show a partly served site as complete.
- Not included: multi-stop trips, configurable routing server.

## 0.2.0 - 2026-12-03 (preview)

[GitHub pre-release](https://github.com/PetukkaS/reliefflow/releases/tag/v0.2.0).

- **Licence:** source-available under the PolyForm Noncommercial License 1.0.0, copyright Petri Suurnäkki. Replaces the provisional MIT licence file for 0.2.0 onwards; rights already granted for earlier copies are not revoked. The published site carries the licence and notices.
- Trip phases: loading, driving out, unloading, driving back, with configurable loading and unloading minutes. Deliveries count when unloading ends. Driving, handling, operating, final delivery and fleet completion times are reported separately.
- Site and cargo priorities (high, normal, low) in the greedy planner.
- Saved scenarios, side-by-side comparison and fleet sensitivity, without extra routing requests.
- Analysis view: vehicle timeline, delivered and remaining over time, site progress, utilisation, filters.
- Map overlays for site service levels, following the playback clock.
- Planning, Playback, Analysis and Comparison views. The map re-centres when a different scenario is loaded.
- Scenario format version 2. Version 1 files and v0.1 browser data are still read; v0.1 data is not modified. v0.1 cannot read version 2 files.
- Example selector with two fictional scenarios, adding the Southeast Finland regional exercise. It replaces the Restore example button.
- Live road routing is now available only when the app is served from the user's own machine; the public site plans with labelled straight-line estimates until permission to use the public routing server is established.
- Stored road distances record the routing server and profile and are discarded if either changes.
- The education-only notice is a toolbar button that stays visible at tablet widths. Map attribution contrast improved.
- Export now states that stored road distances are not included.
- The small example now uses 20 min loading, 15 min unloading and some priorities, so its plan differs from 0.1.0. Results shows "Fleet completion" in place of "Makespan".

## 0.1.0 - 2026-12-02 (preview)

First public preview release.

- Map-first editor for depot, sites, cargo catalogue and fleet; fictional flood-relief example; JSON import/export with schema and semantic validation; autosave in localStorage.
- Deterministic planner with mass, volume and pallet-slot capacity, unallocated-demand reasons, metrics and invariant checks.
- Playback with play, pause, seek and speed controls.
- Optional OSRM road routing with consent, throttling, cap, cache and labelled straight-line fallback; estimate-only by default.
- Liquid Glass styling with light, dark and system themes, reduced-motion and reduced-transparency support.
- GitHub Pages deployment workflow.
- Known limitations: see README.
