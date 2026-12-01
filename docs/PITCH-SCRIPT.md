# Baseera: 5-minute pitch script

Two speakers. About 130 words per minute, so roughly 650 words in total. Timings are cumulative.
**A** = Aadit, **K** = Abhishekh. Slide numbers match `pitch/Baseera-pitch.pptx` (13 slides).

---

### 1 · Title (A) · 0:00–0:15
"This is Baseera, Arabic for insight, the kind of sight that doesn't need eyes.
We built a navigation companion for blind, low-vision and wheelchair users, and we built it for Dubai."

### 2 · The problem (A) · 0:15–0:50
"Every map app optimises distance. For a wheelchair user the shortest route from Alexanderplatz to the Altes Museum is impassable: a raised kerb, then a flight of steps.
And guidance vanishes exactly where it's needed: underground, inside stations and malls.
The frustrating part is that the data often exists. OpenStreetMap records kerb heights, tactile paving and audible signals. Mainstream navigation throws it away."

### 3 · Who it's for (K) · 0:50–1:15
"So we built three cost models, not one. Steps block a wheelchair outright. For a blind traveller, unmarked crossings and silent signals cost, and directions come by clock face. Low vision gets its own model, tuned for rain and darkness.
And we run it on smart glasses: hands free for the cane or the wheels, audio in your ear, and a camera at eye level."

### 4 · The solution (K) · 1:15–1:40
"Baseera covers the whole day. Least-resistance routes with an ease score and a plain-English reason. A day planner you just talk to. A crowdsourced indoor map for stations, malls and campuses. And it all works offline."

### 5 · AI and data (K) · 1:40–2:05
"The intelligence is the product. A resistance model scores every street per profile, using live context like 38-degree heat. Claude reads spoken schedules and camera frames. Graph analytics ranks which single barrier, if fixed, reconnects the most of the city.
And it's tested: Python and TypeScript tests, and the offline router matches the server on every leg."

### 6 · Demo: routes, Berlin (A) · 2:05–2:25
"Here's the route lab. Wheelchair profile: the shortest route is impassable; ours adds one minute and explains every crossing it avoided."

### 7 · Demo: day planner, Dubai (A) · 2:25–2:40
"In Dubai the planner reads a spoken day and times each leave-by around the heat, with extra buffer where the map is thin."

### 8 · Demo: indoor memory (K) · 2:40–3:00
"Indoors, every visitor's walk merges into a shared map. Two people walk the same corridor and the landmark is confirmed, not duplicated. Now the next person can be guided to the lift."

### 9 · Demo: Eyes, real glasses footage (A) · 3:00–3:45
*(Play the embedded video, or open baseera-gules.vercel.app/glasses. Turn the volume up.)*
"This is real footage from Meta glasses on our campus. Baseera says go straight, then turn right. It reads the plaque above the door and pins Room 215 in view as a hologram.
Inside, it spots the chair in the path: stop, chair at twelve o'clock, one metre, step right.
And those 26 seconds of video just added Room 215 to the shared indoor map for the next visitor."

### 10 · City insights (K) · 3:45–4:10
"Flip the same data and it's a planning tool for the city. In Downtown Dubai, 71 percent of the walkable network is reachable by wheelchair. One footbridge staircase cuts off 68 kilometres; that's fix number one.
And Dubai has kerb data on only 3 of 589 crossings, which is exactly why Baseera crowdsources it."

### 11 · Architecture (K) · 4:10–4:30
"One resistance model, two interpreters: a Python service and an on-device TypeScript router, kept in sync by parity tests. Next.js, FastAPI, OpenStreetMap and Claude through the Vercel AI Gateway, deployed on Vercel."

### 12 · What's next (A) · 4:30–4:50
"Next: a native Ray-Ban camera bridge, trusted contributor identity, caregiver trip sharing, and sending verified fixes back to OpenStreetMap.
And we're honest about limits: the glasses overlay in this demo is placed by hand on a real clip, and live mode runs the vision model frame by frame."

### 13 · Close (A and K) · 4:50–5:00
**A:** "Least resistance, not least distance."
**K:** "Baseera. Thank you."

---

**If you run long:** cut slide 7 (say one line on 6 instead) and shorten slide 5 to its first sentence.
**Likely questions:** see the judge Q&A in `docs/SUBMISSION.md`.
