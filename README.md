# ReliefFlow

**Live preview:** https://petukkas.github.io/reliefflow/

ReliefFlow is an independent, public, experimental humanitarian logistics planning and analysis application, source-available for noncommercial use (see [Licence](#licence)). Edit a depot, delivery sites, cargo and fleet; close roads and see what changes; press **Plan**; inspect loads, trips, times and utilisation; play the plan back on a map; analyse delivery performance and compare alternatives. All example scenarios are fictional.

## Direction

ReliefFlow is being developed as a portfolio piece in humanitarian logistics, around one question: **which hub and fleet setup keeps essential demand served when roads fail?** Road closures, travel-time routing and damaged or congested roads work today. Service measures and stocked hubs are planned and not yet built: see [ROADMAP.md](ROADMAP.md).

> **Limitations.** The models and the fictional scenarios are not operationally validated. See [Known limitations](#known-limitations).

Spec: [docs/SPEC.md](docs/SPEC.md) · Requirement status: [REQUIREMENTS.md](REQUIREMENTS.md) · Architecture: [ARCHITECTURE.md](ARCHITECTURE.md) · Provider terms: [docs/REFERENCES.md](docs/REFERENCES.md) · Changes: [CHANGELOG.md](CHANGELOG.md)

**Try the disruption case study:** open the app, choose **Network → Start case study**. It plans a fictional winter-outage preparedness run on real roads, closes bridges on the Kymijoki river and compares the result with the open network.

![Road network plan with two closed bridges, drive times and the case study card](docs/images/road-network.png)

![Disruption impact: the open network against the closures](docs/images/disruption.png)

![Analysis view: vehicle timeline of loading, driving, unloading and return](docs/images/analysis.png)

## Using it

1. Open the app; a small fictional preparedness exercise is loaded. **Planning → Scenario → Example scenarios** also offers the larger Southeast Finland regional exercise (20 sites, 10 cargo items, 28 vehicles). Its original version 1 file is kept as a compatibility fixture at [tests/fixtures/southeast-finland-v1.json](tests/fixtures/southeast-finland-v1.json).
2. **Planning:** edit sites (with priority), cargo (with priority), fleet and loading/unloading minutes, then press **Plan**. Editing afterwards marks the plan out of date. Invalid values are refused with a message.
3. **Playback:** play, pause and seek; choose a map overlay (time to first delivery, to a share of demand or to completion; fulfilled or remaining demand; availability of one item).
4. **Analysis:** vehicle timeline, delivered and remaining over time, site progress and utilisation, filtered by vehicle, site or item.
5. **Comparison:** save the scenario, duplicate it, open the copy, change it and save; pick a baseline and a comparison. Fleet sensitivity replans a range of vehicle counts. None of this sends routing requests. Saved scenarios keep their closures.
6. Export or import a scenario as JSON. An export holds inputs only, never stored road distances. Choose a light, dark or system theme. **About** in the toolbar states the limits of the tool.

### How priorities work

Trips are assigned one at a time. The next site is the one with the highest site priority, then the most urgent cargo still waiting there. Higher-priority items are loaded first, and a vehicle that can carry them is preferred. With everything at normal priority the order is by site id, as in 0.1. Priorities do not guarantee that high-priority deliveries finish first.

### Routing modes

- **Straight-line estimate:** dashed lines, labelled "estimate (straight line)". Not roads. The only network traffic is OpenStreetMap map tiles.
- **Road network:** a passenger-car road graph of Southeast Finland built from OpenStreetMap, searched in your browser. No key, account or routing request. Routes are the **fastest by travel time**: each road has a speed (from OpenStreetMap or an assumed default for its class, 60.8 % of the length) and each vehicle a maximum speed. A place with no road within 2 km, or cut off by closures, is reported unreachable; nothing is silently replaced by a straight line. Provenance and rebuild: [docs/ROAD_DATA.md](docs/ROAD_DATA.md).
- **Outside that area:** the public site reports places as unreachable by road. Only when you serve the app from your own machine (`localhost`) can a scenario without road closures use the public OSRM demo server, after you confirm that coordinates are sent. It is never used from the public site ([references](docs/REFERENCES.md)).

### Closures and accessibility

In the **Network** tab, close a road by clicking it (or by coordinates), close the connection to a site, or mark roads as **damaged** or **congested** (a speed factor, in both directions or one). Vehicle maximum speed is set in the Fleet tab; older files get 80 km/h, an assumption. Press **Plan** to recalculate. Results lists the routes that changed; **Comparison** shows the open network against your closures. The accessibility view colours roads by driving time from the depot; in estimate mode it shows straight-line rings instead.

## Run locally (Node 20+)

```
npm ci
npm run dev        # http://127.0.0.1:5173/
npm run check      # typecheck + lint + unit tests + production build
npm run build && npm run e2e   # browser smoke test (needs Edge or Chrome; mocked network; serves dist under /reliefflow/)
```

On Windows run npm from PowerShell or the VS Code tasks; a lowercase drive letter such as `d:` in some shells breaks Vitest.

## Privacy

The road data is a static file from the same site; routing happens in your browser. Data stays in your browser (localStorage keys `reliefflow.*`, including saved scenarios and their road distances) unless you export it. No backend, account or analytics. Map tiles come from openstreetmap.org. Coordinates are sent to a routing server only in the localhost case above.

## Network optimization (v0.9)

The Optimization view proposes hub sets, vehicle homes and stock positions with fast approximations, ranks them with the full planner and, on request, under matched random disruptions. Methods are heuristics unless a result is labelled exact; costs and storage limits are illustrative; a ranking over a finite sample is not proof of robust optimality; the waiting proxy is not a measure of harm. Bundled road graphs cover Southeast Finland, central Nepal and the Beira corridor (OpenStreetMap, ODbL).

## Disruption simulation (v0.8)

The **Resilience** view plans a scenario undisturbed and under many seeded random disruptions (road and bridge failures, correlated zones, slowdowns, vehicle, hub and demand changes) in Web Workers, and reports distributions, probabilities of timely service, sites at risk and critical links. Two configurations can be compared on identical disruptions. On the Southeast Finland exercise (100 realizations) hubs with earliest-completion allocation finished a median 1.8 h earlier than depot only, while hubs with the shortest-travel-time rule were worse in every realization. Results describe the model you set up, not a forecast.

## Delivery rounds (v0.7)

A vehicle can serve several sites in one round (**Fleet → Delivery rounds**: nearest-neighbour, Clarke-Wright savings, cheapest or priority-aware insertion, optional local search), with the load on board shown after every stop. These are heuristics; none is claimed optimal (SPEC 5.13). On the Southeast Finland exercise multi-stop rounds reduce driving by up to 5 % but, with the full fleet, finish 1.9 to 3.4 h later than single-stop trips; with a quarter fleet savings rounds finish 1.1 h earlier. One fictional scenario.

## Hubs and source allocation (v0.6, v0.6.1)

Hubs hold stock; vehicle types can be based at a hub and limited to a one-way drive time; trucks can resupply hubs from the depot. Which source serves a site is a planning parameter (**Fleet → Source allocation**): the v0.6 shortest-travel-time rule is kept as a reproducible baseline next to six alternatives (SPEC 5.12), and every trip explains why its source won. The **Comparison → Guided experiment** plans the Southeast Finland exercise without hubs, with hubs and the baseline rule, and with hubs and earliest completion, on the same demand, 28 vehicles and roads. In this build: 13.7 h, 33.3 h and 12.2 h to final delivery. The same hubs hurt or help depending on the allocation rule: network configuration and allocation policy have to be evaluated together. One fictional scenario, not a general result.

## Known limitations

- This is **not heavy-vehicle routing**. The road data has no weight, height or width limits or turn restrictions, and no residential or service roads. Car routes do not prove access for trucks or over bridges.
- Road closures are manual assumptions, not live information. A closure cuts the whole road section between two junctions; a click at an overpass may pick the crossing road, so check the highlighted line.
- Road data covers Southeast Finland only and is a dated snapshot.
- Driving time is distance divided by your entered average speed; no breaks or traffic. Loading and unloading are flat per-trip times, with unlimited loading bays.
- Capacity is aggregate mass, volume and pallet positions, not proof of physical fit.
- One depot with unlimited stock. One site per round trip: no multi-stop trips. No configurable routing server.
- At about 1024 px width the playback slider in the Planning view is short; the Playback view has a wide one.
- The 3.8 MB road file (1.3 MB compressed) is downloaded on first road use. Not measured on mobile devices.
- Map overlay labels can overlap where sites are close; the playback view lists the same values in a table.
- The timeline draws at most 500 trips at once; filter to see others.
- The heuristic is greedy and deterministic, not optimal.
- Plan results can differ between presses in road mode: cached legs do not count towards the 20-request budget, so a plan may use more road legs after an earlier one filled the session cache. Accepted by design.
- Coincident zero-duration trips on one vehicle show only the first state at that instant during playback; counts are correct.
- The public OSRM demo server has no availability guarantee, and its published terms are not fully certain (see references).
- Tested in Chromium-based browsers only, with no touch devices. Accessibility was checked with an automated audit (axe-core) and visual review, not by assistive-technology users.

## Deployment

`.github/workflows/ci.yml` runs the checks on pull requests and, on `main`, builds and deploys `dist` to GitHub Pages. The build uses relative asset paths so it works under the `/reliefflow/` repository path.

## Licence

Starting with version 0.2.0, ReliefFlow is **source-available** under the [PolyForm Noncommercial License 1.0.0](LICENSE). It is not open-source software: use, changes and distribution are permitted for noncommercial purposes as that licence defines them, and it grants no rights for commercial purposes. Copyright © 2026 Petri Suurnäkki; see [NOTICE](NOTICE).

Version 0.1.0, and development revisions published before this change, carried a provisional MIT licence file. Rights already granted for those copies are not revoked.

Third-party components keep their own licences: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Map data © OpenStreetMap contributors. The road graph in `public/data/` is offered under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/), not under the PolyForm licence.
