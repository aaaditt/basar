# Pathwise

Smart-glasses mobility companion for blind, low-vision and wheelchair users:
least-resistance routing, crowdsourced indoor memory, and an offline AI day-planner.
Demo cities: **Berlin-Mitte** (dense OSM accessibility tags) and **Downtown Dubai** (heat-aware, sparse tags).

## Pages
- `/` Route Lab: least-resistance vs shortest, ease score + reasons, offline routing, obstacle reports
- `/plan` Day Planner: speak your day; departure times, accessibility buffers, glasses nudges
- `/indoor` Indoors: guide inside mapped venues, or contribute a walk that updates the shared map

## Layout
```
shared/weights.json      Resistance model (rules, profiles, report effects). One source of truth.
shared/cities.json       Demo cities, centers, default live context, demo points.
services/route/          FastAPI routing service (Python): Overpass graph build, A*, scoring, bundles, reports
apps/web/                Next.js 16 PWA: Route Lab UI, MapLibre map, offline TS router (IndexedDB)
```

## Run
```bash
# 1. routing service
cd services/route
uv sync
uv run python -m app.graph_build              # downloads both cities from Overpass (slow: minutes)
uv run python -m uvicorn app.main:app --port 8000
uv run python -m app.seed_venues             # demo indoor venues (synthesized traces)
uv run pytest -q                              # 26 tests

# 2. web app (port 3100)
cd apps/web
npm install
npm run dev                                   # http://localhost:3100
npm run parity -- <bundle.json>               # TS offline router == Python router
npm run parity:indoor                         # TS indoor guidance == Python, 564 cases (fixtures from app.guide_fixtures)
npx tsx --test scripts/itinerary.test.ts scripts/pdr.test.ts   # planner, PDR, voice tests
```
> Windows note: Smart App Control blocks `uvicorn.exe` and pandas DLLs on this machine, which is why
> the service runs via `python -m uvicorn` and builds graphs without osmnx.

## API
| Method | Path | Purpose |
|---|---|---|
| POST | `/route` | Least-resistance route and shortest route, ease score, reason ledger, confidence, voice steps |
| POST | `/bundle` | Offline day bundle: corridor subgraph, legs, reports, weights (~230 KB gzipped) |
| GET/POST | `/reports` | Crowd obstacle reports (merge within 15 m = confirmation, TTL decay) |
| POST | `/reports/{id}/clear` | A later visitor votes the obstacle gone |
| POST | `/api/plan` (web) | Speech/text → structured stops (Claude or rules) |
| GET/POST | `/venues` | Crowdsourced indoor venues (list / create) |
| GET | `/venues/{id}` | Venue graph: landmarks, paths, live obstacles |
| POST | `/venues/{id}/traces` | Merge a recorded walk (PDR steps + landmarks + obstacles) |
| GET | `/venues/{id}/guide` | Spoken landmark-to-landmark guidance (clock-face for blind users) |
| POST | `/venues/{id}/obstacles/{oid}/clear` | Vote an indoor obstacle gone |
| POST | `/api/vision` (web) | Camera frame → suggested landmarks/obstacles (Claude, optional) |
| GET | `/cities`, `/cities/{id}/stats`, `/profiles`, `/weights` | Metadata |

## Status
- [x] Pillar 1: profile routing, ease score + ledger, realistic ETA, data confidence, heat/rain/dark context
- [x] Offline bundle + on-device A* (verified identical to the server on 5 legs across both cities)
- [x] Living obstacle reports feeding routing
- [x] Pillar 3: day-planner (Claude via AI Gateway, rule-parser fallback), accessibility buffers, tomorrow rollover, whole-day offline bundle, spoken nudges + simulator
- [ ] Service worker for full offline reload
- [x] Pillar 2: crowdsourced indoor memory: PDR capture (sensors or simulator), button/voice/vision landmark marking,
      multi-visitor merging with drift averaging, living obstacles, spoken indoor guidance, venues spliced into outdoor
      routing (a recorded lift makes the stairs-only Business Bay Metro platform wheelchair-routable)
- [x] Offline indoor guidance: on-device port of the guide, byte-identical to the server on 564 venue × profile × start ×
      target cases; venues, weights and cities cached in IndexedDB, so `/indoor` works with the API unreachable
- [x] Hardening: wormhole-edge rejection, server-decided outdoor links, reporter identities never returned,
      per-client write limits, TTL-expired obstacles leave the routing graph (contributor identity is still
      self-asserted: bind it to authenticated devices before trusting votes)
- [ ] Meta Ray-Ban camera bridge (Android, Wearables Device Access Toolkit)
- [ ] City accessibility heatmap, trip sharing
