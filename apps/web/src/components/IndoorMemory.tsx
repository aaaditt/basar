"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  City, Guide, ProfileId, TraceSummary, Venue, VenueSummary,
  createVenue, getCities, getGuide, getVenue, getVenues, getWeights, postTrace,
} from "@/lib/api";
import { guideOffline } from "@/lib/indoorGuide";
import { cacheCities, cacheVenue, cacheWeights, cachedVenues, loadCachedCities, loadWeights, summarize } from "@/lib/venueStore";
import { TraceRecorder, TraceEvent, startSensors } from "@/lib/pdr";
import { parseVoiceCommand } from "@/lib/indoorVoice";
import { speak } from "@/lib/speech";
import FloorPlan from "./FloorPlan";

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

  return (
    <div className="flex min-h-dvh flex-col bg-[#0b0f19] text-slate-100 lg:h-dvh lg:flex-row">
      <aside className="flex w-full flex-col gap-5 overflow-y-auto p-5 lg:w-[480px] lg:shrink-0" aria-label="Indoor memory">
        <header className="flex items-baseline justify-between gap-3">
          <h1 className="text-2xl font-bold tracking-tight">Pathwise <span className="text-amber-400">Indoors</span>
            {offline && <span className="ml-2 align-middle text-xs font-bold text-emerald-300">● offline: saved venues</span>}</h1>
          <nav className="flex gap-3 text-sm text-slate-400"><Link href="/" className="hover:underline">Routes</Link><Link href="/plan" className="hover:underline">Planner</Link><Link href="/insights" className="hover:underline">Insights</Link></nav>
        </header>

        <div className="flex gap-2">
          {cities && Object.entries(cities).map(([id, c]) => (
            <button key={id} aria-pressed={cityId === id} onClick={() => loadCity(id)}
              className={`flex-1 rounded-xl border px-3 py-2.5 font-bold ${cityId === id ? "border-amber-400 bg-amber-400/10" : "border-slate-700"}`}>{c.name}</button>
          ))}
        </div>

        <section aria-label="Venues">
          <h2 className="mb-2 text-sm font-bold uppercase tracking-wider text-slate-400">Venues mapped by visitors</h2>
          <ul className="space-y-2">
            {venues.map((v) => (
              <li key={v.id}>
                <button onClick={() => openVenue(v.id)} aria-pressed={venue?.id === v.id}
                  className={`w-full rounded-xl border p-3 text-left ${venue?.id === v.id ? "border-amber-400 bg-amber-400/5" : "border-slate-800 hover:border-slate-600"}`}>
                  <span className="block font-bold">{v.name}</span>
                  <span className="text-xs text-slate-400">
                    {v.nodes} landmarks · {v.traces} {v.traces === 1 ? "visit" : "visits"} · levels {v.levels.join(", ")}
                    {v.has_step_free_vertical && " · step-free between levels"}
                    {v.active_obstacles > 0 && <span className="text-red-300"> · {v.active_obstacles} live obstacle{v.active_obstacles > 1 ? "s" : ""}</span>}
                  </span>
                </button>
              </li>
            ))}
            {!venues.length && <li className="text-sm text-slate-400">No venues yet. Run <code>uv run python -m app.seed_venues</code> or record one below.</li>}
          </ul>
        </section>

        <div className="grid grid-cols-2 gap-2" role="tablist">
          {(["guide", "record"] as const).map((m) => (
            <button key={m} role="tab" aria-selected={mode === m} onClick={() => setMode(m)}
              className={`rounded-xl border py-2.5 font-bold ${mode === m ? "border-sky-400 bg-sky-400/15 text-sky-200" : "border-slate-700"}`}>
              {m === "guide" ? "Guide me" : "Contribute a walk"}
            </button>
          ))}
        </div>

        {error && <p role="alert" className="rounded-lg border border-red-500/50 bg-red-500/10 p-3 text-sm">{error}</p>}
        <p aria-live="polite" className="sr-only">{status}</p>

        {mode === "guide" && venue && (
          <section className="space-y-3" aria-label="Indoor guidance">
            <div className="grid grid-cols-3 gap-2" role="group" aria-label="Profile">
              {(["wheelchair", "blind", "low_vision"] as ProfileId[]).map((p) => (
                <button key={p} aria-pressed={profile === p} onClick={() => setProfile(p)}
                  className={`rounded-lg border py-2 text-sm font-bold ${profile === p ? "border-amber-400 bg-amber-400 text-[#0b0f19]" : "border-slate-700"}`}>
                  {p === "low_vision" ? "Low vision" : p === "blind" ? "Blind" : "Wheelchair"}</button>
              ))}
            </div>
            <label className="block text-sm">I&apos;m at
              <select value={from} onChange={(e) => setFrom(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2.5">
                {Object.values(venue.nodes).map((n) => <option key={n.id} value={n.id}>{n.label} (level {n.level})</option>)}
              </select>
            </label>
            <label className="block text-sm">Take me to
              <select value={to} onChange={(e) => setTo(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2.5">
                {TARGETS.filter(([k]) => Object.values(venue.nodes).some((n) => n.kind === k)).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </label>
            <button onClick={runGuide} className="w-full rounded-lg bg-amber-400 py-3 font-bold text-[#0b0f19] hover:bg-amber-300">▶ Guide me</button>
            {guide && !guide.found && <p className="rounded-lg border border-orange-500/50 bg-orange-500/10 p-3 text-sm">{guide.reason} Contribute a walk to fix this for everyone.</p>}
            {guide?.found && (
              <ol className="space-y-2 text-sm">
                {guide.start_warnings?.map((w, i) => <li key={`w${i}`} className="rounded-lg border border-red-500/50 bg-red-500/10 p-2 font-bold text-red-200">⚠ {w}</li>)}
                {guide.steps.map((s, i) => (
                  <li key={i} className="rounded-lg border border-slate-800 bg-slate-900/60 p-2">
                    <button className="text-left" onClick={() => speak([s.text, ...s.warnings].join(" "))}>{i + 1}. {s.text}</button>
                    {s.warnings.map((w, k) => <p key={k} className="mt-1 font-bold text-red-300">⚠ {w}</p>)}
                  </li>
                ))}
                <li className="text-xs text-slate-400">About {guide.distance_m} m · built from {venue.traces} visitor recordings
                  {guide.source === "device" && <span className="ml-1 rounded bg-emerald-400/15 px-1.5 py-0.5 font-bold text-emerald-300">computed on this device, no signal needed</span>}</li>
              </ol>
            )}
          </section>
        )}

        {mode === "record" && (
          <section className="space-y-4" aria-label="Record a walk">
            {!venue && (
              <label className="block text-sm">New venue name
                <input value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="e.g. City Clinic, main entrance"
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2.5" />
              </label>
            )}
            {venue && (
              <label className="block text-sm">Starting at
                <select value={recStart} onChange={(e) => setRecStart(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2.5">
                  {Object.values(venue.nodes).map((n) => <option key={n.id} value={n.id}>{n.label} (level {n.level})</option>)}
                  <option value="__new__">Venue entrance point (new start)</option>
                </select>
              </label>
            )}
            <div className="flex flex-wrap gap-2">
              <button onClick={toggleSensors} aria-pressed={sensorsOn} className="rounded-lg border border-slate-700 px-3 py-2 text-sm font-bold aria-pressed:border-emerald-400 aria-pressed:text-emerald-300">{sensorsOn ? "● Sensors on" : "Use phone sensors"}</button>
              <button onClick={toggleVoice} aria-pressed={listening} className="rounded-lg border border-slate-700 px-3 py-2 text-sm font-bold aria-pressed:border-red-400 aria-pressed:text-red-300">{listening ? "● Listening" : "🎤 Voice marks"}</button>
              <button onClick={toggleCamera} aria-pressed={cameraOn} className="rounded-lg border border-slate-700 px-3 py-2 text-sm font-bold aria-pressed:border-sky-400 aria-pressed:text-sky-300">
                {cameraOn ? "● Camera" : "📷 Camera"}{visionEnabled ? " + vision" : ""}</button>
            </div>
            <video ref={video} muted playsInline className={cameraOn ? "w-full rounded-lg" : "hidden"} aria-label="Camera preview" />
            {cameraOn && !visionEnabled && <p className="text-xs text-slate-400">Vision assist is off (no AI key). Mark landmarks by button or voice.</p>}
            {suggestions.length > 0 && (
              <div className="flex flex-wrap gap-2" aria-label="Vision suggestions">
                {suggestions.map((s, i) => (
                  <button key={i} onClick={() => { mark({ type: "landmark", kind: s.kind, label: s.label }); setSuggestions([]); }}
                    className="rounded-full border border-sky-400 px-3 py-1.5 text-sm text-sky-200">+ {s.label} ({s.direction})</button>
                ))}
              </div>
            )}

            <fieldset className="rounded-xl border border-slate-800 p-3">
              <legend className="px-1 text-xs font-bold uppercase tracking-wider text-slate-400">Simulator · heading {Math.round(snap.heading)}° · {snap.totalSteps} steps</legend>
              <div className="grid grid-cols-4 gap-2 text-sm">
                {[["N", 0], ["E", 90], ["S", 180], ["W", 270]].map(([l, h]) => (
                  <button key={l} onClick={() => r.setHeading(h as number)} aria-pressed={Math.round(snap.heading) === h}
                    className="rounded-lg border border-slate-700 py-2 aria-pressed:border-amber-400">Face {l}</button>
                ))}
                <button onClick={() => r.setHeading(snap.heading - 15)} className="rounded-lg border border-slate-700 py-2">↺ 15°</button>
                <button onClick={() => r.setHeading(snap.heading + 15)} className="rounded-lg border border-slate-700 py-2">↻ 15°</button>
                <button onClick={() => r.step(1)} className="rounded-lg border border-slate-700 py-2">+1 step</button>
                <button onClick={() => r.step(10)} className="rounded-lg border border-slate-700 py-2">+10 steps</button>
              </div>
            </fieldset>

            <fieldset>
              <legend className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-400">Mark where you are</legend>
              <div className="grid grid-cols-3 gap-2 text-sm">
                {MARKS.map(([k, l]) => <button key={k} onClick={() => mark({ type: "landmark", kind: k })} className="rounded-lg border border-slate-700 py-2.5 font-bold hover:border-amber-400">{l}</button>)}
                <button onClick={() => mark({ type: "level", delta: 1, via: "elevator" })} className="rounded-lg border border-emerald-600 py-2.5 font-bold text-emerald-300">Lift ↑</button>
                <button onClick={() => mark({ type: "level", delta: -1, via: "elevator" })} className="rounded-lg border border-emerald-600 py-2.5 font-bold text-emerald-300">Lift ↓</button>
                <button onClick={() => mark({ type: "level", delta: 1, via: "stairs" })} className="rounded-lg border border-slate-700 py-2.5 font-bold">Stairs ↑</button>
              </div>
              <div className="mt-2 grid grid-cols-3 gap-2 text-sm">
                {OBSTACLES.map(([k, l]) => <button key={k} onClick={() => mark({ type: "obstacle", kind: k })} className="rounded-lg border border-red-500/60 py-2 font-bold text-red-300">⚠ {l}</button>)}
              </div>
            </fieldset>

            <div>
              <h3 className="mb-1 text-xs font-bold uppercase tracking-wider text-slate-400">This walk ({snap.events.length} events)</h3>
              <ol className="max-h-32 space-y-0.5 overflow-y-auto text-xs text-slate-300">
                {snap.events.map((e, i) => <li key={i}>{e.type === "walk" ? `walk ${e.steps} steps @ ${e.heading_deg}°` : e.type === "level" ? `${e.via} ${e.delta > 0 ? "up" : "down"}` : `${e.type}: ${e.kind}`}</li>)}
              </ol>
            </div>
            <div className="flex gap-2">
              <button onClick={submit} className="flex-1 rounded-lg bg-emerald-400 py-3 font-bold text-[#0b0f19] hover:bg-emerald-300">Share walk with everyone</button>
              <button onClick={() => r.reset()} className="rounded-lg border border-slate-700 px-4">Discard</button>
            </div>
            {summary && (
              <p className="rounded-lg border border-emerald-500/50 bg-emerald-500/10 p-3 text-sm">
                Merged: {summary.new_nodes} new landmarks, {summary.merged_nodes} confirmed
                {summary.drift_corrections_m.length > 0 && ` (drift corrected by up to ${Math.max(...summary.drift_corrections_m)} m)`},
                {" "}{summary.new_edges} new paths, {summary.obstacles_added} new obstacle reports.
              </p>
            )}
          </section>
        )}
      </aside>

      <main className="relative min-h-[60vh] flex-1 overflow-hidden border-t border-slate-800 lg:border-l lg:border-t-0">
        {venue ? (
          <>
            <div className="absolute left-4 top-4 z-10 flex gap-2" role="tablist" aria-label="Level">
              {levels.map((l) => (
                <button key={l} role="tab" aria-selected={level === l} onClick={() => setLevel(l)}
                  className={`rounded-lg border px-3 py-1.5 text-sm font-bold ${level === l ? "border-amber-400 bg-amber-400 text-[#0b0f19]" : "border-slate-700 bg-[#0b0f19]"}`}>Level {l}</button>
              ))}
            </div>
            <div className="h-full p-4 pt-16"><FloorPlan venue={venue} level={level} path={guide?.path} live={live} /></div>
            <p className="absolute bottom-3 left-4 text-xs text-slate-400">Dashed paths: seen once · solid: confirmed by several visitors · red ring: live obstacle · ·N = times confirmed</p>
          </>
        ) : (
          <div className="flex h-full items-center justify-center p-8 text-center text-slate-400">Pick a venue to see its crowdsourced floor plan.</div>
        )}
      </main>
    </div>
  );
}
