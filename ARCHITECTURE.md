# Architecture

Static TypeScript/Vite, vanilla DOM, Leaflet; no backend. See SPEC sections 4 to 6.

- `src/domain/`: pure functions. model, validation (Ajv plus semantic), load-planner (candidate loads), scheduler (heuristic and invariants), metrics, playback (evaluator), geo. No DOM, network, storage or clock.
- `src/application/`: `planner.ts` resolves directed legs (throttle, cache, request cap, fallback) then calls the domain; `app.ts` is the state/actions hub with a small event bus.
- `src/infrastructure/`: OSRM provider, localStorage persistence.
- `src/ui/`: map, editor, results, playback controller (rAF, state derived from the pure evaluator), theme, dom helpers (text only, never HTML from data).
- Decisions: example JSON is bundled via import (path independent); dark map = CSS-filtered OSM tiles; one scenario in localStorage; plans are never persisted; a plan carries the scenario revision and is stale when it differs.
