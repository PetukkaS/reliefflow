# Roadmap

See SPEC §7 for acceptance criteria. Current target: v0.2.0 release candidate on `feature/v0.2-logistics-analysis`, awaiting owner approval.

- [x] 1A map and scenario
- [x] 1B pure planner, estimate-only results and basic playback
- [x] 1C road-route playback, routing, validated persistence, MVP verification
- [x] 1D static deployment readiness and public v0.1.0 preview release
- [ ] v0.2 handling phases, priorities, scenarios and sensitivity, analysis view, site service-level map (RF-GEO-01, actual service levels only); release candidate accepted; not merged or deployed
- [ ] v0.3 disruptions, multi-stop
- [ ] v0.4 depots, inventory, objectives, convoy operation
- [ ] v0.5 print, Finnish, divisible cargo

## Proposed, not implemented (excluded from v0.2)

Detailed requirements: [docs/NETWORK_AND_COVERAGE_ROADMAP.md](docs/NETWORK_AND_COVERAGE_ROADMAP.md). Scope must be approved before work starts.

- v0.3: manual connection exclusions and explicit alternative waypoints (RF-NET-03); independent geographical accessibility grid, estimate-first (RF-GEO-01 mode A); multi-stop trips (SPEC §7).
- v0.4: multiple depots with inventories and vehicle home locations (RF-NET-01); intermediate hubs and two-echelon distribution (RF-NET-02).
- Later or unscheduled: time-dependent disruptions, road-network heatmaps, cargo repacking, convoy synchronisation, automatic alternative road routing, optimisation solvers. Backend services and user accounts are outside the product boundaries.

## Open owner decisions

- Copyright holder named in LICENSE.
- Whether to seek permission for public road routing (docs/REFERENCES.md).

## Backlog from v0.2 review

See REVIEW.md.
