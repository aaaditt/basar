# Pathwise

Smart-glasses mobility companion for blind, low-vision and wheelchair users:
least-resistance routing, crowdsourced indoor memory, and an offline AI day-planner.
Demo cities: **Berlin-Mitte** (dense OSM accessibility tags) and **Downtown Dubai** (heat-aware, sparse tags).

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
uv run pytest -q                              # 14 tests

# 2. web app (port 3100)
cd apps/web
npm install
npm run dev                                   # http://localhost:3100
npm run parity -- <bundle.json>               # TS offline router == Python router
npx tsx --test scripts/itinerary.test.ts      # planner tests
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
| GET | `/cities`, `/cities/{id}/stats`, `/profiles`, `/weights` | Metadata |

## Status
- [x] Pillar 1: profile routing, ease score + ledger, realistic ETA, data confidence, heat/rain/dark context
- [x] Offline bundle + on-device A* (verified identical to the server on 5 legs across both cities)
- [x] Living obstacle reports feeding routing
- [x] Pillar 3: day-planner (Claude via AI Gateway, rule-parser fallback), accessibility buffers, tomorrow rollover, whole-day offline bundle, spoken nudges + simulator
- [ ] Service worker for full offline reload
- [ ] Pillar 2: indoor capture (VLM + dead reckoning), indoor guidance
- [ ] Meta Ray-Ban camera bridge (Android, Wearables Device Access Toolkit)
- [ ] City accessibility heatmap, trip sharing
