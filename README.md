# ReliefFlow

**Live preview:** https://petukkas.github.io/reliefflow/

ReliefFlow is an independent, public, civilian humanitarian logistics playground, source-available for noncommercial use (see [Licence](#licence)). Edit a depot, delivery sites, cargo and fleet; press **Plan**; inspect loads, trips, times and utilisation; play the plan back on a map; analyse delivery performance and compare alternatives. All example data is fictional.

> **Preliminary planning and education tool only.** ReliefFlow is not a validated operational routing, dispatch or load-planning system. It does not do heavy-vehicle routing, navigation or safety-critical planning. Do not use its output for real-world operational decisions.

Spec: [docs/SPEC.md](docs/SPEC.md) · Requirement status: [REQUIREMENTS.md](REQUIREMENTS.md) · Architecture: [ARCHITECTURE.md](ARCHITECTURE.md) · Provider terms: [docs/REFERENCES.md](docs/REFERENCES.md) · Changes: [CHANGELOG.md](CHANGELOG.md)

![ReliefFlow 0.1.0 showing a road plan of the small example](docs/screenshot.png)

New in 0.2, shown with the Southeast Finland example (map tiles omitted):

![Analysis view: vehicle timeline of loading, driving, unloading and return](docs/images/analysis.png)

![Comparison view: the full fleet against a reduced fleet](docs/images/comparison.png)

## Using it

1. Open the app; the small fictional flood exercise is loaded. **Planning → Scenario → Example scenarios** also offers the larger Southeast Finland regional exercise (10 sites, 10 cargo items, 16 vehicles). Its original version 1 file is kept at [public/examples/reliefflow-southeast-finland-exercise.json](public/examples/reliefflow-southeast-finland-exercise.json).
2. **Planning:** edit sites (with priority), cargo (with priority), fleet and loading/unloading minutes, then press **Plan**. Editing afterwards marks the plan out of date. Invalid values are refused with a message.
3. **Playback:** play, pause and seek; choose a map overlay (time to first delivery, to a share of demand or to completion; fulfilled or remaining demand; availability of one item).
4. **Analysis:** vehicle timeline, delivered and remaining over time, site progress and utilisation, filtered by vehicle, site or item.
5. **Comparison:** save the scenario, duplicate it, open the copy, change it and save; pick a baseline and a comparison. Fleet sensitivity replans a range of vehicle counts. None of this sends routing requests.
6. Export or import a scenario as JSON. An export holds inputs only, never stored road distances. Choose a light, dark or system theme. **Education only** in the toolbar states the limits of the tool.

### How priorities work

Trips are assigned one at a time. The next site is the one with the highest site priority, then the most urgent cargo still waiting there. Higher-priority items are loaded first, and a vehicle that can carry them is preferred. With everything at normal priority the order is by site id, as in 0.1. Priorities do not guarantee that high-priority deliveries finish first.

### Routing modes

- **Estimate only (default):** straight-line distances, drawn as dashed lines and labelled "estimate (straight line)" in the results. They are not roads and cannot be navigated. The only network traffic is OpenStreetMap map tiles.
- **Road (local use only):** live road routing is **disabled on the public site** and on any other host, because permission to use the public routing server from a website is unresolved (see [references](docs/REFERENCES.md)). There, a road-mode scenario is planned with labelled estimates. When the app is served from your own machine (`localhost`), then after an explicit confirmation each session, depot and site coordinates are sent to the public OSRM demo server (`router.project-osrm.org`, car profile). Requests are serial, at least 1 s apart, at most 20 per Plan, with a timeout, a session cache, and a stop on rate limiting or repeated failure; remaining legs fall back to labelled estimates. If the service reports no route, the leg is shown as unavailable unless you choose hypothetical straight lines. Please use it lightly and follow the [provider terms](docs/REFERENCES.md).

## Run locally (Node 20+)

```
npm ci
npm run dev        # http://127.0.0.1:5173/
npm run check      # typecheck + lint + unit tests + production build
npm run build && npm run e2e   # browser smoke test (needs Edge or Chrome; mocked network; serves dist under /reliefflow/)
```

On Windows run npm from PowerShell or the VS Code tasks; a lowercase drive letter such as `d:` in some shells breaks Vitest.

## Privacy

Data stays in your browser (localStorage keys `reliefflow.*`, including saved scenarios and their road distances) unless you export it. No backend, account or analytics. Map tiles come from openstreetmap.org; road mode sends coordinates to OSRM as described above.

## Known limitations

- OSRM car routes do not prove access for trucks, bridges or flooded roads. Driving time is distance divided by your entered average speed; no breaks or traffic. Loading and unloading are flat per-trip times, with unlimited loading bays.
- Capacity is aggregate mass, volume and pallet positions, not proof of physical fit.
- One depot with unlimited stock. No road closures, multi-stop trips or coverage grids.
- Live road routing is not available on the public site.
- At about 1024 px width the playback slider in the Planning view is short; the Playback view has a wide one.
- Comparison of road-mode scenarios uses stored road distances; connections never planned in road mode are straight-line estimates and are flagged.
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

Third-party components keep their own licences: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Map data © OpenStreetMap contributors.
