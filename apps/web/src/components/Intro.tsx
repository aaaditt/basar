"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Opening sequence + first-run onboarding.
 *
 * 1. Splash (once per browser session): black screen, بصيرة is drawn stroke by stroke in
 *    saffron, fills in, then "Baseera" and the tagline rise; the curtain lifts to the app.
 *    Server-rendered so there is no flash of the page underneath; an inline script in the
 *    layout marks returning sessions (`intro-seen`) so CSS hides it before first paint.
 * 2. Onboarding (once per device): four short cards introducing the product.
 *
 * Accessible: skippable at every point, Escape works, reduced-motion users get a short static
 * version, the splash is announced once, and the onboarding is a labelled modal dialog.
 */
const SESSION_KEY = "baseera:intro";
const ONBOARD_KEY = "baseera:onboarded";

const STEPS = [
  { n: "01", title: "Least resistance, not least distance",
    body: "Pick a profile: wheelchair, blind or low vision. Baseera scores every street for you, avoids raised kerbs, steps and unmarked crossings, and explains each choice with an ease score and plain-language reasons.",
    glyph: "M6 40 C 20 38, 22 24, 30 20 S 40 8, 42 6" },
  { n: "02", title: "Your day, planned around you",
    body: "Say your schedule out loud. Baseera works out when to leave, adds buffer time for hard or poorly mapped routes, and nudges you through your glasses: “Leave in 10 minutes for your 11:00.”",
    glyph: "M24 6 A18 18 0 1 0 24.01 6 M24 14 V24 L31 29" },
  { n: "03", title: "Indoors, mapped by people like you",
    body: "Stations and malls are where maps go blank. Visitors wearing glasses record walks that merge into a shared indoor map, with live obstacles like a barrier across the lobby.",
    glyph: "M8 40 V14 L24 6 L40 14 V40 M18 40 V26 H30 V40" },
  { n: "04", title: "No signal? Still guided.",
    body: "One tap saves the whole day to your phone: streets, routes, indoor maps and the scoring model. Routing and indoor guidance keep working in airplane mode.",
    glyph: "M8 20 Q24 6 40 20 M14 27 Q24 18 34 27 M20 34 Q24 30 28 34 M6 42 L42 6" },
] as const;

type Phase = "splash" | "leaving" | "onboard" | "done";

export default function Intro() {
  const [phase, setPhase] = useState<Phase>("splash");
  const [step, setStep] = useState(0);
  const dialog = useRef<HTMLDivElement>(null);

  const afterSplash = useCallback(() => {
    try { sessionStorage.setItem(SESSION_KEY, "1"); } catch {}
    let onboarded = false;
    try { onboarded = localStorage.getItem(ONBOARD_KEY) === "1"; } catch {}
    setPhase(onboarded ? "done" : "onboard");
  }, []);

  const finishOnboarding = useCallback(() => {
    try { localStorage.setItem(ONBOARD_KEY, "1"); } catch {}
    setPhase("done");
  }, []);

  // Splash timeline (timers only: no synchronous state changes inside the effect).
  useEffect(() => {
    const seen = document.documentElement.classList.contains("intro-seen");
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const lift = seen ? 0 : reduce ? 900 : 3600;
    const t1 = setTimeout(() => setPhase((p) => (p === "splash" ? "leaving" : p)), lift);
    const t2 = setTimeout(afterSplash, seen ? 0 : lift + 750);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, [afterSplash]);

  // Keyboard: Escape skips; Tab stays inside the onboarding dialog.
  useEffect(() => {
    if (phase === "done") return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { if (phase === "onboard") finishOnboarding(); else afterSplash(); }
      if (e.key === "Tab" && phase === "onboard" && dialog.current) {
        const f = dialog.current.querySelectorAll<HTMLElement>("button");
        if (!f.length) return;
        const first = f[0], last = f[f.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase, afterSplash, finishOnboarding]);

  // Move focus into the dialog when it opens and on each step.
  useEffect(() => {
    if (phase === "onboard") dialog.current?.querySelector<HTMLElement>("[data-primary]")?.focus();
  }, [phase, step]);

  if (phase === "done") return null;

  if (phase === "splash" || phase === "leaving") {
    return (
      <div className={`intro-splash ${phase === "leaving" ? "intro-leaving" : ""}`} role="status" aria-label="Baseera is loading">
        <svg className="intro-mark" viewBox="0 0 600 260" aria-hidden="true">
          <text x="300" y="175" textAnchor="middle" className="intro-ar" lang="ar" direction="rtl">بصيرة</text>
        </svg>
        <p className="intro-word" aria-hidden="true">Baseera</p>
        <p className="intro-tag" aria-hidden="true">Least resistance, not least distance.</p>
        <button type="button" className="intro-skip" onClick={afterSplash}>Skip intro</button>
      </div>
    );
  }

  const s = STEPS[step];
  const last = step === STEPS.length - 1;
  return (
    <div className="intro-scrim" role="presentation">
      <div ref={dialog} role="dialog" aria-modal="true" aria-labelledby="onb-title" aria-describedby="onb-body"
        className="intro-card w-[min(92vw,560px)] rounded-md border border-ink bg-paper p-7 text-ink shadow-[8px_8px_0_#16181d]">
        <div className="flex items-baseline justify-between">
          <span className="eyebrow">Welcome to Baseera · {s.n} / 0{STEPS.length}</span>
          <button type="button" onClick={finishOnboarding} className="text-sm text-ink-2 underline underline-offset-4 hover:text-ink">Skip</button>
        </div>
        <svg viewBox="0 0 48 48" className="mt-6 h-14 w-14" aria-hidden="true" key={s.n}>
          <path d={s.glyph} fill="none" stroke="#16181d" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="intro-glyph" />
        </svg>
        <h2 id="onb-title" className="mt-4 font-display text-[1.75rem] font-semibold leading-tight">{s.title}</h2>
        <p id="onb-body" className="mt-3 text-base leading-relaxed text-ink-2">{s.body}</p>
        <div className="mt-6 flex items-center gap-1.5" aria-hidden="true">
          {STEPS.map((x, i) => <span key={x.n} className={`h-1.5 rounded-full transition-all ${i === step ? "w-8 bg-ink" : "w-3 bg-rule"}`} />)}
        </div>
        <div className="mt-6 flex justify-between gap-3">
          <button type="button" onClick={() => setStep((v) => Math.max(0, v - 1))} disabled={step === 0}
            className="rounded-md border border-ink/30 px-4 py-2.5 font-bold disabled:opacity-40">Back</button>
          <button type="button" data-primary onClick={() => (last ? finishOnboarding() : setStep((v) => v + 1))}
            className="rounded-md bg-ink px-5 py-2.5 font-bold text-paper hover:bg-ink/90">
            {last ? "Start exploring" : "Next"}
          </button>
        </div>
      </div>
    </div>
  );
}
