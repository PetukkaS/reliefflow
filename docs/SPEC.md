# ReliefFlow | Product specification

Version 0.4 (in development) | 2026-12-11. §1 to §5.3 describe the v0.1 baseline; §5.4 to §5.7 are the approved v0.2 scope, §5.8 the v0.3 scope and §5.9 the v0.4 scope. Later sections take precedence where they differ.

## 1. Purpose and boundaries

ReliefFlow is an independent, public, browser-based, experimental humanitarian logistics planning and analysis application. It models civilian supplies delivered from warehouses to shelters, villages and distribution sites. It is not a navigation, certified vehicle-loading, dispatch, or safety-critical decision system. All example facilities and cargo values are fictional planning assumptions. Do not copy requirements, code, business data or terminology from other projects.

The first release is usable without a manual: open the example, edit a site, fleet or cargo, click Plan, inspect the loads, routes and time, play back the planned deliveries on the map, and export the scenario. English first; Finnish later. Desktop first, usable on landscape tablets. No account, backend, database, analytics, tracking, paid dependency, API secret or server-side code. GitHub Pages static deployment. The user owns the data locally; routing and map services receive relevant requests. Show this limitation before routing real coordinates; offer estimate-only routing.

## 2. Scope and requirements

MVP requirements are authoritative. Later stages are not prerequisites for release. Each requirement must have an implementation status and verification reference in REQUIREMENTS.md; do not duplicate this specification there.

| ID | MVP requirement |
|---|---|
| R-01 | Show Leaflet map with OSM attribution and fictional Finnish preparedness example loaded on first visit. Provide clear reset/example/new controls; recover if storage unavailable. |
| R-02 | Create, name, move and delete delivery sites and a single depot (click map or edit coordinates). Select site to inspect and edit its demand. A depot may be absent in an incomplete draft, but Plan requires exactly one. |
| R-03 | Editable starter catalogue and custom cargo units with name, unit label, mass kg, volume m³, pallet positions per unit; positive finite mass and volume, nonnegative integer slots. No fractional quantities. Deletion of referenced items must be prevented or explicitly resolved. |
| R-04 | Define fleet types, counts, payload kg, cargo volume m³, pallet positions and average speed km/h. Weight capacity required; volume and slot limits may be independently null (not modelled); zero slots means no slot-bearing cargo. Show omitted constraints. Count zero means unavailable. |
| R-05 | Enter demand as whole units per site; merge or reject duplicate item lines; reject unknown references and invalid values. Unlimited depot supply in MVP. |
| R-06 | Generate repeatable, deterministic multi-constraint loads for independent vehicles and one site per round trip. Every demand unit is allocated once or reported unallocated with reason. No overload, no silent cargo loss, no empty trips, no infinite loop. |
| R-07 | Allocate trips to actual vehicle instances; independent vehicles may run in parallel, each instance sequentially. Show per-vehicle estimated finish time, total trips and makespan, so changing fleet count has visible consequences. No working-time limits or handling time in MVP. |
| R-08 | Resolve outbound and return routes separately via configured public road routing adapter on Plan, not on map drag. Use road distance if available; time estimate based on entered vehicle average speed. Display route provenance and estimates visibly; distinguish explicit no-route from service failure. |
| R-09 | Display site and fleet summaries, per-trip item counts, road/estimated distance, driving hours, makespan, mass/volume/slot utilisation separately, unmet demand and warnings. Selecting a trip/site highlights relevant routes; stale results visibly invalidated on scenario edit. |
| R-10 | Save scenario draft to localStorage, import/export versioned JSON, validate imports before replacing state; handle bad JSON, invalid references, unsupported versions, storage failures, and oversized input without crash. Never render imported strings as HTML. |
| R-11 | Public static build works under GitHub Pages repository subpath; development and tests run locally. No live network dependency in automated tests; no credentials or private scenarios in repository. |
| R-12 | Explain heuristic, aggregate capacity limits, external data/privacy, unverified truck accessibility, and estimate-only limitations in UI. Explicitly label aggregate cargo capacity as not proof of dimensional fit, axle loads, stacking, handling or securement. |
| R-13 | Responsive, accessible controls: labelled fields, keyboard operation of forms, coordinate entry alternative to map clicks, readable focus/error states, and no colour-only status. Map unavailable must not prevent scenario editing or planning. |
| R-14 | Animate a calculated plan on the map with one marker per active vehicle instance, play/pause/restart, speed selection and a seekable elapsed-time slider. Display simulated vehicle status, per-site delivered quantities and progress; keep route provenance and unmet demand visible. Playback must be deterministic, local, and independent of network requests. |
| R-15 | Visual identity: map-first Liquid Glass style in native CSS only: floating translucent panels and toolbars with restrained backdrop blur and opaque fallbacks (unsupported, reduced-transparency, high-contrast), system font stacks, SVG icons, light/dark/system theme with persisted preference, collapsible scenario and results panels, floating playback bar, restrained transitions, reduced-motion support, accessible contrast and keyboard use, desktop and tablet layouts. Basemap: standard OSM tiles in both themes; dark theme recolours tiles with CSS (no third-party dark tile service). Glass must not harm readability or performance. |

## 3. User workflow and UX

Three areas on desktop: scenario controls (depot/sites, catalogue, fleet), map, results. On tablets, panels collapse or stack; no essential action requires hover. Prefer ordinary inputs, buttons and tables over custom widgets. The example is editable, reset only after confirmation if changes exist. Provide New scenario with confirmation before discarding state. Preserve stable IDs; name is display only. Show meaningful empty, loading, failure and stale states. Allow Plan to be cancelled; a newer run or scenario edit invalidates in-flight results. Do not automatically contact routing services on each edit. A user can select estimate-only mode before sending coordinates. No external geocoding in MVP. Use text labels and line style as well as colour to distinguish road/estimate/unavailable legs. Include a compact playback bar below the map after Plan (R-14). No need for 3D packing, dashboards or map decorations.

## 4. Data contract

The JSON Schema in `docs/schemas/scenario.schema.json` is the structural v1 contract; semantic validation adds unique IDs, unique demand rows, referential integrity, safe total quantities, and planning readiness (exactly one depot; zero active vehicles is a valid no-capacity scenario, not an import error). Schema and example must be covered by tests. Use `null` for unmodelled vehicle volume/slot capacity and for absent depot in a draft. `null` is not zero. Coordinates are WGS84 decimal degrees, objects `{lat, lon}`; adapters convert to GeoJSON/OSRM longitude-first order. Internally use named SI quantities: kg, m³, km, hours, minutes, km/h, pallet slots. Round only for display (or use documented fixed precision internally). For quantities and capacities, enforce finite values and safe arithmetic; use a documented relative tolerance or fixed precision for floating-point comparisons. Do not allow a tolerance to mask material overloads.

Suggested bounded MVP input limits: file 1 MiB, 50 sites, 100 catalogue entries, 25 fleet types, 100 vehicle instances total, 10,000 total requested units, 10,000 trips maximum, 100 demand lines per site, positive finite capacity/speed and bounded numeric fields per schema. Reject excessive demand before allocation rather than partially truncating. Limits are engineering safeguards, not humanitarian assumptions. Bound route requests separately. One scenario in localStorage. Export inputs, not trusted derived results; recompute after import. Do not embed local reference files, credentials, or external route caches in scenario export. A schema version is separate from application version.

Derived types: VehicleInstance(id, typeId, index); LoadLine(itemId, quantity); Trip(id, vehicleInstanceId, siteId, load[], outboundLeg, returnLeg, distanceKm, driveHours, startHours, endHours, capacityUsed); RouteLeg(status, geometry?, distanceKm?, source, reason?); Plan(trips[], unallocated[], metrics, warnings, scenarioRevision). Route geometry is optional and never authoritative for load calculation. Use explicit discriminated unions for valid/estimated/unavailable states and incomplete metrics. An unallocated record includes siteId, itemId, quantity, reason. Keep input and derived types separate. Aggregate utilisation = sum used / sum known capacity across actual trips; per-vehicle summary counts its own trips only; zero denominator or unmodelled limit => N/A. No average of percentages unless explicitly defined. Do not aggregate unrelated item counts into a misleading fulfilment metric: show per item/site counts and optionally mass fulfilment, clearly labelled.

## 5. Planning semantics

### 5.1 MVP deterministic heuristic

1. Validate inputs and planning readiness; never mutate scenario. Establish stable tie-breaks (site ID, vehicle type ID, item ID, vehicle instance index). Process sites in stable order. No priority in MVP.
2. For each demand unit determine whether it fits an empty vehicle with count > 0 using all modelled constraints. Report physically impossible units once, with reasons (no active fleet, payload, volume, slots, or combined incompatibility). Do not use a disabled constraint to claim physical fit; emit warning.
3. For each remaining site, while demand remains, build a candidate load for each active vehicle type. For each type sort compatible remaining item kinds by descending dominant relative capacity use `max(mass/payload, volume/volumeLimit if modelled, slots/slotLimit if positive and modelled)` with stable ID ties. A positive slot requirement never fits a zero-slot vehicle. Fill greedily using whole units, considering all active capacity dimensions; skip non-fitting items and continue scanning. Prefer grouped counts rather than expanding into per-unit arrays. Every chosen load must contain at least one unit.
4. Select candidate trip with earliest predicted finish among compatible instances using already assigned availability + estimated outbound and return driving duration. Use larger allocated mass then larger unit count as tie-breaks, then stable IDs. For first release, this is a fixed heuristic favouring early completion, not a proof of minimum makespan. If leg distance is unknown (explicit no-road route), do not schedule or claim completion for that site; report outstanding cargo as unallocated due to no route, with capacity feasibility separately indicated as needed. For valid estimated legs schedule only with clear provisional status. For a route service failure use the same fallback calculation consistently. Resolve legs once per site with positive feasible demand before scheduling; do not route each trip or request routes for a zero-capacity scenario.
5. Assign selected trip, decrement exactly its loaded units, update availability. Repeat while there is progress; enforce bounded iteration and fail explicitly on invariant violation. Zero demand produces zero trips, no division by zero. No vehicle overlap. Keep route distance from depot to site and site to depot separately (one-way streets matter). All drives return to the same depot before next trip.
6. Check invariants: demand conservation by (site,item), load capacities, nonnegative finite known metrics, schedule consistency, and no duplicate trip IDs. Record unavailable or provisional results in summary. A plan with unmet demand may show a makespan for assigned trips, never assert all deliveries complete. The heuristic explanation in UI must reflect actual algorithm.

### 5.2 Routing and time

Use one `RoutingProvider` interface with OSRM and geodesic adapters. Prefer an HTTPS public OSRM endpoint only after checking current terms, CORS and profile; use a configurable URL, not a fixed dependency on a single service. Public demo is for light noncommercial testing, not operational scale. OSRM car routes do not establish truck accessibility. An estimate-only mode makes no route requests (map tiles still use external services). For each directed leg cache successful results keyed by provider/profile/coordinates, deduplicate identical in-flight requests; bounded session cache, no permanent stale cache without policy. Request serially at <= 1 start/second with no concurrent requests, configurable lower limit and max 20 directed external requests per Plan, timeout ~8 seconds, no automatic retry storm, cancel/ignore stale responses. If limit exhausted, network/timeout/HTTP 429/5xx/malformed service response, provide haversine estimate labelled straight-line, not driving route. If service returns authoritative NoRoute/NoSegment, distinguish explicit unavailable road leg; do not treat as navigable or claim delivery feasible; user can explicitly choose estimate-only hypothetical scenario. Never infer bridge access or road closure from straight line. Provide links/attribution required by provider, honour tile cache headers, use canonical HTTPS OSM tile URL and attribution, no bulk tile download/pre-fetch. Provider usage must be rechecked before release. Browser-side per-client rate limit cannot guarantee aggregate rate across users; keep default usage modest, make estimate-only available and disable/replace public provider if traffic exceeds terms. No hardcoded API keys.

For road routes, driveHours = road distance km / entered average speed km/h. For fallback, same formula is a lower-information hypothetical estimate; do not call it road drive time or guaranteed lower bound for actual duration. No OSRM duration used for schedule (may optionally expose separately clearly). Aggregate distance/time include known planned trips only, with explicit estimated/excluded counts. Handling time 0 in MVP; no breaks, refuelling, traffic or driver availability assumptions modelled. Makespan = max scheduled finish from t=0. Total drive hours = sum of all assigned trip hours, not makespan.

**Amendment (owner decision, 2026-12-03):** while permission to use the public routing server from a website is unresolved, live road routing runs only when the app is served from the user's own machine (localhost). Elsewhere the road option is disabled and a road-mode scenario is planned with labelled estimates; no request is sent.

### 5.3 Animated plan playback (MVP)

Playback is a deterministic visualisation of the immutable calculated plan, not a traffic simulator or live tracking. It must not alter allocation, routing, schedules, metrics or scenario inputs. The playback clock starts at t=0 and is bounded by the assigned-trip makespan; show no animation for a zero-duration/empty plan, but display its correct terminal progress. Do not autoplay. Provide play/pause, restart to t=0 (paused), seek across the entire interval, and selectable simulation speed (e.g. 1, 10, 60 and 300 simulated seconds per real second). Show elapsed simulated time and assigned-trip makespan. Respect reduced-motion preference, allow pause/seek via keyboard, and show text equivalents for marker states.

Derive outbound and return leg time intervals from the existing schedule and per-leg distance / vehicle average speed. Compute a vehicle's state at arbitrary time t (at depot/idle, outbound, arriving/delivering, returning, finished), current trip, position and delivered quantities from this plan; no new solver. Cargo counts as delivered at outbound arrival, exactly once per trip, with zero handling time in MVP. At exact boundaries use consistent half-open intervals and inclusive arrival events; handle coincident departures/arrivals, zero-length legs, empty routes and zero-duration trips without NaN or division by zero. Before first and after last assignment, a vehicle is at the depot; idle vehicles may share a depot marker visually. Show assigned versus unmet demand; reaching makespan does not imply all demand was met.

Use returned route geometry for road legs. Precompute cumulative segment distances, then interpolate along the polyline by fraction of scheduled leg time (not by vertex index); preserve geometry direction and endpoint order. Use the existing straight-line geometry for hypothetical estimates with persistent estimate styling/labels. Never animate an unavailable leg as traversable. If geometry is absent or unusable, flag playback unavailable for that leg rather than silently inventing a road route; keep the plan summary usable. Validate external coordinates as already required. This is a constant-progress approximation along each leg, not actual traffic speed or truck navigability.

Implement a small pure playback evaluator/precomputation module and a UI controller using browser requestAnimationFrame and Leaflet marker.setLatLng. Use frame timestamps, not frame counts, and avoid re-rendering route layers or issuing routing requests during playback or seeking. Reuse markers, bound work by existing plan limits, and precompute route lengths and delivery events rather than scanning individual cargo units every frame. Update text/progress at a modest rate and stop/release the frame loop on pause, completion, stale plan, replacement or teardown. On tab visibility loss pause playback without jumping time. Scenario edits and replanning invalidate old playback, clear or mark stale markers, and require a new valid plan. If tiles fail, keep playback time/status controls and text progress usable. No additional animation library, canvas renderer, media export, schema change or persistent playback state required in MVP.

### 5.4 v0.2 scheduling, handling and priorities (approved 2026-12-02)

Each trip has four ordered, contiguous phases: preparation and loading at the depot, outbound drive, unloading at the site, return drive. The vehicle is available again when the return ends. `settings.loadMinutes` and `settings.unloadMinutes` (0 to 1440) apply once per trip regardless of load; depot loading bays are unlimited. Zero values reproduce v0.1 allocation and times for the same route inputs. Cargo counts as delivered when unloading ends. Report separately: driving hours, handling hours, operating hours (driving plus handling), final delivery (last unload end; none if nothing is delivered) and fleet completion (last return).

Sites and catalogue items have priority 1 (high), 2 (normal, default) or 3 (low). Greedy rule, one trip at a time: (a) next site = best site priority, then best item priority still unallocated there, then site id; (b) candidate loads are filled by item priority, then dominant capacity use, then id; (c) among vehicle types, loads that carry the site's best remaining item level are preferred, then the existing §5.1 order (earliest vehicle return, larger mass, more units, type id). With equal priorities this is the §5.1 order. Priorities order assignment only: no optimality claim and no guarantee that higher-priority deliveries finish first. Capacity, conservation and unallocated reasons are unchanged.

### 5.5 v0.2 analysis and map service levels

All figures derive from scheduled delivery events; no interpolation of quantities. Analysis view: vehicle Gantt of phases, cumulative delivered and remaining demand, per-site progress, first and final delivery, capacity utilisation, filters by vehicle, site and item. Measures are mass, volume, pallet positions, or quantity of one selected item; unlike units are never added into one score. Remaining demand is not shown for a single vehicle.

Map overlay (playback view), discrete site markers only: time to first delivery; time until every requested item has reached a chosen share of its own demand; time to complete; demand fulfilled at playback time (least-delivered item); remaining demand at playback time (item units, or mass when no item is selected); availability of one item. Time legend uses fixed thresholds 1, 2, 4, 8 h. Symbols and text accompany colour. A site with unallocated demand is marked incomplete and has no completion time.

### 5.6 v0.2 saved scenarios, comparison and sensitivity

Up to 20 named scenarios are saved as independent copies in browser storage: save, duplicate, open to edit, delete with confirmation, export, import. Comparison shows requested, delivered and unallocated mass, volume and pallet positions, per site and item units, trips, distance, driving and operating hours, final delivery, fleet completion, vehicle time utilisation (operating / (fleet completion x active vehicles)) and mass utilisation, with absolute differences and percentages where the baseline is non-zero. Differences in routing mode, geography, demand, cargo, fleet, handling, priorities, stored routes and delivered amount are stated.

Comparison and fleet sensitivity (one vehicle type, at most 21 counts) never call a routing service. Road-mode scenarios reuse road distances and no-route answers captured from user-initiated Plans (stored without geometry, with capture date and routing server and profile; ignored if the coordinates, server or profile no longer match; deleted with the entry, never exported, never used to answer a Plan); other legs are labelled straight-line estimates. Both sides of a comparison use one merged set so identical connections have identical distances.

### 5.7 v0.2 data contract and exclusions

Scenario schema version 2 (`docs/schemas/scenario-v2.schema.json`) adds item and site `priority` and the two handling settings. Version 1 input stays accepted: it is validated against the unchanged v1 schema, then migrated with priority 2 and zero handling. Export writes version 2. Browser data written by v0.1 is read and never modified; v0.2 writes under new keys; unreadable values are kept aside.

Two fictional examples are selectable: the small introductory preparedness exercise (default) and the Southeast Finland regional exercise. The original version 1 file of the latter is kept unchanged as a compatibility fixture (`tests/fixtures/southeast-finland-v1.json`). An About dialog with a concise limitations statement stays reachable at all supported widths.

Not in v0.2: multiple depots, finite inventory, multi-echelon distribution, road closures, alternative routing, geographical coverage grids (v0.3), cargo repacking, convoys, optimisation solvers, backend or accounts.

### 5.8 v0.3 road network and disruptions (owner request, 2026-12-10)

- **Routing modes** stay `estimate` (straight lines) and `road`. Road mode uses the built-in passenger-car graph of Southeast Finland ([ROAD_DATA.md](ROAD_DATA.md)) in a Web Worker, on every host, without requests or keys. Only a scenario reaching outside that area, with no road closures, served from localhost, uses the external OSRM server of §5.2 with consent. This replaces the 2026-12-03 amendment's estimate fallback on public hosts.
- Routes are the shortest car routes by distance. This is not truck routing. An unreachable place is reported unavailable and its cargo unallocated. A straight line replaces "no route" only if the user asks and nothing road-related is closed. If the road data cannot be loaded, planning fails.
- **Closures** (optional `closures`, at most 50, in schema version 2; application 0.2 rejects files that contain them): a road closure cuts the road section nearest a point, and same-named carriageways beside it, in road mode only; a site closure makes a site's demand unallocated in every mode.
- A plan made with road closures shows the routes the closures changed. Comparison shows the current scenario with and without its closures: unmet demand, distance, times, utilisation and per-site delivery times, on identical other inputs.
- Accessibility view: road mode colours roads by one-way driving time from the depot at a chosen vehicle speed (§5.5 thresholds) and marks unreachable and closure-lengthened roads; estimate mode shows distance rings labelled as estimates. Independent hypothetical queries, not simultaneous promises.
- A guided case study applies fictional bridge closures to the Southeast Finland example, which now defaults to road mode.
- Deferred: multi-stop trips, a configurable routing server, drawn avoid polygons, manual waypoints, time-dependent closures, road data for other regions.

### 5.9 v0.4 road speeds, travel time and road conditions (owner brief, 2026-12-11)

- **Road data format 2.** Each edge carries a speed in km/h: OSM `maxspeed` where usable, otherwise a default for its `highway` class from the one table in `tools/build_road_graph.py` (documented in [ROAD_DATA.md](ROAD_DATA.md), which also reports the share of road length that used a default). Road segments with different speeds are never merged.
- **Travel time.** On the built-in network a leg is the quickest route, not the shortest. Edge time = length ÷ (min(road speed, vehicle maximum speed) × condition factor). Closures remove roads and conditions only slow them, so neither can make a leg faster. A vehicle type has `maxSpeedKmh` (5 to 140), used on the built-in network only; `averageSpeedKmh` is kept for straight-line estimates and the external OSRM server, where time is distance ÷ average speed. Files of schema versions 1 and 2 are migrated with `maxSpeedKmh` = 80, an assumption stated in the vehicle editor and the changelog.
- **Legs depend on the vehicle.** Legs are keyed by origin (the depot), destination site and vehicle maximum speed, and are calculated once per distinct speed among the vehicle types. Straight-line and OSRM legs do not depend on speed and are resolved once.
- **Road conditions** (`conditions`, at most 50, schema version 3): `damaged` and `congested`, each with a speed factor from 0.05 to 1 and a direction, given as the compass heading of the one affected direction of travel, or `null` for both. Starting factors are damaged 0.3 and congested 0.4. They are assumptions for exercises, labelled as such in the interface, and editable per condition. A condition covers the whole road section between two junctions (and same-named carriageways beside it, like a closure); a one-direction condition affects, on each section, the direction whose heading is within 90° of its own, so on a dual carriageway only the carriageway going that way. A one-way road offers only its own direction, and a condition pointing against it has no effect. Where several conditions reach the same direction, the lowest factor applies. Conditions act in road network routing only and are ignored (with a note) by straight-line estimates.
- **Interface.** Click a road to choose the direction (both, either direction of a two-way road, or the own direction of a one-way road) with the kind and factor set in the tool; the tool stays on for the next click until it is switched off or Esc is pressed. Conditions are drawn with a pattern per kind (dashed or dotted) as well as colour, with arrows for the direction.
- **Comparison and views.** Comparison shows the open network against the scenario with its closures and conditions, on identical other inputs. The accessibility view shows one-way driving time from the depot for a chosen vehicle (its maximum speed) with conditions applied. Playback follows the planned phases and therefore the new travel times.
- **Browser storage.** Schema 3 data is written under new keys (`reliefflow.scenario.v3`, `reliefflow.library.v2`); the keys of earlier versions are read once for migration and never modified.
- Not changed: planning heuristic, handling times, priorities. Not modelled: turn restrictions, weight limits, conditional or seasonal speeds, time-varying conditions, traffic.

### 5.10 v0.5 service measures (approved 2026-12-11)

Three measures describe how well a plan serves demand over a horizon H (hours, user-set, 1 to 720, default 24). All demand is known at t=0. A unit is delivered when its trip finishes unloading (the unload phase end). H is a view setting kept in the application, not in the scenario file.

- **Waiting proxy** = sum over requested units of min(delivery time, H); an undelivered unit counts H. Unit "unit-hours". Shown per priority and in total. It is a simple indicator, not a deprivation cost or a measure of harm.
- **Time to 90 %** = the earliest delivery time within H at which at least 90 % of the requested units have been delivered, or "not reached within H". Reported for all units and for priority 1 alone.
- **Worst-served site** = the site (among those with demand) with the lowest delivered share at H, then the latest last delivery within H, then the lowest site id.

The three are shown separately; there is no combined score and no weights. They appear in the results panel, the analysis view, the comparison and the fleet sensitivity table. A comparison states when the two scenarios request different amounts.

Priority of a unit: the more urgent (lower number) of its site's and its cargo item's priority. Decision recorded here because the brief did not define it.

Acceptance: hand-calculated fixtures match all three (tests/unit/measures.test.ts); with every vehicle removed the proxy equals requested units x H and the times are "not reached"; the same inputs give identical values; the measures change nothing in the plan.

### 5.11 v0.6 hubs and resupply (owner brief, 2026-12-11)

- A hub has a name, location and stock per catalogue item (whole units). The main depot is unlimited. Vehicle types have an optional `home` (hub id; absent = depot) and optional `maxDriveHours`: the longest one-way drive on current road conditions.
- A site is served from the eligible source with stock; **the source is the one with the shortest one-way travel time** (assumption; it ignores queueing, vehicle size and the load already assigned). Ties and the vehicle choice then follow the v0.2 rules. A source is eligible when a vehicle type based there can reach the site within its limit.
- A transfer moves `quantity` of one item from the depot to a hub on vehicles based at the depot; two levels only. A load at a hub cannot start before enough stock has been unloaded there. A transfer is not final delivery.
- Unmet reasons: no stock, no road route, beyond the drive-time limit, no vehicle with capacity.
- Invariants checked after planning: stock never negative; per item, source + in transit + hubs + delivered is constant; every vehicle returns to its home. A scenario without hubs plans exactly as in v0.5.

### 5.12 v0.6.1 source allocation policies (owner brief, 2026-12-11)

Scenario schema 5 adds `settings.allocationPolicy`. Absent means `shortest-time`, the v0.6 rule, which stays the default so every earlier scenario plans exactly as before (golden tests). A policy decides which source (depot or hub) and which vehicle serve the site chosen by priority. Candidates already respect stock (ledger of arrivals and withdrawals), vehicle capacity, drive-time limits and vehicle availability (the earliest-free instance of each type), so no policy can reserve stock or vehicle time twice; `checkInvariants` still verifies every plan.

| Policy | Ranking (lower is better) |
|---|---|
| `shortest-time` | One-way drive of the source; ties by source id, then the usual load preference |
| `shortest-feasible` | As above, restricted to sources whose stock covers the whole remaining demand when any does |
| `earliest-delivery` | Loading + one-way drive + unloading from time 0, ignoring queues and existing assignments |
| `earliest-completion` | Time the vehicle is back, using its availability, stock timing, loading, both drives and unloading |
| `capacity-aware` | Return time divided by kg carried |
| `priority-weighted` | Return time divided by kg^a, a = 0, 0.5, 1 for site priority 1, 2, 3 |
| `load-balanced` | Mean time the source's vehicles are busy until, plus the one-way drive |

Except for the first three policies, candidates carrying the site's most urgent item rank first, as in v0.6. Each delivery trip records the policy, the chosen source, a reason and up to six rejected alternatives with reasons (`Trip.allocation`; plans are not persisted). Transfers use the baseline. All policies are greedy heuristics without an optimality guarantee.

Acceptance: the Southeast Finland hub experiment (same demand, 28 vehicles, road conditions; no hubs, hubs with shortest-time, hubs with earliest-completion) is computed on demand, never stored (`application/experiment.ts`, Comparison view).

### 5.13 v0.7 multi-stop delivery rounds (owner brief, 2026-12-11)

`settings.routing = {strategy, maxStops, maxRoundHours?, maxRoundKm?, improve}`. Absent or `single` keeps every earlier plan identical (golden tests). With another strategy a vehicle loads once at its source, serves up to `maxStops` sites in order and returns after the last one. A round is stored as a chain of trips, one per stop, sharing `Trip.round = {id, index, count, fromId, onboard}`; `onboard` is the cargo still on the vehicle when it leaves `fromId`, so capacity, conservation and unload amounts are checked at every stop (`checkInvariants`, `checkRounds`). Hub stock for the whole round is withdrawn when the round starts. A stop may receive a partial delivery; the remainder is served by a later trip or round.

| Strategy | Construction |
|---|---|
| `single` | One site per trip (baseline) |
| `nearest-neighbour` | Add the feasible unserved site nearest to the last stop |
| `savings` | Clarke-Wright savings merge of single-stop routes |
| `cheapest-insertion` | Insert the site where it adds the least driving time |
| `priority-insertion` | As above with the added time weighted 0.5, 1, 2 for priority 1, 2, 3 |

Limits per round: stops, hours, kilometres, vehicle capacity, hub drive limit; a site appears once per round. Optional local search (`improve`) applies 2-opt, relocate, exchange and inter-round relocate/exchange (same source only) to the routes, replans the schedule and keeps the result only if the final delivery is not later and driving time is lower; otherwise it is discarded and reported. Costs are road-network travel times between sites (one-to-many routing per origin).

Relation to the literature: a single-source round is a capacitated VRP (CVRP); several vehicle types with different capacities make it a heterogeneous fleet VRP (HFVRP); hubs and the depot as sources make it multi-depot (MDVRP); partial deliveries over several rounds correspond to a split-delivery VRP (SDVRP). ReliefFlow solves these with greedy construction and local search. **No solution is claimed optimal.** `domain/vrp.ts` holds exact reference solvers for tiny instances only (Held-Karp up to 12 stops; exhaustive CVRP up to 10 customers), used in tests to measure the heuristic gap (seeded random instances: savings 1.2 % mean gap, 0.34 % after local search).

Acceptance: the rounds experiment (Comparison view, computed on demand) plans Southeast Finland with single stops and four strategies on the full and a quarter fleet. Multi-stop is not always better: see CHANGELOG v0.7.0.

### 5.14 v0.8 stochastic disruption and resilience (owner brief, 2026-12-11)

Scenario schema 5 gains an optional `uncertainty` block (`Uncertainty`): two seeds, a number of realizations (1 to 500) and any of the disruption models below. The block does not change any plan, so it never makes a plan stale. A simulation plans the same scenario once undisturbed (the baseline) and once per realization, on the built-in road network only (road mode, inside the data area), and reports the outcomes.

**Randomness.** Every draw is a pure function of (seed, realization index, name of the thing drawn), computed by a keyed hash (`keyedUniform`, `keyedNormal`); there is no generator state. Consequences, each covered by a test: the result is the same for any number of workers and any order of evaluation; the same seeds repeat a run exactly; two configurations that contain the same link, vehicle or leg meet the same draw (matched realizations); a configuration with more vehicles of a type meets the same failures for the vehicles both have. The **simulation seed** selects the realizations. The **scenario seed** fixes structure that exists before any realization: where generated zones are centred. Changing it moves the zones; changing the simulation seed does not.

| Model | Draw | Effect |
|---|---|---|
| Independent road failures | Per candidate link (one road section per `sectionKm` along the routes of every origin to every site, plus every bridge, carriageways within 300 m merged) | Closes the link; same-named parallel carriageways close with it |
| Named critical links | Per link, own probability | Closes the link |
| Correlated zones (circles) | One draw per zone; if hit, each candidate link inside the radius with probability `share` | Closes it, or slows it to `factor` of normal speed |
| Region-wide speed reduction | One draw; factor uniform in a range | All driving times divided by the factor |
| Travel-time variation | Per leg, lognormal, mean 1 | Multiplies the leg's driving time; distances unchanged |
| Handling variation | One lognormal factor per realization, mean 1 | Multiplies loading and unloading minutes |
| Demand variation | Per demand line, lognormal, mean 1 | Rounded to whole units |
| Vehicle unavailability | Per vehicle | Removed from the fleet |
| Hub inventory loss | Per hub | Stock multiplied by `1 - loss` |
| Facility unavailability | Per site, per hub | A site closure (reason shown in results); a hub empties, its based vehicles and incoming transfers are removed |

Each disruption unit is drawn once per realization and holds for the whole plan. Zones are circles around route sections; arbitrary polygons are not implemented.

**Failed realizations.** A realization whose plan cannot be made is listed with its error and counts as no service (nothing delivered, every unit waits the whole horizon, time to 90 % not reached) in every statistic. None is dropped.

**Measures per realization:** final delivery time, time to 90 % (all units and priority 1), waiting proxy, undelivered units within the horizon, worst-served site share, per-site delivered share. **Over realizations:** mean, standard deviation of the existing values, median, 90th and 95th percentile (nearest rank), worst case, mean of the worst 5 % (CVaR 95), probability that 90 % is delivered within the horizon (all units, priority 1), probability that everything is, expected undelivered units, per-site probability of full service and of no delivery. A time that was not reached is a censored value, ranked above every number; a quantile that falls in the censored part is reported as "not reached". The association table ("what went with the worst outcomes") compares mean waiting proxy with and without an event in the sample; it is not a causal estimate.

**Matched comparison** (`simulateMatched`): two configurations on identical disruptions, with the mean paired difference, a normal-approximation 95 % interval and the count of realizations where B is better, equal or worse.

**Critical links** (`criticalLinks`): every candidate link is closed alone and screened by the change in the best driving time from the origins to each site (fastest active vehicle; sites with no road route left are "cut off"); the worst few (default 8, by units cut off, then unit-hours of delay) are then planned in full with only that closure. Screening is a proxy and says nothing about the schedule; the full plans are the evidence.

**Execution.** Work is split into small tasks run by a pool of Web Workers (at most four, one core left for the page), each holding the road graph. Results are collected by realization index. Progress is reported per realization; cancelling terminates the workers that are running a task and discards that run. Limits: 500 realizations, 400 candidate links, 20 named links, 10 zones. Cost on the Southeast Finland exercise: about 0.5 s (depot only) to 1.5 s (hubs) per realization in one thread (see CHANGELOG).

### 5.15 v0.9 network optimization (owner brief, 2026-12-16)

Research question: how should hubs, inventories, vehicles and distribution policies be configured to maintain essential service under uncertain demand and transport-network disruption?

- **Inputs** (`design`, optional, schema 5): candidate facilities (location, existing, suitable, cost, storage), vehicle costs, facility/transport/inventory budgets, service requirements (coverage time, longest drive, required covered share), hub count limits, regional minimum shares. Costs and storage are illustrative; locations come from the map.
- **Methods:** facility location (p-median, p-center, maximal covering, priority-weighted, cheapest covering; exhaustive enumeration when small, otherwise greedy, swap and seeded restarts), fleet allocation with the vehicle total preserved, inventory pre-positioning with finite stock. Every result is labelled exact or heuristic. Missing road routes make a site unserved; straight lines never stand in for roads.
- **Two stages:** cheap approximations propose; the full planner ranks the shortlist. Candidates can be edited, saved, opened in the planning workspace and are explained against the baseline.
- **Vehicle ids:** generated configurations name vehicle types `<type>-at-<hub>`; random vehicle outages are drawn per original type, so avoid user fleet ids that contain `-at-`.
- **Inventory:** with `depotStock` the depot holds a finite ledger and stock can be pre-positioned. Without it the depot is unlimited and the tool does not present redistribution as inventory optimization.

### 5.16 v0.9.1 robust design

- Matched Monte Carlo evaluation of configurations (keyed randomness, same disruptions for every configuration, worker-count independent, failed plans kept).
- Objectives: expected share, probability of meeting a target, time to 90 %, priority share, worst site, waiting proxy, tail time, cost, tail and CVaR of unmet units. The waiting proxy is not a measure of harm.
- A finite sample is not proof of robust optimality; Pareto charts show the evaluated non-dominated set only.

### 5.17 v1.0 international case studies and gallery

- Regional road packages (SPEC 6, docs/ROAD_DATA.md): Southeast Finland, central Nepal, Beira corridor; ODbL with attribution; no routing request leaves the browser.
- Gallery of three case studies and two introductory variants with launch, guided experiment, download and document link. Real geography (towns at approximate positions, OpenStreetMap roads) is distinguished from invented damage, demand, fleet, cost and storage figures.
- Experiments are scripts with recorded seeds and engine versions; documents state which hypotheses the runs supported and which they did not.

## 6. Architecture and technology

TypeScript strict, vanilla HTML/CSS, Vite, Leaflet, npm, Vitest, JSON Schema validation (Ajv or a single small equivalent with schema as source of truth), ESLint, optional limited Playwright browser tests. No framework, store library, backend, Docker, WASM or solver in MVP. Current supported Node LTS compatible with chosen packages; commit package-lock.json and document exact major/minimum. Use relative/base-aware asset URLs including example JSON and Leaflet markers; test under repository path. No inline secret or CDN script dependency required. Domain has no DOM, browser storage, Leaflet, clock, fetch or global state dependencies; pass route data and inputs explicitly. Application orchestrates; infrastructure handles networking and persistence; UI renders and collects events. Pure algorithms are candidates for eventual Rust/WASM port, but no interop abstraction until warranted.

```
reliefflow/
  AGENTS.md CLAUDE.md README.md REQUIREMENTS.md ARCHITECTURE.md
  ROADMAP.md REVIEW.md AUDIT.md CHANGELOG.md LICENSE
  docs/SPEC.md docs/schemas/scenario.schema.json docs/REFERENCES.md
  public/examples/intro-preparedness.json
  src/main.ts
  src/domain/{model,validation,load-planner,scheduler,metrics,playback}.ts
  src/application/planner.ts
  src/infrastructure/{routing,persistence}.ts
  src/ui/{map,scenario-editor,results,playback-controller}.ts
  src/styles.css
  tests/{unit,integration,e2e,fixtures}/
  .vscode/ .github/workflows/
  index.html package.json package-lock.json tsconfig.json vite.config.ts
```

This layout is illustrative, not a requirement to create empty files or premature classes. One short ADR only for an unresolved consequential choice. Keep root docs short and avoid duplicate sources of truth.

## 7. Incremental acceptance gates

MVP implementation slices and runnable checkpoints. MVP exit: R-01 through R-15 verified, npm ci and npm run check (typecheck, lint, test, build) pass, browser smoke scenario from editing to import/export passes with fake routing, deployed subpath verified or actual deployment pending user approval explicitly documented. No external service called by CI. Manual public-provider smoke test is optional and only light, consented use. Never claim a test or deployment ran without evidence.

Priorities changed on 2026-12-11: [ROADMAP.md](../ROADMAP.md) sets the content and order from v0.4 on. The v0.4 and v0.5 gates below are superseded and kept for their detail.

### v0.2 | logistics scheduling and analysis

Scope: §5.4 to §5.7. Acceptance: v1 files import and plan; zero handling preserves baseline planning; phases appear in schedule and playback; no overlapping trips; conservation and capacity hold; deterministic; priorities follow §5.4; duplication does not mutate its source; differences are arithmetically correct; sensitivity makes no routing requests; progress and overlays follow recorded events in both seek directions; unmet demand never shows as complete; works under `/reliefflow/` in light, dark and system themes.

### v0.3 | disruptions and multi-stop

Draw blocked connections/avoid polygons, identify intersecting returned route geometry, mark affected routes unavailable, and support manually supplied alternative waypoints with post-route validation. Never claim public OSRM graph was modified; alternative only valid against the represented exclusions if checked geometry avoids them. No straight-line fallback treated as safe detour. Optional nearby multi-site trips using a documented bounded heuristic with exact delivery manifest and capacity conservation at every stop. Acceptance: blocked synthetic route flagged, valid checked alternative displayed, no verified alternative explicitly unresolved; multi-stop fixture conserves cargo and accounts for every directed leg, including return. No automatic arbitrary exclusion support unless provider explicitly supports it.

### v0.4 | expanded logistics

Multiple depots, optional finite inventory (unlimited default), vehicle/depot assignment, user-selectable objectives (trips, distance, completion time) via explained heuristics, and convoy operation distinct from independent parallel schedules. Convoy moves with slowest speed, synchronized departure/return and individual capacity constraints; no convoy optimisation claim. Introduce schema migration from v1 and regression fixtures. Acceptance: inventory never negative and shortages explicit, depot assignment correct, objectives produce reproducible fixtures, convoy schedule honours synchronization and capacity, v1 imports preserve data.

### v0.5 | sharing and usability

Printable per-vehicle load sheets with assumptions and provenance; English/Finnish UI toggle, divisible cargo with explicitly modelled unit precision (new schema version if required), accessibility and tablet/performance improvements. Acceptance: print preview legible without map, language switch preserves scenario and covers all UI labels; fractional demand conservation tested; old imports migrate without silent loss.

Animation video/GIF export is not a committed roadmap requirement; MVP playback is interactive in the browser. Time windows, regulatory driver limits and fuel estimates are not committed roadmap requirements. No work on them unless requested. Roadmap stages may be reprioritised by the user after MVP.

## 8. Reference register

Consult and date-check these official resources before use/release: https://operations.osmfoundation.org/policies/tiles/ ; https://github.com/Project-OSRM/osrm-backend/wiki/Demo-server ; https://github.com/Project-OSRM/osrm-backend/wiki/Api-usage-policy ; https://project-osrm.org/docs/ ; https://vite.dev/guide/static-deploy ; https://leafletjs.com/reference.html ; https://cli.github.com/manual/gh_repo_create ; https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages . Record selected endpoint and applicable provider policy in docs/REFERENCES.md. These sources govern service usage; they do not validate operational logistics assumptions.
