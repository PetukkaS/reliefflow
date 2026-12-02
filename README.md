# ReliefFlow

**Live preview:** https://petukkas.github.io/reliefflow/

ReliefFlow is an independent, public, civilian humanitarian logistics playground. Edit a depot, delivery sites, cargo and fleet; press **Plan**; inspect loads, trips, times and utilisation; play the plan back on a map. All example data is fictional.

> **Preliminary planning and education tool only.** ReliefFlow is not a validated operational routing, dispatch or load-planning system. It does not do heavy-vehicle routing, navigation or safety-critical planning. Do not use its output for real-world operational decisions.

Spec: [docs/SPEC.md](docs/SPEC.md) · Requirement status: [REQUIREMENTS.md](REQUIREMENTS.md) · Architecture: [ARCHITECTURE.md](ARCHITECTURE.md) · Provider terms: [docs/REFERENCES.md](docs/REFERENCES.md) · Changes: [CHANGELOG.md](CHANGELOG.md)

![ReliefFlow showing a road plan of the fictional example](docs/screenshot.png)

## Using it

1. Open the app; the fictional flood-relief example is loaded.
2. Edit sites, cargo and fleet in the left panel (or drag pins on the map). Invalid values are refused with a message.
3. Press **Plan**. Results (trips, loads, times, utilisation, unallocated demand) appear on the right. Editing afterwards marks the plan out of date.
4. Use the playback bar to play, pause, seek and change speed.
5. Export or import the scenario as JSON from the toolbar. Choose a light, dark or system theme.

### Routing modes

- **Estimate only (default):** straight-line distances, drawn as dashed lines and labelled "estimate (straight line)" in the results. They are not roads and cannot be navigated. The only network traffic is OpenStreetMap map tiles.
- **Road (optional):** after an explicit confirmation each session, depot and site coordinates are sent to the public OSRM demo server (`router.project-osrm.org`, car profile). Requests are serial, at least 1 s apart, at most 20 per Plan, with a timeout, a session cache, and a stop on rate limiting or repeated failure; remaining legs fall back to labelled estimates. If the service reports no route, the leg is shown as unavailable unless you choose hypothetical straight lines. Please use it lightly and follow the [provider terms](docs/REFERENCES.md).

## Run locally (Node 20+)

```
npm ci
npm run dev        # http://127.0.0.1:5173/
npm run check      # typecheck + lint + unit tests + production build
npm run build && npm run e2e   # browser smoke test (needs Edge or Chrome; mocked network; serves dist under /reliefflow/)
```

On Windows run npm from PowerShell or the VS Code tasks; a lowercase drive letter such as `d:` in some shells breaks Vitest.

## Privacy

Data stays in your browser (localStorage keys `reliefflow.*`) unless you export it. No backend, account or analytics. Map tiles come from openstreetmap.org; road mode sends coordinates to OSRM as described above.

## Known limitations

- OSRM car routes do not prove access for trucks, bridges or flooded roads. Time is distance divided by your entered average speed; no handling, breaks or traffic.
- Capacity is aggregate mass, volume and pallet positions, not proof of physical fit.
- The heuristic is greedy and deterministic, not optimal.
- Plan results can differ between presses in road mode: cached legs do not count towards the 20-request budget, so a plan may use more road legs after an earlier one filled the session cache. Accepted by design.
- Coincident zero-duration trips on one vehicle show only the first state at that instant during playback; counts are correct.
- The public OSRM demo server has no availability guarantee, and its published terms are not fully certain (see references).
- Tested in Chromium-based browsers only. Accessibility was checked with an automated audit and manual review, not by assistive-technology users.

## Deployment

`.github/workflows/ci.yml` runs the checks on pull requests and, on `main`, builds and deploys `dist` to GitHub Pages. The build uses relative asset paths so it works under the `/reliefflow/` repository path.

## Licence

MIT, see [LICENSE](LICENSE) (copyright holder: "ReliefFlow contributors", to be confirmed by the owner). Bundled third-party licences: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Map data © OpenStreetMap contributors.
