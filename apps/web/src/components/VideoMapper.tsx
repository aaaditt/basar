"use client";

import { useEffect, useRef, useState } from "react";
import { postTrace, type TraceSummary, type Venue } from "@/lib/api";
import { framesToTrace, landmarkKey, sampleTimes, type FrameSample, type MapFrame, type MapLandmark } from "@/lib/videoTrace";

const EVERY_S = 1.5;
const MAX_FRAMES = 8; // /api/eyes allows 8 model calls per client per minute
const MAX_BYTES = 380_000;
export const SAMPLE_CLIP = "/samples/glasses-walk.mp4";
const SAMPLE_RESULTS = "/samples/glasses-walk.frames.json"; // saved detections for the sample clip (scripts/bake-sample.ts overwrites it with a real model run)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const mmss = (t: number) => `0:${String(Math.floor(t)).padStart(2, "0")}`;

async function frameAt(video: HTMLVideoElement, t: number, canvas: HTMLCanvasElement): Promise<string> {
  await new Promise<void>((resolve, reject) => {
    const done = () => { video.removeEventListener("seeked", done); resolve(); };
    video.addEventListener("seeked", done);
    video.addEventListener("error", () => reject(new Error("Could not read that video")), { once: true });
    video.currentTime = t;
  });
  const scale = Math.min(1, 960 / (video.videoWidth || 960));
  canvas.width = Math.round((video.videoWidth || 960) * scale);
  canvas.height = Math.round((video.videoHeight || 540) * scale);
  canvas.getContext("2d")!.drawImage(video, 0, 0, canvas.width, canvas.height);
  for (const q of [0.65, 0.5, 0.35]) {
    const url = canvas.toDataURL("image/jpeg", q);
    if (url.length * 0.75 < MAX_BYTES) return url;
  }
  return canvas.toDataURL("image/jpeg", 0.25);
}

async function lookMap(image: string): Promise<MapFrame> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = await fetch("/api/eyes", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ image, mode: "map" }) });
    if (res.status === 429 && attempt === 0) { await new Promise((r) => setTimeout(r, 8000)); continue; }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error ?? `Vision failed (${res.status})`);
    return body as MapFrame;
  }
  throw new Error("Too many requests, try again in a minute");
}

/**
 * Footage -> crowdsourced indoor map. Works with exported Meta glasses clips or any phone
 * video (on phones the picker can also record directly). Frames are sent to the vision model
 * one at a time and never stored; only the landmark trace is contributed.
 */
export default function VideoMapper({ venue, onContributed }: { venue: Venue | null; onContributed: (s: TraceSummary) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [samples, setSamples] = useState<FrameSample[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<TraceSummary | null>(null);
  const [live, setLive] = useState<boolean | null>(null);
  const [replayed, setReplayed] = useState<string | null>(null);
  const [shown, setShown] = useState(false);

  useEffect(() => {
    fetch("/api/eyes").then((r) => r.json()).then((d) => setLive(!!d.enabled)).catch(() => setLive(false));
  }, []);

  const landmarks: MapLandmark[] = [];
  const keys = new Set<string>();
  for (const s of samples) for (const l of s.frame.landmarks) if (!keys.has(landmarkKey(l))) { keys.add(landmarkKey(l)); landmarks.push(l); }

  /** Saved detections for the sample clip, revealed in sync with playback so the demo never depends on the network. */
  const replay = async () => {
    const video = videoRef.current!;
    const rec = await fetch(SAMPLE_RESULTS).then((r) => (r.ok ? r.json() : null)).catch(() => null) as { source?: string; samples: FrameSample[] } | null;
    if (!rec) throw new Error("Vision model unavailable and no saved run of the sample clip.");
    setReplayed(rec.source ?? "Saved run for this clip.");
    const got: FrameSample[] = [];
    for (const [i, s] of rec.samples.entries()) {
      setProgress(`Frame ${i + 1} of ${rec.samples.length} (saved)…`);
      video.currentTime = s.t_s;
      await sleep(700);
      got.push(s); setSamples([...got]);
    }
    return got;
  };

  const analyse = async (src: File | string) => {
    const video = videoRef.current!, canvas = canvasRef.current!;
    setError(null); setDone(null); setSamples([]); setBusy(true); setReplayed(null); setShown(true);
    const isSample = typeof src === "string";
    const url = isSample ? src : URL.createObjectURL(src);
    try {
      video.src = url;
      await new Promise<void>((resolve, reject) => {
        video.onloadedmetadata = () => resolve();
        video.onerror = () => reject(new Error("This browser can't decode that video. Try an MP4."));
      });
      let got: FrameSample[] = [];
      if (isSample && !live) got = await replay();
      else {
        const times = sampleTimes(video.duration, EVERY_S, MAX_FRAMES);
        try {
          for (const [i, t] of times.entries()) {
            setProgress(`Reading frame ${i + 1} of ${times.length}…`);
            const frame = await lookMap(await frameAt(video, t, canvas));
            got.push({ t_s: t, frame });
            setSamples([...got]);
          }
        } catch (e) {
          if (!isSample) throw e;
          setSamples([]); got = await replay(); // live demo safety net: model down or rate-limited
        }
      }
      setProgress(`Found ${got.reduce((n, s) => n + s.frame.landmarks.length, 0)} landmark sightings in ${got.length} frames.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e)); setProgress(null);
    } finally {
      if (!isSample) URL.revokeObjectURL(url);
      setBusy(false);
    }
  };

  const contribute = async () => {
    if (!venue) return;
    setBusy(true); setError(null);
    try {
      const entrance = Object.values(venue.nodes).find((n) => n.kind === "entrance" && n.level === 0);
      const start = entrance ? { node_id: entrance.id } : { lat: venue.anchor.lat, lon: venue.anchor.lon, level: 0 };
      const events = framesToTrace(samples);
      if (!events.some((e) => e.type === "landmark")) throw new Error("No landmarks recognised; try footage that shows door plaques or shop signs.");
      const s = await postTrace(venue.id, { start, events, reporter: "video-mapper" });
      setDone(s); setSamples([]); setProgress(null);
      onContributed(s);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  };

  return (
    <section className="space-y-3 rounded-md border border-ink/20 bg-paper p-3" aria-labelledby="vm-title">
      <h3 id="vm-title" className="font-display text-lg font-semibold">Map from video</h3>
      <p className="text-sm text-ink-2">
        Upload a walk-through from Meta glasses or a phone. We read door numbers, shop signs, lifts and stairs, and merge them into
        the shared map. Frames are not stored.
      </p>
      {!venue && <p className="text-sm font-bold text-ink">Pick a venue first.</p>}
      <label className={`block rounded-md border border-dashed border-ink/40 p-3 text-center text-sm font-bold ${venue && !busy ? "cursor-pointer hover:bg-paper-2" : "opacity-50"}`}>
        {busy && progress ? progress : "Choose or record a video"}
        <input type="file" accept="video/*" capture="environment" className="sr-only" disabled={!venue || busy}
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void analyse(f); }} />
      </label>
      <button onClick={() => void analyse(SAMPLE_CLIP)} disabled={!venue || busy}
        className="w-full rounded-md border border-ink/30 bg-paper px-3 py-2 text-sm font-bold text-ink hover:bg-paper-2 disabled:opacity-50">
        Try the sample Meta glasses clip
      </button>
      <video ref={videoRef} muted playsInline preload="auto" controls={shown && !busy}
        className={shown ? "w-full rounded-md border border-ink/20 bg-ink" : "hidden"} aria-label="Footage being mapped" />
      <canvas ref={canvasRef} className="hidden" />

      {!busy && progress && <p className="text-sm text-ink-2" role="status">{progress}</p>}
      {replayed && <p className="text-xs text-ink-2">Live model unavailable; showing saved detections. {replayed}</p>}
      {samples.length > 0 && (
        <ol className="space-y-1 text-xs" aria-label="Detections per frame">
          {samples.map((s) => (
            <li key={s.t_s} className="flex flex-wrap items-center gap-1">
              <button onClick={() => { if (videoRef.current) videoRef.current.currentTime = s.t_s; }} className="font-mono text-ink-2 underline">{mmss(s.t_s)}</button>
              {s.frame.landmarks.length === 0 && <span className="text-ink-2">nothing identifiable</span>}
              {s.frame.landmarks.map((l) => <span key={landmarkKey(l)} className="rounded bg-teal-2 px-1.5 py-0.5 text-teal">{l.label}</span>)}
              {s.frame.turn !== "none" && <span className="rounded bg-paper-3 px-1.5 py-0.5">turn {s.frame.turn}</span>}
              {s.frame.level_change && <span className="rounded bg-paper-3 px-1.5 py-0.5">{s.frame.level_via ?? "level"} {s.frame.level_change}</span>}
            </li>
          ))}
        </ol>
      )}
      {landmarks.length > 0 && (
        <ul className="max-h-40 space-y-1 overflow-auto text-sm" aria-label="Landmarks found">
          {landmarks.map((l) => (
            <li key={landmarkKey(l)} className="flex justify-between gap-2 border-b border-rule py-0.5">
              <span>{l.label}{l.block ? ` · ${l.block}` : ""}</span><span className="text-ink-2">{l.kind} · {l.side}</span>
            </li>
          ))}
        </ul>
      )}
      {samples.length > 0 && !busy && (
        <button onClick={contribute} className="w-full rounded-md border border-ink bg-saffron px-3 py-2 font-bold text-ink">
          Contribute {landmarks.length} landmarks to the map
        </button>
      )}
      {done && (
        <p className="rounded-md bg-teal-2 p-3 text-sm text-teal" role="status">
          <b>Merged:</b> {done.new_nodes} new landmarks, {done.merged_nodes} confirmed by earlier visitors, {done.new_edges} new paths.
        </p>
      )}
      {error && <p className="text-sm font-bold text-red-700" role="alert">{error}</p>}
    </section>
  );
}
