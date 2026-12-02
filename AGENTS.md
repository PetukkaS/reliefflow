# ReliefFlow agent instructions

Read `docs/SPEC.md` before changing code; it is authoritative for requirements, architecture and planning semantics. ReliefFlow is an independent, public, civilian humanitarian planning and education tool. It is not a validated operational routing or dispatch system. Do not implement a later release before the current one is accepted.

## Engineering rules

- **Stack:** strict TypeScript, Vite, vanilla HTML/CSS, Leaflet, pure deterministic domain functions. No framework, backend, solver or heavy dependency without a documented need.
- **Layers:** domain (pure; no UI, network, storage or clock) -> application (orchestration) -> infrastructure (network, storage) -> UI. Boundary changes need the owner's approval and an ARCHITECTURE.md update.
- **Simplicity:** the smallest complete change; no speculative features, wrappers or config; remove code a change makes obsolete. Two copies are fine, extract at the third. Each fact has one authoritative home.
- **Reliability:** bounded loops, retries, caches and queues; timeouts on every network wait; validate all external input (files, network, user) at the boundary with size limits; explicit errors, never swallowed; no `any` or other type escape hatches without a comment saying why. Zero warnings under strict compiler and lint settings.
- **Honesty:** never claim unimplemented or unverified behaviour works. No fake success, silent mock data or weakened tests to make checks pass.
- **Privacy and security:** no credentials, private data or real sensitive scenario data in the repository; synthetic data only. Render text with `textContent`, never imported HTML. Send nothing to external services without explicit user consent in the UI.
- **Provider terms:** check current terms for map and routing providers and honour them ([docs/REFERENCES.md](docs/REFERENCES.md)).

## Working style

- Inspect existing code before adding anything; preserve user changes.
- Propose a plan and wait for approval before larger or architectural changes. Do not change approved requirements or these rules without approval.
- Distinguish verified facts from assumptions. Explain changes plainly.
- Commit, push or publish only with explicit permission.

## Definition of done

1. Acceptance criteria met and new behaviour tested (conservation, capacity, schedule, route status, deterministic playback, validation).
2. `npm run check` (typecheck, lint, tests, build) and, for UI changes, `npm run e2e` run and results reported as actually observed.
3. Diff reviewed against [REVIEW.md](REVIEW.md); no debugging artifacts.
4. Affected documents updated; remaining limitations reported.

## Documentation

| Document | Authority |
|---|---|
| docs/SPEC.md | Product vision and requirements source |
| REQUIREMENTS.md | Requirement status and verification evidence |
| ARCHITECTURE.md | Architecture, current versus target |
| ROADMAP.md | Priorities and milestones |
| REVIEW.md | Review checklist and review records |
| AUDIT.md | Verification and audit records |
| CHANGELOG.md | Release history |
| README.md | Introduction, usage, development commands, known limitations |

Label status explicitly (Implemented, Verified, Approved, Proposed, Deferred). Keep documentation proportionate.
