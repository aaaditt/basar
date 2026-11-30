/**
 * Voice output. On a phone paired with Meta Ray-Ban glasses, speechSynthesis plays
 * through the glasses' open-ear speakers over Bluetooth — no SDK required.
 */
export function speak(text: string, opts: { interrupt?: boolean; rate?: number } = {}) {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
  if (opts.interrupt !== false) window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.rate = opts.rate ?? 1;
  window.speechSynthesis.speak(u);
}

export function stopSpeaking() {
  if (typeof window !== "undefined") window.speechSynthesis?.cancel();
}

/** Turn a route into the short briefing the glasses read before departure. */
export function briefing(opts: { ease: number; etaMin: number; summary: string; firstSteps: string[]; confidence: number | null }) {
  const conf =
    opts.confidence === null ? "" : opts.confidence < 0.6 ? " Some accessibility data on this route is unverified; I'll warn you at those points." : "";
  return `Your route has an ease score of ${opts.ease} out of 100 and takes about ${Math.round(opts.etaMin)} minutes. ${opts.summary}${conf} First: ${opts.firstSteps.join(". Then ")}.`;
}
