# Roadmap

See SPEC §7 for acceptance criteria. Latest published release: v0.3.0 (preview). v0.4, v0.5 and v0.6 are merged into main (verified 2026-12-11); the campaign to v1.0.0 runs on the development branch `claude/vigilant-lamport-29i81c` and is not merged or published.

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
| v0.4 Roads | Road speeds, routing by travel time, damaged and congested sections per direction, closures | Traffic in one direction slows only that direction | Implemented (in main) |
| v0.5 Measures | Waiting proxy (unmet units x hours), time to 90 % delivered, worst-served site, by priority | Two scenarios compare on all three | Implemented (in main) |
| v0.6 Hubs | Stocked hubs, vehicles with home bases and a drive-time limit, then truck resupply | Stock is conserved and vehicles return home | Implemented (in main) |
| v0.6.1 Allocation | Source allocation policies, hub experiment, identity and Finnish scenario revision | Hubs beat no hubs under earliest completion, reproducibly | Implemented (branch, 2026-12-11) |
| v0.7 Rounds | Multi-stop trips | Load is correct at every stop | Implemented (branch, 2026-12-11) |
| v0.8 Uncertainty | Seeded Monte Carlo disruption, resilience measures, critical links | Setups compare across many runs | Implemented (branch, 2026-12-11) |
| v0.9 Optimization | Candidate hubs, facility location, fleet and stock allocation, two-stage ranking | A proposal opens as a scenario and beats or loses to the baseline with reasons | Implemented (branch, 2026-12-16) |
| v0.9.1 Robust design | Matched Monte Carlo ranking, robust objectives, empirical Pareto charts | Same disruptions for every configuration, any worker count | Implemented (branch, 2026-12-16); service-area and risk maps Deferred |
| v1.0 Portfolio | Cases in Nepal and Mozambique, gallery, regional road packages, reproducible studies | A new reader understands the question and the result | Implemented (2026-12-16) |

The waiting proxy is a simple indicator. It is not a deprivation cost or a measure of harm.

## Later and parked

- Later: hub location search, consumption over time, manual alternative waypoints, a configurable routing server, an accessibility grid ([docs/NETWORK_AND_COVERAGE_ROADMAP.md](docs/NETWORK_AND_COVERAGE_ROADMAP.md)).
- Parked: convoy operation, printable load sheets, Finnish UI, divisible cargo, cargo repacking, time-dependent disruptions.
- Outside the product boundaries: backend services and user accounts.

## Open owner decisions

- Whether to seek permission for public road routing (docs/REFERENCES.md).

## Backlog from v0.2 review

See REVIEW.md.
