# Requirements status

Authoritative requirement text: `docs/SPEC.md` §2. Statuses: not started, in progress, implemented, verified, blocked. Record evidence references, not duplicate requirement wording.

| ID | Status | Evidence |
|---|---|---|
| R-01 | Implemented | e2e: map, attribution, example, restore/new, storage fallback |
| R-02 | Implemented | e2e and manual: edit, drag, coordinates, add/delete |
| R-03 | Implemented | delete blocked while referenced (application/app.ts) |
| R-04 | Implemented | null = not modelled; planner tests |
| R-05 | Implemented | validation tests |
| R-06 | Verified | tests/unit/planner.test.ts |
| R-07 | Verified | planner tests (parallel vehicles, makespan) |
| R-08 | Verified | mocked OSRM: tests/unit/routing.test.ts; live smoke not run |
| R-09 | Implemented | e2e: stale, selection; unit metrics |
| R-10 | Verified | validation tests and e2e import/export |
| R-11 | Implemented | e2e serves dist under /reliefflow/; Pages deploy not run (needs approval) |
| R-12 | Implemented | results panel text and road disclosure dialog |
| R-13 | Implemented | labels, aria, keyboard; manual review only, no automated a11y audit |
| R-14 | Verified | tests/unit/playback.test.ts and e2e |
| R-15 | Implemented | inspected light, dark and 1024px tablet width in Edge |
