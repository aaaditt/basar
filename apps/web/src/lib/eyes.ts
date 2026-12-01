/**
 * "Eyes" mode: the glasses' camera describes the world for a blind or low-vision user.
 * This module is the speech policy — what to say, in what order, and what to skip — kept
 * pure (no React, no browser APIs) so it can be unit-tested (scripts/eyes.test.ts).
 */
export type EyesMode = "guard" | "describe" | "read" | "find";
export type Urgency = "stop" | "caution" | "info";

export type Hazard = { kind: string; clock: number; distance_m: number; urgency: Urgency; say: string };
export type EyesResult = {
  hazards: Hazard[];
  text_read: string[];
  room: { number?: string | null; block?: string | null; floor?: number | null } | null;
  target: { visible: boolean; clock?: number | null; distance_m?: number | null; note?: string | null } | null;
  summary: string;
};

const URGENCY_RANK: Record<Urgency, number> = { stop: 0, caution: 1, info: 2 };

/** 12 → "12 o'clock". Orientation-and-mobility convention: 12 is straight ahead. */
export function clockPhrase(clock: number | null | undefined): string {
  if (!clock || clock < 1 || clock > 12) return "ahead";
  return `${Math.round(clock)} o'clock`;
}

export function distancePhrase(m: number | null | undefined): string {
  if (m == null || !Number.isFinite(m)) return "";
  if (m < 1) return "within arm's reach";
  if (m < 10) return `${Math.round(m)} ${Math.round(m) === 1 ? "metre" : "metres"}`;
  return `about ${Math.round(m / 5) * 5} metres`;
}

/** A stable key so the same hazard seen in consecutive frames is spoken once. */
export function hazardKey(h: Hazard): string {
  const sector = h.clock >= 11 || h.clock <= 1 ? "ahead" : h.clock <= 5 ? "right" : h.clock <= 7 ? "behind" : "left";
  return `${h.kind}:${sector}`;
}

export type Memory = Map<string, number>; // key -> last spoken (ms)

export type Utterance = { text: string; urgency: Urgency; interrupt: boolean; vibrate?: number[] };

/**
 * Turn one model result into what the glasses should say now.
 * - hazards first, most urgent first; "stop" hazards interrupt and vibrate
 * - anything said within `repeatMs` is skipped, except "stop" hazards that got closer
 * - guard mode stays quiet unless something changed; other modes always answer
 */
export function toUtterances(r: EyesResult, mode: EyesMode, mem: Memory, now: number, opts: { repeatMs?: number; target?: string } = {}): Utterance[] {
  const repeatMs = opts.repeatMs ?? 10_000;
  const out: Utterance[] = [];
  const fresh = (key: string) => {
    const t = mem.get(key);
    if (t !== undefined && now - t < repeatMs) return false;
    mem.set(key, now);
    return true;
  };

  const hazards = [...r.hazards].sort((a, b) => URGENCY_RANK[a.urgency] - URGENCY_RANK[b.urgency] || a.distance_m - b.distance_m);
  for (const h of hazards) {
    if (mode === "guard" && h.urgency === "info") continue;
    const close = h.urgency === "stop" && h.distance_m < 2;
    if (!fresh(hazardKey(h)) && !(close && fresh(`${hazardKey(h)}:close`))) continue;
    const where = [clockPhrase(h.clock), distancePhrase(h.distance_m)].filter(Boolean).join(", ");
    const lead = h.urgency === "stop" ? "Stop. " : "";
    out.push({ text: `${lead}${h.say} at ${where}.`, urgency: h.urgency, interrupt: h.urgency === "stop", vibrate: h.urgency === "stop" ? [200, 100, 200] : h.urgency === "caution" ? [120] : undefined });
  }

  if (mode === "find") {
    const name = opts.target ?? "it";
    const t = r.target;
    if (t?.visible) out.push({ text: `${name} at ${[clockPhrase(t.clock), distancePhrase(t.distance_m)].filter(Boolean).join(", ")}.`, urgency: "info", interrupt: false });
    else if (fresh(`find-miss:${name}`)) out.push({ text: `${name} not in view. Turn slowly.`, urgency: "info", interrupt: false });
  }

  if (mode === "read") {
    if (r.text_read.length) out.push({ text: `It says: ${r.text_read.join(". ")}.`, urgency: "info", interrupt: false });
    else out.push({ text: "I can't see any readable text. Hold still and move a little closer.", urgency: "info", interrupt: false });
  }

  if (mode === "guard" || mode === "read") {
    const room = roomPhrase(r.room);
    if (room && (mode === "read" || fresh(`room:${room}`))) out.push({ text: `Sign: ${room}.`, urgency: "info", interrupt: false });
  }

  if (mode === "describe") out.push({ text: r.summary || "I couldn't make out the scene.", urgency: "info", interrupt: false });
  return out;
}

export function roomPhrase(room: EyesResult["room"]): string | null {
  if (!room?.number && !room?.block) return null;
  return [room.number ? `Room ${room.number}` : null, room.block ? (/^block\b/i.test(room.block) ? room.block : `Block ${room.block}`) : null,
    room.floor != null ? `floor ${room.floor}` : null].filter(Boolean).join(", ");
}

/** Beep interval for "find": faster as the target nears 12 o'clock and gets closer. null = silent. */
export function beepInterval(target: EyesResult["target"]): number | null {
  if (!target?.visible || !target.clock) return null;
  const off = Math.min(Math.abs(target.clock % 12), 12 - (target.clock % 12)); // hours away from 12, 0..6
  const near = target.distance_m == null ? 0.5 : Math.max(0, Math.min(1, 1 - target.distance_m / 15));
  return Math.round(150 + off * 150 + (1 - near) * 400);
}

/** Map a spoken phrase to an Eyes command. */
export function parseEyesCommand(phrase: string): { mode: EyesMode | "stop"; target?: string } | null {
  const p = phrase.toLowerCase().trim();
  if (/\b(stop|quiet|pause|be quiet)\b/.test(p)) return { mode: "stop" };
  const find = /\b(?:find|where(?:'s| is)|look for|locate)\s+(?:the\s+|a\s+|an\s+|my\s+)?(.+)$/.exec(p);
  if (find) return { mode: "find", target: find[1].replace(/[.?!]+$/, "").slice(0, 40) };
  if (/\b(read|what does (it|that|this) say|sign)\b/.test(p)) return { mode: "read" };
  if (/\b(describe|what'?s (in front|around|ahead)|what do you see|look)\b/.test(p)) return { mode: "describe" };
  if (/\b(guard|watch|start|walk)\b/.test(p)) return { mode: "guard" };
  return null;
}
