# Changelog

## Unreleased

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
