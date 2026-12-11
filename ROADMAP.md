# Roadmap

See SPEC §7 for acceptance criteria. Current release: v0.3.0 (preview). v0.4 is implemented on `feature/v0.4-roads` and awaits the owner's merge; v0.5 and v0.6 are approved; no later release is started.

- [x] 1A map and scenario
- [x] 1B pure planner, estimate-only results and basic playback
- [x] 1C road-route playback, routing, validated persistence, MVP verification
- [x] 1D static deployment readiness and public v0.1.0 preview release
- [x] v0.2 handling phases, priorities, scenarios and sensitivity, analysis view, site service-level map (RF-GEO-01, actual service levels only); released as a preview, 2026-12-03
- [x] v0.3 built-in road network, closures, disruption comparison, accessibility view, case study (SPEC §5.8)

## Next: humanitarian logistics portfolio (set 2026-12-11)

Question: which hub and fleet setup keeps essential demand served when roads fail? This replaces the earlier v0.4 and v0.5 content. v0.4 to v0.6 are approved for implementation.

| Version | Content | Done when | Status |
|---|---|---|---|
| v0.4 Roads | Road speeds, routing by travel time, damaged and congested sections per direction, closures | Traffic in one direction slows only that direction | Implemented (unmerged, 2026-12-11) |
| v0.5 Measures | Waiting proxy (unmet units x hours), time to 90 % delivered, worst-served site, by priority | Two scenarios compare on all three | Implemented (unmerged, 2026-12-11) |
| v0.6 Hubs | Stocked hubs, vehicles with home bases and a drive-time limit, then truck resupply | Stock is conserved and vehicles return home | Implemented (2026-12-11) |
| v0.7 Rounds | Multi-stop trips | Load is correct at every stop | Proposed |
| v0.8 Uncertainty | Seeded random road failures | Setups compare across many runs | Proposed |
| v1.0 Portfolio | A case outside Finland and a short written study | A new reader understands the question and the result | Proposed |

The waiting proxy is a simple indicator. It is not a deprivation cost or a measure of harm.

## Later and parked

- Later: hub location search, consumption over time, manual alternative waypoints, a configurable routing server, an accessibility grid ([docs/NETWORK_AND_COVERAGE_ROADMAP.md](docs/NETWORK_AND_COVERAGE_ROADMAP.md)).
- Parked: convoy operation, printable load sheets, Finnish UI, divisible cargo, cargo repacking, time-dependent disruptions.
- Outside the product boundaries: backend services and user accounts.

## Open owner decisions

- Whether to seek permission for public road routing (docs/REFERENCES.md).

## Backlog from v0.2 review

See REVIEW.md.
