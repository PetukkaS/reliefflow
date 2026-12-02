# Changelog

## 0.2.0 - unreleased (release candidate)

- Trip phases: loading, driving out, unloading, driving back, with configurable loading and unloading minutes. Deliveries count when unloading ends. Driving, handling, operating, final delivery and fleet completion times are reported separately.
- Site and cargo priorities (high, normal, low) in the greedy planner.
- Saved scenarios, side-by-side comparison and fleet sensitivity, without extra routing requests.
- Analysis view: vehicle timeline, delivered and remaining over time, site progress, utilisation, filters.
- Map overlays for site service levels, following the playback clock.
- Planning, Playback, Analysis and Comparison views. The map re-centres when a different scenario is loaded.
- Scenario format version 2. Version 1 files and v0.1 browser data are still read; v0.1 data is not modified. v0.1 cannot read version 2 files.
- The bundled example now uses 20 min loading, 15 min unloading and some priorities, so its plan differs from 0.1.0. Results shows "Fleet completion" in place of "Makespan".

## 0.1.0 - 2026-12-02 (preview)

First public preview release.

- Map-first editor for depot, sites, cargo catalogue and fleet; fictional flood-relief example; JSON import/export with schema and semantic validation; autosave in localStorage.
- Deterministic planner with mass, volume and pallet-slot capacity, unallocated-demand reasons, metrics and invariant checks.
- Playback with play, pause, seek and speed controls.
- Optional OSRM road routing with consent, throttling, cap, cache and labelled straight-line fallback; estimate-only by default.
- Liquid Glass styling with light, dark and system themes, reduced-motion and reduced-transparency support.
- GitHub Pages deployment workflow.
- Known limitations: see README.
