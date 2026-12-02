# Roadmap

See SPEC §7 for acceptance criteria. Current target: v0.2.0 release candidate on `feature/v0.2-logistics-analysis`, awaiting owner approval.

- [x] 1A map and scenario
- [x] 1B pure planner, estimate-only results and basic playback
- [x] 1C road-route playback, routing, validated persistence, MVP verification
- [x] 1D static deployment readiness and public v0.1.0 preview release
- [ ] v0.2 handling phases, priorities, scenarios and sensitivity, analysis view, site service-level map (RF-GEO-01, actual service levels only); implemented, release not approved
- [ ] v0.3 disruptions, multi-stop
- [ ] v0.4 depots, inventory, objectives, convoy operation
- [ ] v0.5 print, Finnish, divisible cargo

## Proposed, not implemented (excluded from v0.2)

- v0.3: manual exclusions of connections, unavailable links, explicit alternative waypoints, time-dependent disruptions later; independent geographical accessibility grid, estimate-first (RF-GEO-01 mode A); road-network heatmaps; baseline-versus-alternative reachability differences and deadlines.
- v0.4: multiple supply depots with individual inventories, vehicle home locations, intermediate hubs, last-mile fleets, dependent transport tasks, two-echelon distribution (RF-NET-01, RF-NET-02).
- Later or unscheduled: cargo repacking, convoy synchronisation, automatic alternative road routing, mathematical optimisation solvers, backend services or user accounts (the last two are against the product boundaries).

## Backlog from v0.2 review

See REVIEW.md.
