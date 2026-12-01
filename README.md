# Pathwise

**Navigation that takes the path of least resistance, not the shortest one.**
A smart-glasses companion for blind, low-vision and wheelchair users: it routes around
barriers you can see in the data, remembers the inside of buildings people have walked,
plans your day around how long things *really* take you, and keeps working when the
signal drops.

Built and demoed on two very different cities: **Berlin-Mitte** (some of the richest
accessibility tagging in OpenStreetMap) and **Downtown Dubai** (38 °C heat, almost no
kerb or tactile data, metro platforms OSM only reaches by stairs).

**▶ [Watch the 2-minute demo](docs/pathwise-demo.mp4)** (captioned, no audio) · [Submission kit and demo script](docs/SUBMISSION.md)

![Route Lab, Berlin: the shortest route is impassable for a wheelchair; the easiest one costs one extra minute](docs/screenshots/route-lab-berlin.png)

## What it does

| | |
|---|---|
| **Least-resistance routing** (`/`) | Each profile has its own cost model: steps and raised kerbs block wheelchairs, unmarked crossings and silent signals cost blind travellers, cobbles and steep inclines slow everyone, and heat exposure counts double at 38 °C (shade and air-conditioned links count in your favour). Every route comes with a 0–100 **ease score**, a plain-English **reason ledger** ("Adds 1 min; the shortest route is impassable (raised curb and steps); avoids 3 unmarked crossings…"), a **realistic ETA**, and a **data-confidence** score, so it's clear when the map simply doesn't know. |
| **Day planner** (`/plan`) | Say your day ("dentist at the mall at 11, lunch at Souk Al Bahar at 1:30, opera at 7"). Claude turns it into stops (with an on-device rule parser as fallback). Pathwise computes when to *leave*: ETA plus an accessibility buffer that grows when the route is demanding or its data is unverified. It then speaks nudges through the glasses: "Leave in 10 minutes for your 11:00 AM at The Dubai Mall (Fashion Ave). Your route has an ease score of 64 and takes about 63 minutes." |
| **Whole day offline** | One tap downloads the day's street corridor, routes, crowd reports, indoor venues and the scoring model (~240 KB gzipped). A service worker makes the app itself load with no connection. Re-routing, re-planning and indoor guidance then run on the phone, producing **the same answers as the server**: 24/24 demo legs and 564/564 indoor cases are checked by tests. |
| **Crowdsourced indoor memory** (`/indoor`) | Walk a building once with the glasses: step counting + compass (pedestrian dead reckoning), and you mark landmarks by button, voice ("lift on the left") or the camera. Each walk merges into a shared venue graph. Repeat visits average out drift and confirm paths. Obstacles ("temporary barrier across the lobby; pass on the left") are confirmed or cleared by later visitors and expire on their own. Guidance is spoken landmark-to-landmark, in clock-face directions for blind users. |
| **Indoor + outdoor, one graph** | Recorded venues are spliced into the street graph. One recorded lift at Business Bay Metro turns a platform OSM only connects by stairs into a wheelchair route that starts "Take the elevator (Station lift)". |
| **City insights** (`/insights`) | The data turned around for councils, NGOs and mappers: a heatmap of friction per profile, a **ranked fix list** of the single barriers whose repair reconnects the most street, and the areas where mapping effort helps most. In Dubai, wheelchair users can reach 71% of the walkable network, and **one footbridge staircase cuts off 68.6 km**. In Berlin it's 98%. |

<table><tr>
<td><img src="docs/screenshots/planner.png" alt="Day planner with departure times and buffers"></td>
<td><img src="docs/screenshots/indoor.png" alt="Indoor guidance with a live obstacle warning"></td>
</tr><tr>
<td><img src="docs/screenshots/insights-dubai.png" alt="Dubai insights heatmap and fix list"></td>
<td><img src="docs/screenshots/route-lab-dubai.png" alt="Heat-aware route in Dubai using air-conditioned links"></td>
</tr></table>

## Accessibility of the app itself
Atkinson Hyperlegible (designed by the Braille Institute) throughout, a dark high-contrast UI,
3 px focus rings, `aria-live` announcements, every map paired with a text equivalent (steps,
ledger, fix list), spoken briefings, voice input, reduced-motion support, and no information
carried by colour alone. **axe-core: 0 violations on all four pages** (production build).

## How it's built
```
shared/weights.json     The resistance model: declarative rules per profile. One file drives both routers.
shared/cities.json      Demo cities, live-context defaults, demo points and aliases.
services/route/         FastAPI (Python): OSM graph build via Overpass, profile A*, scoring + ledger,
                        offline bundles, crowd reports, indoor venues, city insights.
apps/web/               Next.js 16 PWA: MapLibre maps, on-device TS router + indoor guide (parity-tested),
                        IndexedDB storage, service worker, Claude day-planner and vision (AI SDK).
```
- **One model, two interpreters.** `weights.json` rules (`when` tag patterns, context gates
  like `temperature_c_gte`, effects block/penalty/multiplier) are interpreted identically by Python and
  TypeScript. Parity tests enforce it.
- **Cost ≠ time.** The route minimises *resistance*; the ETA is physical time (surface slowdown,
  signal waits), so the planner never confuses "unpleasant" with "slow".
- **Honest uncertainty.** Missing tags are a confidence penalty, not zero cost. The planner adds
  buffer time for unverified routes.
- **Abuse-resistant crowd data.** Wormhole-edge rejection, server-decided outdoor links,
  reporter identities never returned, per-client write limits, clear-votes must outnumber
  confirmations, TTL expiry. Contributor identity is still self-asserted; production needs
  device attestation.

## Run it
Requirements: Python 3.13 + [uv](https://docs.astral.sh/uv/), Node 20+.
```bash
# 1. routing service (port 8000)
cd services/route
uv sync
uv run python -m app.graph_build              # downloads both cities from Overpass (a few minutes, once)
uv run python -m app.seed_venues              # demo indoor venues; re-run before a demo (resets obstacle timers)
uv run python -m uvicorn app.main:app --port 8000

# 2. web app (port 3100)
cd apps/web
npm install
npm run demo                                  # production build + start: service worker active, works offline
# or: npm run dev                             # hot reload (service worker disabled in dev)
```
Optional: set `AI_GATEWAY_API_KEY` in `apps/web/.env.local` to let Claude parse free-form schedules
and read camera frames. Without it, the on-device rule parser handles the demo phrasing.

> Windows note: Smart App Control blocks `uvicorn.exe` and pandas DLLs on the dev machine, which is
> why the service runs via `python -m uvicorn` and builds graphs without osmnx.

## Tests
```bash
cd services/route && uv run pytest -q                         # 28 tests: routing, API validation, indoor, insights
cd apps/web
npx tsx --test scripts/itinerary.test.ts scripts/pdr.test.ts  # 10 tests: planner, buffers, PDR, voice commands
npm run parity:indoor                                         # on-device indoor guide == server, 564/564 cases
npm run parity:live                                           # on-device router == server, 24/24 legs (needs :8000)
```

## API
| Method | Path | Purpose |
|---|---|---|
| POST | `/route` | Least-resistance route and shortest route, ease score, reason ledger, confidence, voice steps |
| POST | `/bundle` | Offline day bundle: corridor subgraph, legs, reports, venues, weights |
| GET/POST | `/reports` | Crowd obstacle reports (merge within 15 m = confirmation, TTL decay) |
| POST | `/reports/{id}/clear` | A later visitor votes the obstacle gone |
| GET/POST | `/venues` | Crowdsourced indoor venues (list / create) |
| GET | `/venues/{id}` | Venue graph: landmarks, paths, live obstacles |
| POST | `/venues/{id}/traces` | Merge a recorded walk (PDR steps + landmarks + obstacles) |
| GET | `/venues/{id}/guide` | Spoken landmark-to-landmark guidance (clock-face for blind users) |
| POST | `/venues/{id}/obstacles/{oid}/clear` | Vote an indoor obstacle gone |
| GET | `/cities/{id}/insights` | Heatmap cells, ranked fix list, survey targets for a profile |
| GET | `/cities`, `/cities/{id}/stats`, `/profiles`, `/weights` | Metadata |
| POST | `/api/plan` (web) | Speech/text → structured stops (Claude, or rules) |
| POST | `/api/vision` (web) | Camera frame → suggested landmarks/obstacles (Claude, optional) |

## Status
- [x] Least-resistance routing for three profiles, ease score, reason ledger, realistic ETA, data confidence, heat/rain/dark
- [x] Day planner (Claude + rule fallback), accessibility buffers, spoken nudges, day simulator
- [x] Whole-day offline bundle, on-device routing and re-planning, service worker (verified in airplane mode)
- [x] Crowdsourced indoor memory: PDR capture, voice/camera landmarking, multi-visitor merging, living obstacles
- [x] Indoor venues spliced into outdoor routing; offline indoor guidance
- [x] City insights: friction heatmap, ranked fix list, survey targets
- [x] Glasses audio: speech goes to whatever Bluetooth audio device is paired (Meta Ray-Ban included)
- [ ] Glasses camera: native Android bridge via Meta's Wearables Device Access Toolkit (the phone camera stands in today)
- [ ] Device-bound contributor identity; trip sharing with a caregiver; OSM note export for verified fixes

Demo indoor traces are synthesized from OSM geometry by `app/seed_venues.py`; nobody physically walked them.
