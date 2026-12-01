"use client";

import AppHeader from "@/components/ui/AppHeader";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ProfileId } from "@/lib/api";
import { EyesMode, EyesResult, Memory, beepInterval, parseEyesCommand, roomPhrase, toUtterances } from "@/lib/eyes";
import { speak, stopSpeaking } from "@/lib/speech";

type SR = { lang: string; continuous: boolean; onresult: (e: { resultIndex: number; results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void; onend: () => void; start: () => void; stop: () => void };
type Line = { t: number; text: string; urgency: "stop" | "caution" | "info" };

const GUARD_MS = 2500;
const FIND_MS = 2000;

/** Grab the current camera frame as a small JPEG (fits the 400 KB API limit with room to spare). */
function grab(v: HTMLVideoElement | null): string | null {
  if (!v || !v.videoWidth) return null;
  const c = document.createElement("canvas");
  c.width = 640; c.height = Math.round((640 * v.videoHeight) / v.videoWidth);
  c.getContext("2d")!.drawImage(v, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.65);
}

export default function Eyes() {
  const video = useRef<HTMLVideoElement>(null);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [cameraOn, setCameraOn] = useState(false);
  const [mode, setMode] = useState<EyesMode | null>(null); // continuous mode: guard or find
  const [target, setTarget] = useState("");
  const [profile, setProfile] = useState<ProfileId>("blind");
  const [busy, setBusy] = useState(false);
  const [lines, setLines] = useState<Line[]>([]);
  const [last, setLast] = useState<EyesResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [listening, setListening] = useState(false);
  const [online, setOnline] = useState(true);
  const inFlight = useRef(false);
  const mem = useRef<Memory>(new Map());
  const recog = useRef<SR | null>(null);
  const audio = useRef<AudioContext | null>(null);

  useEffect(() => {
    fetch("/api/eyes").then((r) => r.json()).then((d) => setEnabled(!!d.enabled)).catch(() => setEnabled(false));
    const on = () => setOnline(navigator.onLine);
    on(); window.addEventListener("online", on); window.addEventListener("offline", on);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", on); };
  }, []);

  const say = useCallback((text: string, urgency: Line["urgency"] = "info", interrupt = false) => {
    speak(text, { interrupt });
    setLines((l) => [{ t: Date.now(), text, urgency }, ...l].slice(0, 12));
  }, []);

  const startCamera = useCallback(async () => {
    if (cameraOn) return true;
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: 1280 }, audio: false });
      if (video.current) { video.current.srcObject = s; await video.current.play(); }
      setCameraOn(true); setError(null);
      return true;
    } catch { setError("Camera unavailable or permission denied."); say("I can't open the camera."); return false; }
  }, [cameraOn, say]);

  const stopAll = useCallback(() => {
    (video.current?.srcObject as MediaStream | null)?.getTracks().forEach((t) => t.stop());
    if (video.current) video.current.srcObject = null;
    setCameraOn(false); setMode(null); stopSpeaking();
  }, []);

  /** Send the current frame and speak the result. */
  const look = useCallback(async (m: EyesMode, tgt?: string) => {
    if (inFlight.current) return;
    if (!navigator.onLine) { say("Eyes needs a connection. Indoor and outdoor guidance still work offline."); return; }
    const image = grab(video.current);
    if (!image) return;
    inFlight.current = true; setBusy(true);
    try {
      const res = await fetch("/api/eyes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ image, mode: m, target: tgt, profile }) });
      if (!res.ok) {
        const msg = res.status === 429 ? "Slow down a moment." : res.status === 503 ? "Eyes is not configured on this server." : "I couldn't see that clearly. Try again.";
        if (m !== "guard") say(msg);
        return;
      }
      const r = await res.json() as EyesResult;
      setLast(r);
      const us = toUtterances(r, m, mem.current, Date.now(), { target: tgt });
      for (const u of us) {
        if (u.vibrate && "vibrate" in navigator) navigator.vibrate(u.vibrate);
        say(u.text, u.urgency, u.interrupt);
      }
    } catch { if (m !== "guard") say("Connection problem."); }
    finally { inFlight.current = false; setBusy(false); }
  }, [profile, say]);

  // Continuous modes: guard (safety scan) and find (search with beeps).
  useEffect(() => {
    if (!cameraOn || (mode !== "guard" && mode !== "find")) return;
    const id = setInterval(() => look(mode, mode === "find" ? target : undefined), mode === "guard" ? GUARD_MS : FIND_MS);
    return () => clearInterval(id);
  }, [cameraOn, mode, target, look]);

  // Find mode: beep faster as the target comes to 12 o'clock and gets closer.
  const interval = mode === "find" ? beepInterval(last?.target ?? null) : null;
  useEffect(() => {
    if (interval == null) return;
    const ctx = (audio.current ??= new AudioContext());
    const id = setInterval(() => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = 880; g.gain.value = 0.15;
      o.connect(g).connect(ctx.destination);
      o.start(); o.stop(ctx.currentTime + 0.06);
    }, interval);
    return () => clearInterval(id);
  }, [interval]);

  const run = useCallback(async (m: EyesMode | "stop", tgt?: string) => {
    if (m === "stop") { setMode(null); stopSpeaking(); say("Paused."); return; }
    if (!(await startCamera())) return;
    mem.current.clear();
    if (m === "guard") { setMode("guard"); say("Watching the way ahead. I'll only speak when something matters."); return; }
    if (m === "find") {
      const t = (tgt ?? target).trim();
      if (!t) { say("What should I look for?"); return; }
      setTarget(t); setMode("find"); setLast(null); say(`Looking for ${t}. Turn slowly.`); return;
    }
    setMode(null);
    // Give the camera a moment to expose on first open.
    setTimeout(() => look(m), video.current?.videoWidth ? 0 : 600);
  }, [look, say, startCamera, target]);

  const toggleVoice = () => {
    const W = window as unknown as { SpeechRecognition?: new () => SR; webkitSpeechRecognition?: new () => SR };
    const Ctor = W.SpeechRecognition ?? W.webkitSpeechRecognition;
    if (!Ctor) { setError("Voice commands need Chrome or Edge."); return; }
    if (listening) { recog.current?.stop(); return; }
    const sr = new Ctor();
    sr.lang = "en-US"; sr.continuous = true;
    sr.onresult = (e) => {
      for (let i = e.resultIndex; i < e.results.length; i++) if (e.results[i].isFinal) {
        const cmd = parseEyesCommand(e.results[i][0].transcript);
        if (cmd) run(cmd.mode, cmd.target);
      }
    };
    sr.onend = () => setListening(false);
    recog.current = sr; sr.start(); setListening(true);
    speak("Listening. Say: what's in front of me, read this, find room 204, watch the way, or stop.");
  };

  useEffect(() => () => { recog.current?.stop(); audio.current?.close(); }, []);

  const btn = "rounded-md border font-bold transition-colors disabled:opacity-50";
  const big = `${btn} flex min-h-20 flex-col items-center justify-center gap-0.5 px-3 py-3 text-lg`;
  const idle = "border-ink/30 bg-paper text-ink hover:bg-paper-2";
  const room = roomPhrase(last?.room ?? null);

  return (
    <div className="mx-auto flex min-h-app max-w-3xl flex-col gap-5 bg-paper px-5 py-5 text-ink">
      <AppHeader title="Eyes">
        {cameraOn && <span className="rounded-md bg-oxide-2 px-2 py-1 text-xs font-bold text-oxide" role="status">● Camera on · frames not stored</span>}
      </AppHeader>
      <p className="-mt-2 text-base text-ink-2">The glasses&apos; camera looks for you: it warns about hazards in your path, reads signs and room numbers,
        and helps you find a door, a lift or Room 204. Everything is spoken through the glasses.</p>

      {enabled === false && <p role="alert" className="rounded-md border-l-4 border-oxide bg-oxide-2 p-3 text-sm text-oxide"><b>Eyes is off. </b>The server has no AI key (AI_GATEWAY_API_KEY). Routing and indoor guidance still work.</p>}
      {!online && <p role="alert" className="rounded-md border-l-4 border-oxide bg-oxide-2 p-3 text-sm text-oxide"><b>No connection. </b>Eyes needs the network; your offline day bundle and indoor guidance keep working.</p>}
      {error && <p role="alert" className="rounded-md border-l-4 border-oxide bg-oxide-2 p-3 text-sm text-oxide"><b>Problem: </b>{error}</p>}

      <div className="grid grid-cols-3 gap-2" role="group" aria-label="Who is using Eyes">
        {(["blind", "low_vision", "wheelchair"] as ProfileId[]).map((p) => (
          <button key={p} aria-pressed={profile === p} onClick={() => setProfile(p)}
            className={`${btn} py-2 text-sm ${profile === p ? "border-ink bg-saffron text-ink" : idle}`}>
            {p === "low_vision" ? "Low vision" : p === "blind" ? "Blind" : "Wheelchair"}</button>
        ))}
      </div>

      <div className="relative overflow-hidden rounded-md border border-ink bg-ink">
        <video ref={video} muted playsInline aria-label="Camera view" className={`aspect-video w-full object-cover ${cameraOn ? "" : "opacity-0"}`} />
        {!cameraOn && <div className="absolute inset-0 flex items-center justify-center p-6 text-center font-display text-xl text-paper/80">Camera off. Pick an action below to start.</div>}
        {cameraOn && mode && (
          <span className="absolute left-3 top-3 rounded-md bg-saffron px-2 py-1 text-sm font-bold text-ink">
            {mode === "guard" ? "Watching the way" : `Finding: ${target}`}{busy ? " · looking…" : ""}</span>
        )}
        {cameraOn && room && <span className="absolute bottom-3 left-3 rounded-md bg-paper px-2 py-1 text-sm font-bold text-ink">{room}</span>}
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <button onClick={() => (mode === "guard" ? run("stop") : run("guard"))} aria-pressed={mode === "guard"} disabled={enabled === false}
          className={`${big} ${mode === "guard" ? "border-ink bg-saffron text-ink" : idle}`}>
          <span aria-hidden="true">⛨</span>{mode === "guard" ? "Watching" : "Watch the way"}</button>
        <button onClick={() => run("describe")} disabled={enabled === false || busy} className={`${big} ${idle}`}><span aria-hidden="true">◉</span>What&apos;s ahead?</button>
        <button onClick={() => run("read")} disabled={enabled === false || busy} className={`${big} ${idle}`}><span aria-hidden="true">¶</span>Read this</button>
        <button onClick={toggleVoice} aria-pressed={listening} className={`${big} ${listening ? "border-oxide bg-oxide-2 text-oxide" : idle}`}>
          <span aria-hidden="true">●</span>{listening ? "Listening" : "Voice"}</button>
      </div>

      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); run("find", target); }}>
        <label className="sr-only" htmlFor="eyes-find">Find</label>
        <input id="eyes-find" value={target} onChange={(e) => setTarget(e.target.value)} maxLength={40} placeholder="Find… e.g. Room 204, lift, exit door"
          className="min-w-0 flex-1 rounded-md border border-ink/40 bg-paper px-3 py-3 text-base placeholder:text-ink-2" />
        <button type="submit" disabled={enabled === false} className={`${btn} border-ink bg-ink px-5 text-paper hover:bg-ink/90`}>{mode === "find" ? "Finding" : "Find"}</button>
        {(mode || cameraOn) && <button type="button" onClick={stopAll} className={`${btn} px-4 ${idle}`}>Stop</button>}
      </form>

      <section aria-label="What Eyes said">
        <h2 className="eyebrow mb-2">Heard through the glasses</h2>
        <ol aria-live="polite" className="divide-y divide-rule border-y border-rule">
          {lines.map((l) => (
            <li key={l.t + l.text} className={`py-2 text-base ${l.urgency === "stop" ? "font-bold text-oxide" : l.urgency === "caution" ? "text-oxide" : ""}`}>{l.text}</li>
          ))}
          {!lines.length && <li className="py-2 text-sm text-ink-2">Nothing yet.</li>}
        </ol>
      </section>
    </div>
  );
}
