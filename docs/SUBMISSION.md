# Baseera: hackathon submission kit

Everything needed to fill in the submission form and run the live demo.
Recorded walkthrough (captioned, 2 min 10 s): [`docs/baseera-demo.mp4`](baseera-demo.mp4). Use it as the video upload, or as a fallback if the live demo misbehaves.

---

**Live:** https://baseera-gules.vercel.app · **Track:** Social good / Inclusion · **Team:** Aadit & Abhishekh (full-stack co-builders) · **Pitch deck:** [`pitch/Baseera-pitch.pdf`](../pitch/Baseera-pitch.pdf) · **Glasses HUD demo:** [`docs/glasses-hud-demo.mp4`](glasses-hud-demo.mp4) (Room 215 hologram, obstacle warnings, spoken turns; live at `/glasses`)

## One-liner
Baseera is a smart-glasses navigation companion that takes blind, low-vision and wheelchair
users along the path of least resistance, remembers the inside of buildings visitors have
walked, and plans their whole day so it keeps working without signal.

## Elevator pitch (≈60 words)
Map apps give everyone the shortest route. For a wheelchair user, the shortest route in
Berlin's Mitte often ends at a raised kerb or a staircase. Baseera scores every street for
each kind of traveller and explains its choice ("the shortest route is impassable; this one
adds 1 minute"). It then carries that intelligence indoors, across a whole day, and offline.

---

## Inspiration
Accessibility data already exists in OpenStreetMap (kerb heights, tactile paving, audible
signals, surfaces, inclines), but mainstream navigation throws it away and optimises for
distance. The people who most need careful routing get the least of it. They also lose
guidance exactly where it matters most: inside stations and malls, and when the phone has no signal.

## What it does
1. **Least-resistance routing.** Three profiles (wheelchair, blind/cane, low vision), each with its
   own declarative cost model. Steps and raised kerbs *block* a wheelchair. Unmarked crossings
   and silent signals *cost* a blind traveller. Heat exposure counts heavily at 38 °C, while
   shade and air-conditioned links count in your favour. Each route gets an **ease score
   (0–100)**, a **reason ledger** in plain English, a **realistic ETA**, and a **data-confidence**
   score, so the map can say when it doesn't know.
2. **AI day planner.** Speak your schedule. Claude extracts the stops (a rule parser runs
   on-device as fallback). Baseera works out when to *leave*, with a buffer that grows for
   demanding or poorly mapped routes, and speaks nudges through the glasses.
3. **Whole day offline.** One tap downloads the day's street corridor, routes, reports,
   indoor venues and scoring model (~240 KB gzipped). A service worker makes the app load
   with no connection. On-device routing gives the same answers as the server
   (24/24 legs, 564/564 indoor cases, all tested).
4. **Crowdsourced indoor memory.** Walking a building with the glasses records steps and
   heading (dead reckoning). Landmarks are marked by button, voice or camera (Claude vision).
   Walks from many visitors merge into a shared venue graph, and obstacles are confirmed,
   cleared and expire. Guidance is spoken landmark-to-landmark, with clock-face directions for blind users.
5. **Indoor ↔ outdoor in one graph.** A single recorded lift at Business Bay Metro makes a
   platform that OSM only reaches by stairs routable for wheelchairs.
6. **City insights.** The same data serves councils and NGOs: a friction heatmap, a ranked fix
   list (which single barrier reconnects the most street) and mapping targets.
   *Downtown Dubai: wheelchair users can reach 71% of the walkable network, and one footbridge staircase
   cuts off 68.6 km. Berlin-Mitte: 98%.*

## How we built it
- **Python / FastAPI** routing service. The street graph comes straight from the Overpass API
  (we wrote our own graph simplification). The routers are profile A* (Python) and networkx Dijkstra (indoor).
- **One resistance model, two interpreters.** `shared/weights.json` holds declarative rules
  (tag patterns, context gates, block/penalty/multiplier effects) interpreted identically by
  Python and TypeScript. Byte-level parity tests keep them from drifting.
- **Next.js 16 PWA** with MapLibre, IndexedDB, a hand-written service worker, and the
  AI SDK calling Claude through the Vercel AI Gateway for schedule parsing and camera landmarking.
- **Pedestrian dead reckoning** from phone or glasses IMU: peak-based step detection plus a
  circular-mean compass heading, segmented at turns.
- **Two demo cities chosen to stress the model**: data-rich Berlin and data-poor, 38 °C Dubai.

## Challenges
- **Data gaps are the real enemy.** Dubai has kerb data on 3 of 589 crossings. We turned
  missing data into an explicit confidence score and extra buffer time, and the insights page
  points mappers at the worst gaps.
- **Stairs-only islands.** Metro platforms connected only by stairs made routes "start" in the
  wrong place. Profile-aware snapping, plus crowd-recorded lifts, fixed it.
- **Offline must equal online.** Our first offline router disagreed with the server on 2 of 24
  legs. The causes were indoor obstacles not shipped in the bundle, and 0.1 m length rounding
  flipping near-tied routes (2064 s vs 2065 s). It now matches on every leg.
- **Crowd data can be gamed.** A security review found we could be fed "wormhole" lift edges
  and spammed clear-votes. We added geometric plausibility checks, server-decided links,
  hidden identities and write limits.

## Accomplishments
- Routes that explain themselves in one sentence a person can act on.
- Fully offline: reload in airplane mode and the day, the routes and the indoor guidance are all still there.
- Indoor memory that measurably changes outdoor routing.
- A fix list that turns a navigation app's data into a city's to-do list.

## What's next
- Native Android bridge for the Ray-Ban camera (Meta Wearables Device Access Toolkit). Audio
  already reaches the glasses over Bluetooth.
- Device-bound contributor identity, so crowd votes can be trusted at scale.
- Trip sharing with a caregiver, and export of verified fixes as OSM notes.
- Personal calibration of walking/rolling speed from past trips.

## Honest limits (say these before a judge asks)
- Indoor demo venues are **synthesized** traces built from OSM geometry, not real recordings.
- Without an `AI_GATEWAY_API_KEY`, the planner uses the on-device rule parser (fine for the demo phrasing).
- The glasses camera path is a phone-camera stand-in today.

---

## Live demo script (≈3 minutes)

**Before you start (5 min, while online)**
1. `cd services/route && uv run python -m app.seed_venues` (resets obstacle timers so the warnings say "just now").
2. `uv run python -m uvicorn app.main:app --port 8000`
3. `cd apps/web && npm run demo`, then open http://localhost:3100 (landing & HUD preview) and navigate to **/routes** for the Route Lab.
4. Open **/plan**, pick **Downtown Dubai**, press **Plan my day**, then **Save whole day offline**.
   Open **/indoor** and **/insights** once each so they're cached.

**0:00 · The problem (Route Lab `/routes`, Berlin)**
"This is the route a map app gives you from Alexanderplatz to the Altes Museum. For a
wheelchair user it's *impassable*: a raised kerb and a flight of steps. Baseera finds one
that costs one extra minute, and tells you why." Point at the ease score, the ledger and the
data confidence. Press **Speak briefing**.

**0:40 · Same model, different city (Dubai)**
Switch to Downtown Dubai. "It's 38 °C. Baseera prefers shade and air-conditioned links,
and it's honest that Dubai's kerb data is thin: look at the confidence."

**1:05 · Plan the day (/plan)**
"I just say my day." Show the itinerary: leave times, the buffer explanation ("+5 min: route
has unverified accessibility data"). Press **Simulate day** and let one nudge speak:
"Leave in 10 minutes for your 11:00 AM at The Dubai Mall…"

**1:40 · Lose the signal**
Turn on airplane mode (or DevTools → Network → Offline) and **reload**. "The whole day is
still here. Re-plan it with no network and it's re-routed on the phone, with the same answers
the server gives."

**2:05 · Inside the mall (/indoor)**
Pick The Dubai Mall, then **Guide me** to the nearest elevator. "Two visitors walked this
building earlier wearing glasses. They reported a barrier in the lobby, so I'm warned, with their
note: pass on the left." Mention that this is computed on-device, offline.

**2:30 · The city's to-do list (/insights)**
"Flip the data around. In Dubai, wheelchair users can reach 71% of the walkable network. Fix
#1 is a single footbridge staircase that cuts off 68 km. Berlin is at 98%." Click fix #1
to fly to it.

**2:55 · Close**
"Least resistance, not least distance: outdoors, indoors, all day, offline."

---

## Likely judge questions
- **"Where does the data come from?"** OpenStreetMap via Overpass (kerb, tactile_paving,
  traffic_signals:sound, surface, incline, wheelchair, covered/indoor tags), plus crowd reports
  and recorded walks.
- **"How do you know offline routing is right?"** `npm run parity:live` downloads each city ×
  profile bundle and checks every demo leg against the server: 24/24.
  `npm run parity:indoor` covers 564 indoor cases byte-for-byte.
- **"What stops someone faking obstacles?"** Confirmations from different reporters, clear-votes
  that must outnumber them, TTL expiry, per-client write limits, geometric plausibility checks
  on walks. Next comes device attestation.
- **"Why glasses?"** Hands stay free for a cane or wheelchair rims, audio stays private, and the
  camera sees landmarks at eye level for indoor mapping.
