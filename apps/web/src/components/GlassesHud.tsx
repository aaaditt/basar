"use client";

import { useEffect, useRef, useState } from "react";
import { hazardLine, hudAt, type Arrow, type HudState, type HudTimeline } from "@/lib/glassesHud";
import { speak, stopSpeaking } from "@/lib/speech";

const ROT: Record<Arrow, number> = { straight: 0, enter: 0, left: -90, right: 90, arrived: 0 };
const pct = (v: number) => `${(v * 100).toFixed(2)}%`;

function ArrowGlyph({ arrow }: { arrow: Arrow }) {
  if (arrow === "arrived") {
    return (
      <svg viewBox="0 0 48 48" className="h-12 w-12" aria-hidden="true">
        <circle cx="24" cy="24" r="16" fill="none" stroke="currentColor" strokeWidth="3" />
        <circle cx="24" cy="24" r="6" fill="currentColor" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 48 48" className="h-12 w-12 transition-transform duration-500" style={{ transform: `rotate(${ROT[arrow]}deg)` }} aria-hidden="true">
      <path d="M24 6 L40 26 H30 V42 H18 V26 H8 Z" fill="currentColor" />
      {arrow === "enter" && <rect x="10" y="44" width="28" height="3" fill="currentColor" />}
    </svg>
  );
}

/**
 * Plays a glasses clip with Baseera's heads-up layer on top: a holographic room-number tag
 * anchored above the door plaque, bracketed obstacles with clock direction and distance,
 * and the next turn — all spoken aloud once, like the real glasses audio.
 */
export default function GlassesHud({ timeline }: { timeline: HudTimeline }) {
  const video = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<HudState>(() => hudAt(timeline, 0));
  const [playing, setPlaying] = useState(false);
  const [sound, setSound] = useState(true);
  const [caption, setCaption] = useState("");
  const spoken = useRef(new Set<string>());
  const stopAt = useRef(-99); // video time of the last STOP warning
  const soundRef = useRef(sound);
  useEffect(() => { soundRef.current = sound; if (!sound) stopSpeaking(); }, [sound]);

  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const v = video.current;
      if (v) {
        const s = hudAt(timeline, v.currentTime);
        setState(s);
        if (!v.paused) {
          const say = (key: string, line: string, interrupt: boolean) => {
            if (spoken.current.has(key)) return;
            spoken.current.add(key);
            setCaption(line);
            // Fresh guidance replaces stale guidance (a late "turn left" is worse than none),
            // but nothing cuts off a STOP warning while it is still being spoken.
            const t = v.currentTime;
            if (interrupt) stopAt.current = t;
            const protect = !interrupt && t - stopAt.current < 2;
            if (soundRef.current) speak(line, { interrupt: !protect, rate: 1.2 });
          };
          if (s.cue) say(`cue${s.cueIndex}`, s.cue.say, false);
          for (const it of s.items) {
            if (it.kind === "room" && !s.cue?.say.toLowerCase().includes(it.label.toLowerCase())) say(`room:${it.id}`, `${it.label.replace("ROOM", "Room")} detected above the door.`, false);
            if (it.kind === "hazard") say(`hz:${it.id}:${it.urgency}`, hazardLine(it), it.urgency === "stop");
          }
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [timeline]);

  const restart = () => {
    const v = video.current;
    if (!v) return;
    stopSpeaking(); spoken.current.clear(); stopAt.current = -99; setCaption("");
    v.currentTime = 0; void v.play();
  };
  const toggle = () => {
    const v = video.current;
    if (!v) return;
    if (v.paused) { if (v.ended || v.currentTime < 0.1) { spoken.current.clear(); } void v.play(); }
    else { v.pause(); stopSpeaking(); }
  };

  const cue = state.cue;
  const stop = state.items.some((i) => i.kind === "hazard" && i.urgency === "stop");

  return (
    <div className="flex flex-col items-center gap-4">
      <style>{`
        @keyframes holo-float { 0%,100% { transform: translate(-50%, -100%) translateY(0) } 50% { transform: translate(-50%, -100%) translateY(-6px) } }
        @keyframes holo-scan { from { background-position: 0 0 } to { background-position: 0 12px } }
        @keyframes hz-pulse { 0%,100% { opacity: 1 } 50% { opacity: .45 } }
        .holo { animation: holo-float 2.4s ease-in-out infinite; }
        .holo-glass { background:
            repeating-linear-gradient(0deg, rgba(120,255,255,.10) 0 1px, transparent 1px 4px),
            linear-gradient(160deg, rgba(90,240,255,.32), rgba(40,140,255,.18));
          animation: holo-scan 1.2s linear infinite;
          box-shadow: 0 0 18px rgba(80,230,255,.75), inset 0 0 14px rgba(160,255,255,.35); }
        .hz-stop { animation: hz-pulse .6s ease-in-out infinite; }
        @media (prefers-reduced-motion: reduce) { .holo, .holo-glass, .hz-stop { animation: none } }
      `}</style>

      <div className="relative aspect-[3/4] w-full max-w-[min(480px,calc(78vh*0.75))] overflow-hidden rounded-[28px] border-4 border-ink bg-black shadow-2xl">
        <video ref={video} src={timeline.clip} poster="/samples/glasses-walk-poster.jpg" playsInline muted preload="auto"
          onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
          className="absolute inset-0 h-full w-full object-cover" aria-label="Footage from Meta glasses walking to Room 215" />

        {/* Edge vignette + stop flash */}
        <div className={`pointer-events-none absolute inset-0 transition-shadow duration-300 ${stop ? "shadow-[inset_0_0_80px_rgba(255,60,40,.75)]" : "shadow-[inset_0_0_60px_rgba(0,0,0,.55)]"}`} />

        {/* Status bar */}
        <div className="pointer-events-none absolute left-3 right-3 top-3 flex items-center justify-between rounded-full bg-black/45 px-3 py-1.5 font-mono text-[11px] tracking-wider text-cyan-200 backdrop-blur-sm">
          <span><span className={`mr-1.5 inline-block h-2 w-2 rounded-full ${playing ? "bg-red-500" : "bg-cyan-300/60"}`} />BASEERA · TO {timeline.destination.toUpperCase()}</span>
          {cue?.remaining_m !== undefined && <span>{cue.remaining_m} m</span>}
        </div>

        {/* Detections */}
        {state.items.map((it) => {
          const [x, y, w, h] = it.box;
          if (it.kind === "room") {
            return (
              <div key={it.id} className="pointer-events-none absolute" style={{ left: pct(x), top: pct(y), width: pct(w), height: pct(h) }}>
                <div className="absolute inset-0 rounded-sm border-2 border-cyan-300 shadow-[0_0_10px_rgba(80,230,255,.9)]" />
                <div className="absolute left-1/2 top-0 h-10 w-px -translate-y-full bg-gradient-to-t from-cyan-300 to-transparent" />
                <div className="holo absolute left-1/2 top-0" style={{ marginTop: "-40px" }}>
                  <div className="holo-glass whitespace-nowrap rounded-lg border border-cyan-200/80 px-4 py-2 text-center text-cyan-50">
                    <div className="font-mono text-2xl font-bold tracking-[0.2em] [text-shadow:0_0_10px_rgba(120,255,255,.9)]">{it.label}</div>
                    {it.sub && <div className="mt-0.5 font-mono text-[10px] uppercase tracking-widest text-cyan-100/90">{it.sub}</div>}
                  </div>
                </div>
              </div>
            );
          }
          const hz = it.kind === "hazard";
          const color = !hz ? "border-cyan-200/80" : it.urgency === "stop" ? "border-red-500" : "border-amber-400";
          const corner = `absolute h-4 w-4 ${color}`;
          return (
            <div key={it.id} className={`pointer-events-none absolute ${hz && it.urgency === "stop" ? "hz-stop" : ""}`} style={{ left: pct(x), top: pct(y), width: pct(w), height: pct(h) }}>
              <span className={`${corner} left-0 top-0 border-l-[3px] border-t-[3px]`} />
              <span className={`${corner} right-0 top-0 border-r-[3px] border-t-[3px]`} />
              <span className={`${corner} bottom-0 left-0 border-b-[3px] border-l-[3px]`} />
              <span className={`${corner} bottom-0 right-0 border-b-[3px] border-r-[3px]`} />
              <span className={`absolute -top-6 left-0 whitespace-nowrap rounded px-1.5 py-0.5 font-mono text-[11px] font-bold ${!hz ? "bg-cyan-300/85 text-black" : it.urgency === "stop" ? "bg-red-600 text-white" : "bg-amber-400 text-black"}`}>
                {hz ? `${it.urgency === "stop" ? "STOP · " : ""}${it.label.toUpperCase()} · ${it.clock} o'clock · ${it.distance_m?.toFixed(1)} m` : it.label}
              </span>
            </div>
          );
        })}

        {/* Next direction */}
        {cue && (
          <div className="pointer-events-none absolute bottom-16 left-1/2 flex -translate-x-1/2 items-center gap-3 rounded-2xl border border-cyan-200/70 bg-black/50 py-2 pl-2 pr-4 text-cyan-100 backdrop-blur-sm shadow-[0_0_16px_rgba(80,230,255,.45)]">
            <span className="text-cyan-300"><ArrowGlyph arrow={cue.arrow} /></span>
            <span className="font-mono text-lg font-bold uppercase tracking-wide">{cue.text}</span>
          </div>
        )}

        {/* Caption of what was just spoken */}
        <p className="pointer-events-none absolute bottom-3 left-3 right-3 rounded-lg bg-black/60 px-3 py-1.5 text-center text-sm text-white" aria-live="polite">
          {caption ? <>🔊 {caption}</> : "Press play: Baseera guides you to Room 215"}
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-center gap-2">
        <button onClick={toggle} className="rounded-md border border-ink bg-saffron px-5 py-2 font-bold text-ink">{playing ? "Pause" : "Play with audio"}</button>
        <button onClick={restart} className="rounded-md border border-ink/30 bg-paper px-4 py-2 font-bold text-ink hover:bg-paper-2">Restart</button>
        <button onClick={() => setSound(!sound)} aria-pressed={sound} className="rounded-md border border-ink/30 bg-paper px-4 py-2 font-bold text-ink hover:bg-paper-2">
          Voice {sound ? "on" : "off"}
        </button>
      </div>
      <p className="max-w-md text-center text-xs text-ink-2">{timeline.source}</p>
    </div>
  );
}
