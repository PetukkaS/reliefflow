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
