# Review

Single-agent self-review followed by one fresh-context read-only review before a release. A review reports findings; it does not change code. Do not claim a review that was not performed.

## Checklist

1. Does exactly what was asked, completely, and nothing more.
2. Correctness: edge cases, boundaries, failure paths; conservation, capacity, schedule and determinism.
3. Respects ARCHITECTURE.md layers (domain has no UI, network, storage or clock).
4. No unnecessary complexity, duplicated knowledge or speculative code.
5. Untrusted input validated; text rendered safely; nothing sent externally without consent; no secrets.
6. Bounded loops, caches, timeouts; resources released; errors explicit.
7. Tests cover observable behaviour and failure cases; none weakened.
8. No fake success or unverified claims; documents and status labels accurate.

Record each finding with location, severity (Blocker, Major, Minor, Nit), consequence and smallest fix.

## Release review, v0.6 candidate (2026-12-11)

One fresh-context read-only review (code reading only; it did not run the checks). Findings and handling:

| # | Finding | Handling |
|---|---|---|
| 1 | Major: comparison `summarise` counted transfer loads as delivered (200 instead of 100 boxes) | Fixed: transfers filtered; test added (hubs.test.ts) |
| 2 | Major: hub ledger helpers were O(E²) to O(E³) per candidate | Fixed: `earliestWithdrawal` is O(E log E) (sorted events, prefix balances, suffix minima); same results in goldens and hub tests |
| 3 | Minor: a new site id could collide with a hub id | Fixed: `addSite` avoids hub ids |
| 4 | Minor: vacuous "ends at home" test; no tests for summarise, validation with hubs | Fixed: test tightened; summarise and validation tests added |
| 5 | Minor: R-41, R-43, R-44 and SPEC 5.11 wording overstate what is asserted | Accepted: no-hub equality rests on the golden tests; the access view is tested through the pure `earliest()` only; the full conservation identity is checked as hub arithmetic and non-negativity, with site conservation excluding transfers |
| 6 | Nit: playback shows "delivering" while a transfer unloads; Trips KPI and utilisation include transfers | Accepted, documented here |

Not covered by tests: v3 to v4 migration beyond the library legacy test, playback home positions.

## Release review, v0.5 candidate (2026-12-11)

One fresh-context read-only review of the diff (code reading only; tests were not read or run by the reviewer). No arithmetic, ordering or threshold defect found: units are never counted twice, the 90 % test is an integer comparison, ties go to the lowest site id.

| Finding | Severity | Resolution |
|---|---|---|
| Sensitivity table showed the raw site id for the worst-served site | Nit | Site name shown (compare-view.ts) |
| Disruption footnote named the wrong place for the horizon field | Nit | Reworded |
| Results re-render on a horizon change loses focus on the field and resets the live playback labels | Nit | Accepted: the change event fires on leaving the field; playback labels refill on the next frame |
| Non-integer horizons (1.5 h) are accepted | Nit | Accepted: SPEC allows any value from 1 to 720 |

## Release review, v0.4 candidate (2026-12-11)

One fresh-context read-only review of the branch diff against main (code reading only; it did not run tests, review the build tool or the generated data, and only skimmed the map and network UI). It found no defect in the routing core, direction matching, factor combination, migration or storage keys.

| Finding | Severity | Resolution and verification |
|---|---|---|
| Comparison cache key ignored vehicle speeds and depot id, so a changed maximum speed reused legs that lacked the new speed ("Cannot be planned") | Med | Key now includes depot id and distinct speeds (compare-view.ts) |
| Worker did not check `speedKmh`; 0, NaN or negative would break routing | Low | `answer()` rejects speeds outside 5 to 140; unit test in conditions.test.ts |
| Every route request re-matched closures and conditions (a full edge scan each) | Low | Last match kept per graph and change set (road-network.ts); 40-leg plan still about 1 s |
| Detours are computed at the lowest vehicle speed; the table was headed "closures" only | Low | Heading now says closures or road conditions. The lowest-speed basis is stated in the tooltip and kept: accepted, because one table cannot show every speed |
| Provenance skipped a site if the lowest speed's legs were missing | Low | Counted once per site from the first speed present (comparison.ts) |
| Open-network detours are also solved for vehicle types with count 0 | Low | Accepted: small cost, detours are shown for the lowest speed among active types only when computed; not changed |
| Committed `__pycache__` file | Nit | Removed, ignored |
| Bearing 0 for a zero-length first segment; exactly 90 degrees counts as aligned | Nit | Accepted: edge cases with no effect on routing, only on which direction a click on a perpendicular road gets |

Found while testing, not by the review: a cancelled plan could show progress again and leave Plan disabled (fixed, e2e); the direction popup could open under a side panel (fixed, e2e).

## Release review, v0.3.0 candidate (2026-12-10)

One fresh-context read-only review of the uncommitted diff against main. No Blocker. The reviewer ran `npm run check` and compared 150 random routes on the committed graph with a brute-force search (all matched). Not covered by it: the graph build against source data, browser behaviour, documentation.

| # | Finding | Severity | Resolution |
|---|---|---|---|
| 1 | Help text claimed routes were chosen by road class and speed limit | Major | Text corrected |
| 2 | Case-study road colours had no legend | Major | Legend in the case card |
| 3 | Last case-study button could remove another scenario's closures | Major | Scenario checked first |
| 4 | A failed road calculation stayed cached in Comparison | Minor | Retried on next change or view |
| 5 | Failed closure drawing was not redrawn | Minor | Key reset |
| 6 | Comparison ignored the chosen straight-line fallback | Minor | Passed through, with a note |
| 7 | An edit removed the case-study colouring | Nit | Tab only acts when its view is on |

Found during development and fixed before review: routing by car time could make a delivery shorter under a closure (now shortest distance); path reconstruction on one-way loop roads; case-study closures that left return directions open; layout covering the map and tables.

Open: barrier nodes, conditional access and road ferries are not modelled; clicking an overpass may pick the crossing road; mobile performance unmeasured.

## Release review, v0.2.0 candidate (2026-12-02)

One fresh-context read-only review of `git diff main...HEAD` against SPEC §5.4 to §5.7, one consolidated correction round, then targeted verification. No Blocker.

| # | Finding | Severity | Resolution and verification |
|---|---|---|---|
| 1 | A scenario over the limits could be saved and was rejected on reload | Major | Validated before saving; unit test |
| 2 | "Saved" shown after the storage write failed | Major | Success only after a successful write; unit test |
| 3 | "Update" could overwrite an unrelated saved scenario (shared example/new id) | Major | New and restored scenarios get unused ids; "Save as new" is the default; unit test |
| 4 | Map overlay kept a deleted or foreign cargo item | Major | Filter reset; e2e |
| 5 | Keyboard focus lost when new views re-rendered | Major | Focus restored by control; e2e (analysis filter) |
| 6 | Two tabs overwrote each other's saved list | Major | List reloaded on the storage event; unit test with simulated event |
| 7 | Typed save name reset by re-render | Minor | Kept; e2e |
| 8 | Unreadable data could be lost if the backup copy failed | Minor | Original is then not written; several backup slots; unit test |
| 9 | Space on a disclosure started playback | Minor | e2e |
| 10 | Route capture date lost or wrong | Minor | Date stored per leg; unit test |
| 11 | Drive-out and drive-back differed by colour only | Minor | Return phase patterned; not separately tested |
| 12 | Stale analysis mixed old plan and new scenario | Minor | Notice only; e2e |
| 13 | Sensitivity table could be out of date | Minor | Cleared on plan and range change; e2e (range) |
| 14 | Short playback slider at 1024 px | Nit | Wider in playback and analysis views; not separately tested |

Backlog (not release blocking):

- The autosaved current scenario can exceed total vehicle or unit limits through the editor and is then set aside on reload (behaviour from v0.1). Validate in the editor.
- Two tabs still overwrite each other's current (unsaved) scenario (from v0.1).
- A 21-step sensitivity at maximum scenario size blocks the page for about 1 s; DOM rendering at maximum size is unmeasured.
- 20 maximum-size saved scenarios may exceed the browser storage quota; the failure is reported but not tested at that size.
- Overlay labels overlap where sites are close.
- Analysis tables and disclosures reset (close) when filters change.

## Release acceptance, v0.2.0 (2026-12-03)

Targeted acceptance of the reviewed candidate; no second full review. All findings corrected; none open that blocks review.

| Finding | Severity | Resolution and verification |
|---|---|---|
| Permission to call the public routing server from a website is unresolved | Blocker for public use | Live routing limited to localhost; unit and e2e |
| Education-only notice hidden at 1000 px and below | Major | Always-visible toolbar button with dialog; e2e at four sizes |
| Comparison said plans deliver different amounts when they did not (rounding in summed volume) | Major | Whole units compared; negligible differences are zero; unit tests |
| Stored road distances did not record server or profile | Minor | Recorded; others dropped on load; unit test |
| Export did not say road distances are left out (editor) | Minor | Stated in the editor and saved list |
| Map attribution link contrast 4.21:1 in light theme | Minor | Darkened; axe 0 violations |
| Long scenario name squeezed the routing mode selector at 1024 px | Nit | Name truncates instead; screenshot |

Added backlog: short playback slider in the Planning view near 1024 px; a stored road distance is kept if a later local plan gets "no route" and the user accepts a straight line instead.

Accepted by the owner for this release: overlapping map labels, brief delay in large sensitivity runs.

## Release review, v0.1.0 candidate (2026-12-02)

Single fresh-context read-only review (simulation, accounting, determinism, termination, aggregates, performance, Pages).

| Finding | Severity | Resolution |
|---|---|---|
| Last delivery missed at makespan when return leg is 0 km (float ulp, arrive > end) | med | Fixed: arrive clamped to trip end (playback.ts) |
| Route cache ignored after routing halted (budget/429) | med | Fixed: cache checked before halt gate (planner.ts) |
| Playback updated DOM text every frame | low | Fixed: markers per frame, text at 100 ms |
| Seek could show time past makespan | low | Fixed: clamped |
| Capacity invariant reused planner's own totals | low | Fixed: recomputed from load lines |
| CI cancel-in-progress could cancel a deploy | low | Fixed: false |
| Plan can differ between presses because cache hits do not use the 20-request budget | low | Accepted, by design; session cache only |
| Coincident zero-duration trips on one vehicle show only the first state at that instant | low | Accepted; counts are correct |

### v1.0.0 review (2026-12-16)

| Finding | Severity | Resolution |
|---|---|---|
| Case-study text gave an unsupported reason for the finite-stock result (Mozambique) and overstated Finland inventory | important | Fixed: reworded |
| Scenario with `depotStock` optimised in legacy mode when the finite option was off | important | Fixed: finite mode forced |
| Fleet ids containing `-at-` share an outage stream | minor | Documented (SPEC 5.15) |
| Service-area, risk and difference maps for candidates (v0.9.1) | scope | Deferred (R-52) |
