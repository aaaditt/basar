# Baseera · بصيرة

**Least resistance, not least distance.**
Baseera (Arabic for *insight, inner sight*) is a smart-glasses navigation companion for blind,
low-vision and wheelchair users. It routes around barriers in the data, remembers the inside of
buildings that visitors have walked, plans your day around how long things *really* take you, and
keeps working when the signal drops.

**Track: Social good / Inclusion** · Team: Aadit & Abhishekh

**🌐 Live: [baseera-gules.vercel.app](https://baseera-gules.vercel.app)** · **▶ [Demo video](docs/baseera-demo.mp4)** · **▶ [Glasses HUD demo (real Meta glasses footage, with audio)](docs/glasses-hud-demo.mp4)** · [/glasses](https://baseera-gules.vercel.app/glasses) · **[Pitch deck (PDF)](pitch/Baseera-pitch.pdf)** · [PPTX](pitch/Baseera-pitch.pptx) · [Demo script & judge Q&A](docs/SUBMISSION.md)

![Routes, Berlin: the shortest route is impassable for a wheelchair; Baseera's costs one extra minute](docs/screenshots/route-lab-berlin.png)

---

## 1. The problem
Map apps optimise for distance. For the people who most need careful routing, that's the wrong objective:

- **The shortest route is often impassable.** In Berlin-Mitte, the shortest walk from Alexanderplatz to the
  Altes Museum crosses a raised kerb and a flight of steps, a dead end for a wheelchair.
- **The data exists but is thrown away.** OpenStreetMap records kerb heights, tactile paving, audible
  signals, surfaces, inclines and step-free access. Mainstream navigation ignores it.
- **Guidance stops where it's needed most:** inside stations and malls, and wherever the signal drops.
- **Time is unpredictable.** A trip that takes others 15 minutes may take a wheelchair user 25, plus
  uncertainty when kerb data is missing. People miss appointments or don't go.

We chose the **Social good / Inclusion** track because independent mobility is the precondition for work,
health care and social life, and today's tools quietly exclude the people who depend on them most.

## 2. Our solution
| Feature | What it does |
|---|---|
| **Least-resistance routing** (`/routes`) | Per-profile routing (wheelchair, blind/cane, low vision). Every route gets a 0–100 **ease score**, a plain-language **reason ledger** ("Adds 1 min; the shortest route is impassable (raised curb and steps)…"), a **realistic ETA** and a **data-confidence** score. |
| **AI day planner** (`/plan`) | Speak your day. Claude extracts the stops; Baseera computes when to *leave*, with an accessibility buffer that grows for demanding or poorly mapped routes, then speaks nudges through the glasses. |
| **Whole day offline** | One tap stores the day's street corridor, routes, reports, indoor maps and scoring model (~240 KB gzipped). A service worker loads the app with no connection; routing and re-planning run on the phone. |
| **Crowdsourced indoor memory** (`/indoor`) | Visitors wearing glasses walk a building; step counting + compass + voice/camera landmarks merge into a shared indoor map. Obstacles are confirmed, cleared and expire. Spoken, landmark-to-landmark guidance (clock-face directions for blind users). Venues splice into outdoor routing: one recorded lift makes a stairs-only metro platform reachable. |
| **Eyes** (`/eyes`) | The glasses' camera sees for a blind or low-vision user. *Watch the way* scans every ~2.5 s and speaks only what changed, hazards first, as clock-face directions ("Stop. Step down at 12 o'clock, 2 metres"), with vibration for stop-level hazards. *What's ahead?* describes the scene, *Read this* reads signs and room plaques, and *Find* searches for a target ("Room 204", "the lift"), beeping faster as it comes to 12 o'clock. Fully hands-free by voice. |
| **Glasses view** (`/glasses`) | Real Meta glasses clip with a Room 215 hologram, obstacle brackets, next-turn arrow and spoken cues (hand-annotated demo; live mode runs frames through `/api/eyes`). |
| **Room finder** (`/indoor`) | Visitors mark rooms with their number and block while walking. "Room 204, Block B" (or "B-204") then gives step-free or tactile guidance from the entrance and says which side of the corridor the door is on. Works offline (on-device port, parity-tested). Demo venue: BITS Pilani Dubai Campus. |
| **City insights** (`/insights`) | The data turned into decisions for councils, NGOs and mappers: a friction heatmap, a **ranked fix list** (which single barrier reconnects the most street), and mapping targets. |

### Architecture
```
                    shared/weights.json  (declarative resistance model: one source of truth)
                         │                                   │
          ┌──────────────┴───────────────┐     ┌─────────────┴──────────────────────────────┐
          │ services/route (Python)       │     │ apps/web (Next.js 16 PWA)                   │
          │ FastAPI                       │     │ MapLibre maps · on-device TS router + indoor │
OSM ────► │ Overpass → walk graph         │ ──► │ guide (parity-tested) · IndexedDB · service  │ ──► phone ──► smart glasses
(Overpass)│ profile A* · scoring · ledger │ JSON│ worker · day planner · nudges · PDR capture  │     (Bluetooth audio;
          │ day bundles · crowd reports   │     │ /api/plan, /api/vision ──► Claude via        │      camera via phone today)
          │ indoor venues · city insights │     │                        Vercel AI Gateway     │
          └───────────────────────────────┘     └─────────────────────────────────────────────┘
```
- `shared/weights.json`, `shared/cities.json`: the resistance model and demo cities.
- `services/route/app/`: `graph_build.py` (OSM → graph), `cost.py` (model interpreter), `router.py`
  (A*, scoring, ledger, steps), `indoor.py` (venue memory and guidance), `insights.py` (analytics), `main.py` (API).
- `apps/web/src/lib/`: `model.ts` + `offlineRouter.ts` + `indoorGuide.ts` (on-device ports),
  `itinerary.ts` (planning), `pdr.ts` (dead reckoning), `bundleStore.ts`/`venueStore.ts` (offline storage).

## 3. The AI / data component
AI and data analytics are the core of how Baseera decides, not a cosmetic add-on. Four components:

**a) Resistance scoring model (data-driven scoring + prediction).**
*What:* each street segment and crossing is scored per profile from OSM tags plus live context (temperature,
rain, darkness). For example, `kerb=raised` blocks a wheelchair, an unmarked crossing costs a blind traveller
180 s, and sun exposure at ≥32 °C multiplies cost by 1.6. The outputs are a route-level **ease score**, an
explainable **reason ledger**, a **predicted ETA** (physical time, kept separate from subjective
resistance), and a **data-confidence** score (coverage of the tags each profile needs).
*Why:* users need to know not only the route but *why* it was chosen and *how far to trust it*. The confidence
score feeds the planner's buffers.
*Tested:* 12 routing unit tests (kerbs, steps, cobbles, signals, heat, reports, snapping), plus a Python ↔
TypeScript parity suite showing the on-device model gives identical decisions (**24/24** demo legs across 2 cities ×
3 profiles, `npm run parity:live`).

**b) Large language model: Claude (Anthropic) via Vercel AI Gateway.**
*What:* `/api/plan` turns a spoken or typed schedule into structured stops (Zod-validated, constrained to known
places). `/api/vision` reads a camera frame and suggests indoor landmarks and obstacles while a visitor records
a walk.
*Why:* people describe their day in natural language, and mapping a building is faster when the camera spots the
lift.
*Safeguards:* output schema validation, enum-restricted places, rate limits, frames never stored, and a
deterministic on-device rule parser as fallback (offline or without an API key).
*Tested:* 6 itinerary/parser tests and 4 PDR/voice-command tests (`scripts/itinerary.test.ts`, `scripts/pdr.test.ts`).

**c) Crowdsourced indoor maps (sensor fusion + data merging).**
*What:* step detection on accelerometer data plus circular-mean compass heading (pedestrian dead reckoning)
becomes walk segments. Walks from many visitors are merged: landmarks of the same kind within 4 m become one
(visit-weighted), position drift resets at known landmarks, and edges count how many visits confirmed them.
Obstacles decay by type-specific TTL.
*Tested:* 13 indoor tests (merging, drift, guidance, obstacle lifecycle, security regressions such as fake
"wormhole" lift edges), and **1110/1110** byte-identical guidance cases between server and device.

**d) City insights (analytics → decisions).**
*What:* connectivity analysis over the profile-passable graph. For each barrier, how many metres of path become
reachable from the main network if that one spot is fixed; equivalent barriers are grouped. There is also a grid
heatmap of friction and data coverage. Headline results: **Downtown Dubai: wheelchair users can reach 71% of the
walkable network, and one footbridge staircase cuts off 68.6 km. Berlin-Mitte: 98%.**
*Tested:* 2 analytics tests on synthetic graphs with known answers (ranking order, reachability, blind profile).

**e) Eyes: camera scene understanding for blind users.**
*What:* `/api/eyes` sends one camera frame plus a mode (guard / describe / read / find) and the user's profile to a
vision model and gets back structured hazards (clock direction, distance, urgency), transcribed signage, room/block
numbers and the target's position. A pure, unit-tested speech policy (`lib/eyes.ts`) decides what to say: most urgent
first, no repeats within 10 s unless a hazard gets close, and silence when nothing changed.
*Safeguards:* frames are never stored; people are never described or identified; prompt-injection text in signs is
transcribed, not obeyed; the same rate limits and 400 KB frame cap as `/api/vision`.
*Tested:* 7 speech-policy and voice-command tests (`scripts/eyes.test.ts`), plus 12 room-finder parity cases and
12 Python room tests (`tests/test_rooms.py`).

**Overall test suite:** 40 Python tests, 17 TypeScript tests, 1110 indoor parity cases + 12 room-finder cases, 24 live route-parity legs,
and **axe-core: 0 accessibility violations** on all pages (production build).

## 4. Datasets, models, libraries & APIs (credits and licenses)
| Resource | Used for | License / terms |
|---|---|---|
| **OpenStreetMap** data © OpenStreetMap contributors | Street graph and accessibility tags for Berlin-Mitte and Downtown Dubai | [ODbL 1.0](https://opendatacommons.org/licenses/odbl/) |
| **Overpass API** (overpass-api.de and public mirrors) | Downloading OSM data | Free public service; data under ODbL |
| **OpenFreeMap** tiles (OpenMapTiles schema, Positron style) | Basemap | Free to use; attribution "OpenFreeMap © OpenMapTiles, data © OpenStreetMap" (OpenMapTiles schema BSD-3/CC-BY 4.0) |
| **Claude Sonnet 5.5** (Anthropic) via **Vercel AI Gateway** | Schedule parsing, camera landmark suggestions | Commercial API, Anthropic usage policies |
| Next.js 16, React 19 | Web app | MIT |
| MapLibre GL JS 6 | Maps | BSD-3-Clause |
| Vercel AI SDK 7 (`ai`) | LLM calls, structured output | Apache-2.0 |
| Tailwind CSS 4 | Styling | MIT |
| zod | Schema validation | MIT |
| idb-keyval | IndexedDB offline storage | Apache-2.0 |
| FastAPI, Pydantic | Routing API | MIT |
| Uvicorn | ASGI server | BSD-3-Clause |
| NetworkX | Graph algorithms (A*, Dijkstra, components) | BSD-3-Clause |
| NumPy | Nearest-node search | BSD-3-Clause |
| pytest, httpx, tsx, TypeScript, ESLint | Testing / tooling | MIT / BSD-3 / MIT / Apache-2.0 / MIT |
| axe-core | Accessibility audit (testing only) | MPL-2.0 |
| Atkinson Hyperlegible (Braille Institute), Fraunces | Typefaces | SIL Open Font License 1.1 |

All code in this repository was written by the team during the event window. Demo indoor walks are
**synthesized** from OSM geometry by `services/route/app/seed_venues.py`; nobody physically recorded them.

## 5. Team
| Member | Role |
|---|---|
| **Aadit** | Full-stack co-builder |
| **Abhishekh** | Full-stack co-builder |

---

## Run it
Live deployment: **https://baseera-gules.vercel.app** (Vercel Services: Next.js web + FastAPI routing service under `/rapi`, see `vercel.json`).

To run locally:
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
npm run demo                                  # production build + start: service worker on, works offline
```
Optional: `AI_GATEWAY_API_KEY` in `apps/web/.env.local` enables Claude; without it the on-device rule parser is used.

## Tests
```bash
cd services/route && uv run pytest -q                         # 28 tests
cd apps/web
npx tsx --test scripts/itinerary.test.ts scripts/pdr.test.ts scripts/eyes.test.ts  # 17 tests
npm run parity:indoor                                         # 1110/1110 indoor guidance + 12 room-finder cases
npm run parity:live                                           # 24/24 route legs vs server (needs :8000)
```

## API
| Method | Path | Purpose |
|---|---|---|
| POST | `/route` | Least-resistance + shortest route, ease score, ledger, confidence, voice steps |
| POST | `/bundle` | Offline day bundle: corridor subgraph, legs, reports, venues, weights |
| GET/POST | `/reports`, `/reports/{id}/clear` | Crowd obstacle reports (merge, TTL, clear votes) |
| GET/POST | `/venues`, `/venues/{id}`, `/venues/{id}/traces` | Indoor venues and walk ingestion |
| GET | `/venues/{id}/guide` | Spoken indoor guidance |
| GET | `/venues/{id}/route?to_room=204 Block B&profile=` | Room finder: guidance from the entrance to a numbered room (alias `/api/indoor/{id}/route`) |
| GET | `/cities/{id}/insights` | Heatmap, ranked fix list, survey targets |
| POST | `/api/plan`, `/api/vision`, `/api/eyes` (web) | Claude schedule parsing / camera landmarks / Eyes scene understanding |

## Limits and next steps
- Glasses camera: native Android bridge via Meta's Wearables Device Access Toolkit (the phone camera stands in today; audio already reaches the glasses over Bluetooth).
- Contributor identity is self-asserted; production needs device attestation before crowd votes can be trusted.
- Next: caregiver trip sharing, OSM note export of verified fixes, personal speed calibration.
