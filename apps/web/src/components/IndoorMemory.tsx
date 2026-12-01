"use client";

import AppHeader from "@/components/ui/AppHeader";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  City, Guide, ProfileId, TraceSummary, Venue, VenueSummary,
  createVenue, getCities, getGuide, getRoomRoute, getVenue, getVenues, getWeights, postTrace,
} from "@/lib/api";
import { arrivalPhrase, entranceOf, findRoom, guideOffline } from "@/lib/indoorGuide";
import { cacheCities, cacheVenue, cacheWeights, cachedVenues, loadCachedCities, loadWeights, summarize } from "@/lib/venueStore";
import { TraceRecorder, TraceEvent, startSensors } from "@/lib/pdr";
import { parseVoiceCommand } from "@/lib/indoorVoice";
import { speak } from "@/lib/speech";
import FloorPlan from "./FloorPlan";
import VideoMapper from "./VideoMapper";
import dynamic from "next/dynamic";

const VenueMap3D = dynamic(() => import("./VenueMap3D"), { ssr: false });

const TARGETS = [["elevator", "Nearest elevator"], ["destination", "My destination"], ["desk", "Help / reception desk"],
  ["toilet", "Accessible toilet"], ["platform", "Platform"], ["exit", "Exit"], ["entrance", "Entrance"]] as const;
const MARKS = [["entrance", "Entrance"], ["door", "Door"], ["desk", "Desk"], ["gate", "Gate"], ["elevator", "Elevator"],
  ["stairs", "Stairs"], ["toilet", "Toilet"], ["platform", "Platform"], ["destination", "Destination"]] as const;
const OBSTACLES = [["barrier", "Barrier"], ["wet_floor", "Wet floor"], ["crowd", "Crowd"], ["construction", "Works"], ["broken_elevator", "Lift broken"]] as const;
const STEP_M = 0.7;

type SR = { lang: string; continuous: boolean; onresult: (e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void; onend: () => void; start: () => void; stop: () => void };
type Suggestion = { kind: string; label: string; direction: string; confidence: number };

/** Replays recorded events from a start point to preview the walk on the floor plan. */
function preview(events: TraceEvent[], x0: number, y0: number): [number, number][] {
  const pts: [number, number][] = [[x0, y0]];
  let x = x0, y = y0;
  for (const e of events) if (e.type === "walk") {
    const r = (e.heading_deg * Math.PI) / 180;
    x += e.steps * STEP_M * Math.sin(r); y += e.steps * STEP_M * Math.cos(r);
    pts.push([x, y]);
  }
  return pts;
}

export default function IndoorMemory() {
  const [cities, setCities] = useState<Record<string, City> | null>(null);
  const [cityId, setCityId] = useState("dubai-downtown");
  const [venues, setVenues] = useState<VenueSummary[]>([]);
  const [venue, setVenue] = useState<Venue | null>(null);
  const [level, setLevel] = useState(0);
  const [mode, setMode] = useState<"guide" | "record">("guide");
  const [view, setView] = useState<"2d" | "3d">("2d");
  const [profile, setProfile] = useState<ProfileId>("wheelchair");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("elevator");
  const [guide, setGuide] = useState<Guide | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [offline, setOffline] = useState(false);

  // recording state
  // Mutable recorder (fed by sensors/handlers) publishes an immutable snapshot for render.
  const [snap, setSnap] = useState<{ events: TraceEvent[]; heading: number; totalSteps: number }>({ events: [], heading: 0, totalSteps: 0 });
  const [r] = useState(() => {
    const t = new TraceRecorder();
    t.onChange = () => setSnap({ events: [...t.events], heading: t.heading, totalSteps: t.totalSteps });
    return t;
  });
  const [recStart, setRecStart] = useState<string>("__new__");
  const [sensorsOn, setSensorsOn] = useState(false);
  const stopSensors = useRef<(() => void) | null>(null);
  const [listening, setListening] = useState(false);
  const recog = useRef<SR | null>(null);
  const [visionEnabled, setVisionEnabled] = useState(false);
  const [cameraOn, setCameraOn] = useState(false);
  const video = useRef<HTMLVideoElement>(null);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [summary, setSummary] = useState<TraceSummary | null>(null);
  const [newName, setNewName] = useState("");
  const [roomQuery, setRoomQuery] = useState("");
  const [roomNo, setRoomNo] = useState("");

  // Every read falls back to the on-device copy, so guidance keeps working with no signal.
  const loadCity = useCallback(async (id: string) => {
    setCityId(id); setVenue(null); setGuide(null);
    try { setVenues(await getVenues(id)); setOffline(false); }
    catch {
      const local = await cachedVenues(id);
      setVenues(local.map(summarize)); setOffline(true);
      if (!local.length) setError("No connection, and no venues saved on this device for this city yet.");
    }
  }, []);
  useEffect(() => {
    getCities()
      .then((c) => { setCities(c); cacheCities(c); loadCity("dubai-downtown"); })
      .catch(async () => {
        const c = await loadCachedCities();
        if (c) { setCities(c); loadCity("dubai-downtown"); }
        else setError("Routing service unreachable on :8000, and nothing is saved on this device yet.");
      });
    getWeights().then(cacheWeights).catch(() => {});
    fetch("/api/vision").then((res) => res.json()).then((d) => setVisionEnabled(!!d.enabled)).catch(() => {});
  }, [loadCity]);

  const openVenue = useCallback(async (id: string) => {
    let v: Venue | undefined;
    try { v = await getVenue(id); cacheVenue(v); }
    catch { v = (await cachedVenues(cityId)).find((x) => x.id === id); }
    if (!v) { setError("This venue isn't saved on this device."); return; }
    setVenue(v); setGuide(null); setSummary(null); setLevel(0);
    const ent = Object.values(v.nodes).find((n) => n.kind === "entrance") ?? Object.values(v.nodes)[0];
    setFrom(ent?.id ?? ""); setRecStart(ent?.id ?? "__new__");
  }, [cityId]);

  const runGuide = async () => {
    if (!venue || !from) return;
    setError(null);
    try {
      let g: Guide;
      try {
        if (offline) throw new Error("offline");
        g = { ...(await getGuide(venue.id, profile, from, to)), source: "server" };
      } catch (e) {
        // Same algorithm and weights as the server (byte-identical output, see scripts/indoor.test.ts).
        const w = await loadWeights();
        if (!w) throw e;
        g = { ...guideOffline(venue, w, profile, from, to), source: "device" };
      }
      setGuide(g);
      if (!g.found) { speak(g.reason ?? "No accessible path recorded yet."); return; }
      const lines = [...(g.start_warnings ?? []), ...g.steps.flatMap((s) => [s.text, ...s.warnings])];
      speak(lines.join(" "));
      setStatus(lines.join(" "));
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };

  /** Room finder: "Room 204, Block B" -> guidance from the entrance (or from where I am). */
  const findRoomRoute = async () => {
    if (!venue || !roomQuery.trim()) return;
    setError(null);
    try {
      let g: Guide, arrival: string;
      try {
        if (offline) throw new Error("offline");
        const rr = await getRoomRoute(venue.id, profile, roomQuery);
        g = { ...rr, source: "server" }; arrival = rr.arrival;
      } catch (e) {
        const room = findRoom(venue, roomQuery);
        if (!room) {
          const known = Object.values(venue.nodes).filter((n) => n.room_number).map((n) => `${n.block ?? ""} ${n.room_number}`.trim());
          throw new Error(known.length ? `No room matching "${roomQuery}" here yet. Known rooms: ${[...new Set(known)].sort().join(", ")}.` : (e instanceof Error ? e.message : String(e)));
        }
        const w = await loadWeights();
        const start = entranceOf(venue) ?? from;
        if (!w || !start) throw e;
        g = { ...guideOffline(venue, w, profile, start, room), source: "device" };
        arrival = arrivalPhrase(venue.nodes[room]);
      }
      if (g.path?.[0]) setFrom(g.path[0]);
      setGuide(g);
      if (!g.found) { speak(g.reason ?? "No accessible path recorded yet."); return; }
      const lines = [...(g.start_warnings ?? []), ...g.steps.flatMap((s) => [s.text, ...s.warnings]), arrival];
      speak(lines.join(" ")); setStatus(lines.join(" "));
      const last = g.steps.at(-1); if (last) setLevel(last.level);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };

  // ---------------------------------------------------------------- recording
  const mark = (ev: Exclude<TraceEvent, { type: "walk" }>) => {
    r.mark(ev);
    const what = ev.type === "level" ? `${ev.via} ${ev.delta > 0 ? "up" : "down"}` : ev.type === "obstacle" ? `${ev.kind.replace("_", " ")} reported` : `${ev.kind} marked`;
    setStatus(what); speak(what);
    if (ev.type === "level") setLevel((l) => l + ev.delta);
  };

  const toggleSensors = async () => {
    if (sensorsOn) { stopSensors.current?.(); setSensorsOn(false); return; }
    try { stopSensors.current = await startSensors(r); setSensorsOn(true); speak("Step counting on. Walk normally."); }
    catch (e) { setError(`${e instanceof Error ? e.message : e}. Use the simulator controls instead.`); }
  };

  const toggleVoice = () => {
    const W = window as unknown as { SpeechRecognition?: new () => SR; webkitSpeechRecognition?: new () => SR };
    const Ctor = W.SpeechRecognition ?? W.webkitSpeechRecognition;
    if (!Ctor) { setError("Voice commands need Chrome or Edge."); return; }
    if (listening) { recog.current?.stop(); return; }
    const sr = new Ctor();
    sr.lang = "en-US"; sr.continuous = true;
    sr.onresult = (e) => {
      for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) {
        const phrase = e.results[i][0].transcript;
        const ev = parseVoiceCommand(phrase);
        if (ev) mark(ev); else setStatus(`Didn't catch a landmark in "${phrase}"`);
      }
    };
    sr.onend = () => setListening(false);
    recog.current = sr; sr.start(); setListening(true);
    speak("Listening. Say things like elevator, reception desk, going up the stairs, or wet floor.");
  };

  const toggleCamera = async () => {
    if (cameraOn) {
      (video.current?.srcObject as MediaStream | null)?.getTracks().forEach((t) => t.stop());
      setCameraOn(false); return;
    }
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: 640 } });
      if (video.current) { video.current.srcObject = s; await video.current.play(); }
      setCameraOn(true);
    } catch { setError("Camera unavailable or permission denied."); }
  };

  // Vision assist: one frame every 4 s while the camera is on and a model is configured.
  useEffect(() => {
    if (!cameraOn || !visionEnabled) return;
    const id = setInterval(async () => {
      const v = video.current;
      if (!v || !v.videoWidth) return;
      const c = document.createElement("canvas");
      c.width = 512; c.height = Math.round((512 * v.videoHeight) / v.videoWidth);
      c.getContext("2d")!.drawImage(v, 0, 0, c.width, c.height);
      const image = c.toDataURL("image/jpeg", 0.6);
      const res = await fetch("/api/vision", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ image }) });
      if (!res.ok) return;
      const out = await res.json() as { landmarks: Suggestion[]; obstacles: { kind: string; note: string }[] };
      const sug = out.landmarks.filter((l) => l.confidence >= 0.6);
      setSuggestions(sug);
      if (sug[0]) speak(`I see ${sug[0].label} ${sug[0].direction}. Tap to mark it.`, { interrupt: false });
      out.obstacles.forEach((o) => speak(`Possible ${o.kind.replace("_", " ")}: ${o.note}`, { interrupt: false }));
    }, 4000);
    return () => clearInterval(id);
  }, [cameraOn, visionEnabled]);

  const submit = async () => {
    if (!cities) return;
    r.flush();
    if (!r.events.length) { setError("Nothing recorded yet."); return; }
    setError(null);
    try {
      let v = venue;
      if (!v) {
        const pin = Object.values(cities[cityId].demo_points)[0];
        v = await createVenue({ city: cityId, name: newName || "New venue", lat: pin.lat, lon: pin.lon });
      }
      const start = recStart === "__new__" || !v.nodes[recStart]
        ? { lat: v.anchor.lat, lon: v.anchor.lon, level: 0 } : { node_id: recStart };
      const s = await postTrace(v.id, { start, events: r.events, reporter: "demo-user" });
      setSummary(s);
      r.reset();
      await openVenue(v.id);
      setVenues(await getVenues(cityId));
      const msg = `Thanks! ${s.new_nodes} new landmarks, ${s.merged_nodes} confirmed, ${s.obstacles_added} new obstacle reports. The next visitor will benefit.`;
      setStatus(msg); speak(msg);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };

  const startXY = useMemo<[number, number]>(() => {
    const n = venue && recStart !== "__new__" ? venue.nodes[recStart] : null;
    return n ? [n.x, n.y] : [0, 0];
  }, [venue, recStart]);
  const live = mode === "record" ? preview(snap.events, ...startXY) : undefined;
  const levels = venue ? [...new Set(Object.values(venue.nodes).map((n) => n.level))].sort((a, b) => a - b) : [0];

  const btn = "rounded-md border font-bold transition-colors";
  const secondary = "border-ink/30 bg-paper text-ink hover:bg-paper-2";
  const toggle = (on: boolean) => on ? "border-ink bg-saffron text-ink" : secondary;
  const field = "mt-1 w-full rounded-md border border-ink/40 bg-paper px-3 py-2.5 text-base text-ink";

  return (
    <div className="flex min-h-app flex-col bg-paper text-ink lg:h-app lg:flex-row">
      <aside className="flex w-full flex-col gap-6 overflow-y-auto px-5 py-5 lg:w-[470px] lg:shrink-0" aria-label="Indoor memory">
        <AppHeader title="Indoor memory">
          {offline && <span className="rounded-md bg-teal-2 px-2 py-1 text-xs font-bold text-teal">Offline · saved venues</span>}
        </AppHeader>

        <div className="flex gap-2" role="group" aria-label="City">
          {cities && Object.entries(cities).map(([id, c]) => (
            <button key={id} aria-pressed={cityId === id} onClick={() => loadCity(id)}
              className={`flex-1 ${btn} px-3 py-2.5 ${toggle(cityId === id)}`}>{c.name}</button>
          ))}
        </div>

        <section aria-label="Venues">
          <h2 className="eyebrow mb-2">Venues mapped by visitors</h2>
          <ul className="divide-y divide-rule border-y border-rule">
            {venues.map((v) => (
              <li key={v.id}>
                <button onClick={() => openVenue(v.id)} aria-pressed={venue?.id === v.id}
                  className={`flex w-full gap-3 py-3 pr-2 text-left transition-colors ${venue?.id === v.id ? "bg-saffron-2" : "hover:bg-paper-2"}`}>
                  <span aria-hidden="true" className={`w-1 shrink-0 self-stretch ${venue?.id === v.id ? "bg-ink" : "bg-transparent"}`} />
                  <span>
                    <span className="block font-display text-lg font-semibold leading-snug">{v.name}</span>
                    <span className="text-sm text-ink-2">
                      {v.nodes} landmarks · {v.traces} {v.traces === 1 ? "visit" : "visits"} · levels {v.levels.join(", ")}
                      {v.has_step_free_vertical && <span className="text-teal"> · step-free between levels</span>}
                      {v.active_obstacles > 0 && <span className="font-bold text-oxide"> · {v.active_obstacles} live obstacle{v.active_obstacles > 1 ? "s" : ""}</span>}
                    </span>
                  </span>
                </button>
              </li>
            ))}
            {!venues.length && <li className="py-3 text-sm text-ink-2">No venues yet. Run <code className="rounded-sm bg-paper-2 px-1">uv run python -m app.seed_venues</code> or record one below.</li>}
          </ul>
        </section>

        <div className="grid grid-cols-2 border-b-2 border-ink" role="tablist">
          {(["guide", "record"] as const).map((m) => (
            <button key={m} role="tab" aria-selected={mode === m} onClick={() => setMode(m)}
              className={`-mb-0.5 border-b-4 py-2.5 font-bold ${mode === m ? "border-saffron text-ink" : "border-transparent text-ink-2 hover:text-ink"}`}>
              {m === "guide" ? "Guide me" : "Contribute a walk"}
            </button>
          ))}
        </div>

        {error && <p role="alert" className="rounded-md border-l-4 border-oxide bg-oxide-2 p-3 text-sm text-oxide"><b>Problem: </b>{error}</p>}
        <p aria-live="polite" className="sr-only">{status}</p>

        {mode === "guide" && venue && (
          <section className="space-y-4" aria-label="Indoor guidance">
            <div className="grid grid-cols-3 gap-2" role="group" aria-label="Profile">
              {(["wheelchair", "blind", "low_vision"] as ProfileId[]).map((p) => (
                <button key={p} aria-pressed={profile === p} onClick={() => setProfile(p)}
                  className={`${btn} py-2 text-sm ${toggle(profile === p)}`}>
                  {p === "low_vision" ? "Low vision" : p === "blind" ? "Blind" : "Wheelchair"}</button>
              ))}
            </div>
            {Object.values(venue.nodes).some((n) => n.room_number) && (
              <form className="space-y-2 rounded-md border border-ink/30 bg-paper-2 p-3" onSubmit={(e) => { e.preventDefault(); findRoomRoute(); }}>
                <label htmlFor="room-q" className="block text-sm font-bold">Find a room</label>
                <div className="flex gap-2">
                  <input id="room-q" value={roomQuery} onChange={(e) => setRoomQuery(e.target.value)} maxLength={40}
                    placeholder="e.g. Room 204, Block B" className="min-w-0 flex-1 rounded-md border border-ink/40 bg-paper px-3 py-2.5 text-base placeholder:text-ink-2" />
                  <button type="submit" className={`${btn} border-ink bg-ink px-4 text-paper hover:bg-ink/90`}>Go</button>
                </div>
                <p className="text-xs text-ink-2">From the entrance, {profile === "wheelchair" ? "step-free" : "the clearest way"}.
                  Rooms mapped: {[...new Set(Object.values(venue.nodes).filter((n) => n.room_number).map((n) => n.room_number))].sort().join(", ")}</p>
              </form>
            )}
            <label className="block text-sm font-bold">I&apos;m at
              <select value={from} onChange={(e) => setFrom(e.target.value)} className={`${field} font-normal`}>
                {Object.values(venue.nodes).map((n) => <option key={n.id} value={n.id}>{n.label} (level {n.level})</option>)}
              </select>
            </label>
            <label className="block text-sm font-bold">Take me to
              <select value={to} onChange={(e) => setTo(e.target.value)} className={`${field} font-normal`}>
                {TARGETS.filter(([k]) => Object.values(venue.nodes).some((n) => n.kind === k)).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </label>
            <button onClick={runGuide} className={`w-full ${btn} border-ink bg-ink py-3 text-paper hover:bg-ink/90`}>Guide me</button>
            {guide && !guide.found && <p className="rounded-md border-l-4 border-oxide bg-oxide-2 p-3 text-sm text-oxide"><b>No route yet. </b>{guide.reason} Contribute a walk to fix this for everyone.</p>}
            {guide?.found && (
              <ol className="divide-y divide-rule border-y border-rule">
                {guide.start_warnings?.map((w, i) => <li key={`w${i}`} className="my-2 rounded-md border-l-4 border-oxide bg-oxide-2 p-2 text-sm font-bold text-oxide">{w}</li>)}
                {guide.steps.map((s, i) => (
                  <li key={i} className="flex gap-3 py-3">
                    <span aria-hidden="true" className="numeral w-8 shrink-0 text-right text-2xl leading-none text-ink">{i + 1}</span>
                    <div className="min-w-0 flex-1">
                      <button className="rounded-sm text-left text-base leading-snug hover:underline" onClick={() => speak([s.text, ...s.warnings].join(" "))}>
                        <span className="sr-only">{i + 1}. </span>{s.text}</button>
                      {s.warnings.map((w, k) => <p key={k} className="mt-1.5 rounded-md bg-oxide-2 px-2 py-1 text-sm font-bold text-oxide">{w}</p>)}
                    </div>
                  </li>
                ))}
                <li className="py-3 text-sm text-ink-2">About <span className="tabular-nums">{guide.distance_m}</span> m · built from {venue.traces} visitor recordings
                  {guide.source === "device" && <span className="ml-1 mt-1 inline-block rounded-md bg-teal-2 px-1.5 py-0.5 font-bold text-teal">computed on this device, no signal needed</span>}</li>
              </ol>
            )}
          </section>
        )}

        {mode === "record" && (
          <section className="space-y-5" aria-label="Record a walk">
            <VideoMapper venue={venue} onContributed={async (s) => {
              setSummary(s);
              if (venue) { await openVenue(venue.id); setVenues(await getVenues(cityId)); }
              setView("3d");
              speak(`Thanks! ${s.new_nodes} new landmarks, ${s.merged_nodes} confirmed.`);
            }} />
            {!venue && (
              <label className="block text-sm font-bold">New venue name
                <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="e.g. City Clinic, main entrance"
                  className={`${field} font-normal placeholder:text-ink-2`} />
              </label>
            )}
            {venue && (
              <label className="block text-sm font-bold">Starting at
                <select value={recStart} onChange={(e) => setRecStart(e.target.value)} className={`${field} font-normal`}>
                  {Object.values(venue.nodes).map((n) => <option key={n.id} value={n.id}>{n.label} (level {n.level})</option>)}
                  <option value="__new__">Venue entrance point (new start)</option>
                </select>
              </label>
            )}
            <div className="flex flex-wrap gap-2">
              <button onClick={toggleSensors} aria-pressed={sensorsOn} className={`${btn} px-3 py-2 text-sm ${sensorsOn ? "border-teal bg-teal-2 text-teal" : secondary}`}>{sensorsOn ? "● Sensors on" : "Use phone sensors"}</button>
              <button onClick={toggleVoice} aria-pressed={listening} className={`${btn} px-3 py-2 text-sm ${listening ? "border-oxide bg-oxide-2 text-oxide" : secondary}`}>{listening ? "● Listening" : "Voice marks"}</button>
              <button onClick={toggleCamera} aria-pressed={cameraOn} className={`${btn} px-3 py-2 text-sm ${toggle(cameraOn)}`}>
                {cameraOn ? "● Camera" : "Camera"}{visionEnabled ? " + vision" : ""}</button>
            </div>
            <video ref={video} muted playsInline className={cameraOn ? "w-full rounded-md border border-ink" : "hidden"} aria-label="Camera preview" />
            {cameraOn && !visionEnabled && <p className="text-sm text-ink-2">Vision assist is off (no AI key). Mark landmarks by button or voice.</p>}
            {suggestions.length > 0 && (
              <div className="flex flex-wrap gap-2" aria-label="Vision suggestions">
                {suggestions.map((s, i) => (
                  <button key={i} onClick={() => { mark({ type: "landmark", kind: s.kind, label: s.label }); setSuggestions([]); }}
                    className={`${btn} border-ink bg-saffron-2 px-3 py-1.5 text-sm text-ink`}>+ {s.label} ({s.direction})</button>
                ))}
              </div>
            )}

            <fieldset className="border-t border-rule pt-3">
              <legend className="eyebrow pr-2">Simulator · heading <span className="tabular-nums">{Math.round(snap.heading)}°</span> · <span className="tabular-nums">{snap.totalSteps}</span> steps</legend>
              <div className="mt-2 grid grid-cols-4 gap-2 text-sm">
                {[["N", 0], ["E", 90], ["S", 180], ["W", 270]].map(([l, h]) => (
                  <button key={l} onClick={() => r.setHeading(h as number)} aria-pressed={Math.round(snap.heading) === h}
                    className={`${btn} py-2 ${toggle(Math.round(snap.heading) === h)}`}>Face {l}</button>
                ))}
                <button onClick={() => r.setHeading(snap.heading - 15)} className={`${btn} py-2 ${secondary}`}>↺ 15°</button>
                <button onClick={() => r.setHeading(snap.heading + 15)} className={`${btn} py-2 ${secondary}`}>↻ 15°</button>
                <button onClick={() => r.step(1)} className={`${btn} py-2 ${secondary}`}>+1 step</button>
                <button onClick={() => r.step(10)} className={`${btn} py-2 ${secondary}`}>+10 steps</button>
              </div>
            </fieldset>

            <fieldset className="border-t border-rule pt-3">
              <legend className="eyebrow pr-2">Mark where you are</legend>
              <div className="mt-2 grid grid-cols-3 gap-2 text-sm">
                {MARKS.map(([k, l]) => <button key={k} onClick={() => mark({ type: "landmark", kind: k })} className={`${btn} py-2.5 ${secondary}`}>{l}</button>)}
                <button onClick={() => mark({ type: "level", delta: 1, via: "elevator" })} className={`${btn} border-teal bg-teal-2 py-2.5 text-teal`}>Lift ↑</button>
                <button onClick={() => mark({ type: "level", delta: -1, via: "elevator" })} className={`${btn} border-teal bg-teal-2 py-2.5 text-teal`}>Lift ↓</button>
                <button onClick={() => mark({ type: "level", delta: 1, via: "stairs" })} className={`${btn} py-2.5 ${secondary}`}>Stairs ↑</button>
              </div>
              <div className="mt-2 flex gap-2 text-sm">
                <label className="sr-only" htmlFor="room-no">Room number</label>
                <input id="room-no" value={roomNo} onChange={(e) => setRoomNo(e.target.value.replace(/[^A-Za-z0-9.\- ]/g, ""))} maxLength={12} placeholder="Room no., e.g. 204"
                  className="min-w-0 flex-1 rounded-md border border-ink/40 bg-paper px-3 py-2 placeholder:text-ink-2" />
                <button disabled={!roomNo.trim()} onClick={() => { mark({ type: "landmark", kind: "room", label: `Room ${roomNo.trim()}`, room_number: roomNo.trim() }); setRoomNo(""); }}
                  className={`${btn} px-3 py-2 ${secondary} disabled:opacity-50`}>Mark room</button>
              </div>
              <p className="eyebrow mt-4">Report an obstacle</p>
              <div className="mt-2 grid grid-cols-3 gap-2 text-sm">
                {OBSTACLES.map(([k, l]) => <button key={k} onClick={() => mark({ type: "obstacle", kind: k })} className={`${btn} border-oxide/60 bg-oxide-2 py-2 text-oxide hover:border-oxide`}>{l}</button>)}
              </div>
            </fieldset>

            <div className="border-t border-rule pt-3">
              <h3 className="eyebrow mb-1">This walk · <span className="tabular-nums">{snap.events.length}</span> events</h3>
              <ol className="max-h-32 space-y-0.5 overflow-y-auto font-mono text-xs text-ink-2">
                {snap.events.map((e, i) => <li key={i}>{e.type === "walk" ? `walk ${e.steps} steps @ ${e.heading_deg}°` : e.type === "level" ? `${e.via} ${e.delta > 0 ? "up" : "down"}` : `${e.type}: ${e.kind}`}</li>)}
              </ol>
            </div>
            <div className="flex gap-2">
              <button onClick={submit} className={`flex-1 ${btn} border-ink bg-ink py-3 text-paper hover:bg-ink/90`}>Share walk with everyone</button>
              <button onClick={() => r.reset()} className={`${btn} px-4 ${secondary}`}>Discard</button>
            </div>
            {summary && (
              <p className="rounded-md bg-teal-2 p-3 text-sm text-teal">
                <b>Merged: </b>{summary.new_nodes} new landmarks, {summary.merged_nodes} confirmed
                {summary.drift_corrections_m.length > 0 && ` (drift corrected by up to ${Math.max(...summary.drift_corrections_m)} m)`},
                {" "}{summary.new_edges} new paths, {summary.obstacles_added} new obstacle reports.
              </p>
            )}
          </section>
        )}
      </aside>

      <main className="relative min-h-[60vh] flex-1 overflow-hidden border-t border-rule bg-paper-2 lg:border-l lg:border-t-0">
        {venue ? (
          <>
            <div className="absolute left-4 right-4 top-4 z-10 flex flex-wrap items-center gap-2" role="tablist" aria-label="Level">
              {levels.map((l) => (
                <button key={l} role="tab" aria-selected={level === l} onClick={() => setLevel(l)}
                  className={`${btn} px-3 py-1.5 text-sm ${level === l ? "border-ink bg-ink text-paper" : "border-ink bg-paper text-ink hover:bg-paper-3"}`}>Level {l}</button>
              ))}
              <button onClick={() => setView(view === "2d" ? "3d" : "2d")} aria-pressed={view === "3d"}
                className={`${btn} px-3 py-1.5 text-sm ${view === "3d" ? "border-ink bg-saffron text-ink" : "border-ink bg-paper text-ink hover:bg-paper-3"}`}>3D</button>
              <span aria-hidden="true" className="ml-auto hidden font-display text-lg font-semibold italic text-ink-2 sm:inline">{venue.name}</span>
            </div>
            <div className="h-full p-4 pb-14 pt-16">
              {view === "3d" ? <VenueMap3D venue={venue} path={guide?.path} /> : <FloorPlan venue={venue} level={level} path={guide?.path} live={live} />}
            </div>
            <p className="absolute bottom-0 left-0 right-0 border-t border-rule bg-paper-2 px-4 py-2 text-xs text-ink-2">
              <b className="text-ink">Key</b> · dashed path: seen once · solid: confirmed by several visitors · ink-cased saffron: your route · dashed ring: live obstacle · ·N = times confirmed
            </p>
          </>
        ) : (
          <div className="flex h-full items-center justify-center p-8 text-center font-display text-xl text-ink-2">Pick a venue to see its crowdsourced floor plan.</div>
        )}
      </main>
    </div>
  );
}
