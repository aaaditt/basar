/**
 * Video footage (Meta glasses export, phone video, live camera) -> an indoor trace that the
 * route service's crowdsourced merge (`POST /venues/{id}/traces`) already understands.
 *
 * Pure module (no browser APIs) so it is unit-tested in scripts/videoTrace.test.ts.
 * Position is time-based dead reckoning: coarse on its own, but the server snaps every
 * recognised landmark to the shared map and averages many contributors, which is where
 * accuracy comes from.
 */

export const MAP_LANDMARK_KINDS = [
  "entrance", "exit", "door", "room", "shop", "elevator", "stairs", "escalator", "ramp", "toilet", "desk",
] as const;
export type MapLandmarkKind = (typeof MAP_LANDMARK_KINDS)[number];

export interface MapLandmark {
  kind: MapLandmarkKind;
  label: string;
  room_number: string | null;
  block: string | null;
  side: "left" | "right" | "ahead";
}

/** What /api/eyes returns in mode "map" for one frame. */
export interface MapFrame {
  landmarks: MapLandmark[];
  turn: "left" | "right" | "none";
  level_change: "up" | "down" | null;
  level_via: "elevator" | "stairs" | "escalator" | "ramp" | null;
}

export interface FrameSample { t_s: number; frame: MapFrame }

export type VideoTraceEvent =
  | { type: "walk"; steps: number; heading_deg: number }
  | { type: "landmark"; kind: MapLandmarkKind; label: string; room_number?: string; block?: string; side: "left" | "right" | "ahead" }
  | { type: "level"; delta: number; via: "elevator" | "stairs" | "escalator" | "ramp" };

export interface TraceOptions {
  walkSpeedMps?: number; // typical indoor walking pace
  stepM?: number;        // must match how the server converts steps to metres (DEFAULT_STEP_M)
  startHeadingDeg?: number;
}

const ROOM_RE = /^[A-Za-z0-9.\- ]{1,12}$/;
const clean = (s: string | null | undefined, max: number) => (s ?? "").replace(/[\u0000-\u001f]/g, "").trim().slice(0, max);

/** Stable identity for "the same landmark seen in consecutive frames". */
export function landmarkKey(l: MapLandmark): string {
  const id = l.room_number ? `#${l.room_number.toLowerCase()}` : clean(l.label, 40).toLowerCase();
  return `${l.kind}|${id}`;
}

export function framesToTrace(samples: FrameSample[], opts: TraceOptions = {}): VideoTraceEvent[] {
  const speed = opts.walkSpeedMps ?? 1.2;
  const stepM = opts.stepM ?? 0.7;
  let heading = opts.startHeadingDeg ?? 0;
  let carry = 0; // sub-step remainder so short gaps still add up
  let prevT: number | null = null;
  let lastSeen = new Set<string>();
  const out: VideoTraceEvent[] = [];

  for (const { t_s, frame } of [...samples].sort((a, b) => a.t_s - b.t_s)) {
    if (prevT !== null) {
      const raw = (Math.max(0, t_s - prevT) * speed) / stepM + carry;
      let steps = Math.floor(raw);
      carry = raw - steps;
      while (steps > 0) { // server caps one walk event at 500 steps
        const s = Math.min(steps, 500);
        out.push({ type: "walk", steps: s, heading_deg: heading });
        steps -= s;
      }
    }
    prevT = t_s;

    // A turn seen in this frame applies to the walking that follows it.
    if (frame.turn === "left") heading = (heading + 270) % 360;
    else if (frame.turn === "right") heading = (heading + 90) % 360;

    if (frame.level_change) {
      out.push({ type: "level", delta: frame.level_change === "up" ? 1 : -1, via: frame.level_via ?? "elevator" });
      lastSeen = new Set();
    }

    const seen = new Set<string>();
    for (const l of frame.landmarks) {
      const key = landmarkKey(l);
      seen.add(key);
      if (lastSeen.has(key)) continue; // still in view from the previous frame
      const room = l.room_number && ROOM_RE.test(l.room_number) ? l.room_number : undefined;
      out.push({
        type: "landmark", kind: l.kind, label: clean(l.label, 40) || l.kind, side: l.side,
        ...(room ? { room_number: room } : {}),
        ...(l.block ? { block: clean(l.block, 30) } : {}),
      });
    }
    lastSeen = seen;
  }
  return out;
}

/** Evenly spaced sample times (seconds) across a clip, capped so we stay inside the model rate limit. */
export function sampleTimes(durationS: number, everyS: number, maxFrames: number): number[] {
  if (!(durationS > 0)) return [];
  const n = Math.max(1, Math.min(maxFrames, Math.floor(durationS / everyS) + 1));
  if (n === 1) return [0];
  const gap = Math.max(everyS, durationS / (n - 1));
  return Array.from({ length: n }, (_, i) => Math.min(durationS - 0.05, +(i * gap).toFixed(2)));
}
