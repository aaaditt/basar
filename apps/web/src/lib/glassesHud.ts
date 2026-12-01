/**
 * Glasses HUD: what the wearer sees and hears while Baseera guides them, as a timeline
 * over a recorded clip. Pure module (no browser APIs), tested in scripts/glassesHud.test.ts.
 *
 * Boxes are normalised to the video frame: [x, y, w, h] in 0..1 from the top-left.
 */

export type Box = [number, number, number, number];
export type Arrow = "straight" | "left" | "right" | "enter" | "arrived";

export interface Track {
  id: string;
  kind: "room" | "hazard" | "info";
  label: string;              // "ROOM 215", "Chair", "Door handle"
  sub?: string;               // hologram subtitle
  end: number;                // seconds; hidden after this
  keys: { t: number; box: Box; distance_m?: number; urgency?: "stop" | "caution" | "info" }[];
}

export interface Cue { t: number; arrow: Arrow; text: string; say: string; remaining_m?: number }

export interface HudTimeline {
  clip: string;
  destination: string;
  source: string;             // provenance, shown on screen
  tracks: Track[];
  cues: Cue[];
}

export interface HudItem { id: string; kind: Track["kind"]; label: string; sub?: string; box: Box; distance_m?: number; urgency?: "stop" | "caution" | "info"; clock: number }
export interface HudState { items: HudItem[]; cue: Cue | null; cueIndex: number }

const lerp = (a: number, b: number, k: number) => a + (b - a) * k;

/** Clock direction (12 = ahead) from where something sits horizontally in a wide-angle glasses frame (~100 degree FOV). */
export function clockFromX(cx: number): number {
  const deg = (cx - 0.5) * 100;
  const c = Math.round(12 + deg / 30);
  return c > 12 ? c - 12 : c < 1 ? c + 12 : c;
}

export function hudAt(tl: HudTimeline, t: number): HudState {
  const items: HudItem[] = [];
  for (const tr of tl.tracks) {
    const k = tr.keys;
    if (!k.length || t < k[0].t || t > tr.end) continue;
    let i = k.length - 1;
    while (i > 0 && k[i].t > t) i--;
    const a = k[i], b = k[Math.min(i + 1, k.length - 1)];
    const f = b.t > a.t ? Math.min(1, (t - a.t) / (b.t - a.t)) : 0;
    const box = a.box.map((v, j) => lerp(v, b.box[j], f)) as Box;
    const distance_m = a.distance_m !== undefined && b.distance_m !== undefined ? lerp(a.distance_m, b.distance_m, f) : a.distance_m;
    items.push({ id: tr.id, kind: tr.kind, label: tr.label, sub: tr.sub, box, distance_m, urgency: a.urgency, clock: clockFromX(box[0] + box[2] / 2) });
  }
  let cueIndex = -1;
  tl.cues.forEach((c, i) => { if (c.t <= t) cueIndex = i; });
  return { items, cue: cueIndex >= 0 ? tl.cues[cueIndex] : null, cueIndex };
}

/** Spoken line for a hazard the first time it appears or when it escalates to "stop". */
export function hazardLine(h: HudItem): string {
  const d = h.distance_m !== undefined ? `, ${h.distance_m < 1.5 ? "1 metre" : `${Math.round(h.distance_m)} metres`}` : "";
  return `${h.urgency === "stop" ? "Stop. " : ""}${h.label} at ${h.clock} o'clock${d}.`;
}

/**
 * Demo timeline for public/samples/glasses-walk.mp4 (26 s, Meta glasses, a university corridor
 * to Room 215 and into an exam hall). Positions were measured by hand from the clip's frames;
 * scripts/bake-sample.ts produces model-detected landmarks for the same clip when a key is set.
 */
export const GLASSES_DEMO: HudTimeline = {
  clip: "/samples/glasses-walk.mp4",
  destination: "Room 215",
  source: "Demo overlay hand-annotated from this clip's frames. Live mode reads frames with /api/eyes.",
  tracks: [
    {
      id: "room215", kind: "room", label: "ROOM 215", sub: "Your destination · exam hall", end: 9.9,
      keys: [
        { t: 7.3, box: [0.6, 0.295, 0.065, 0.03] },
        { t: 7.5, box: [0.6, 0.295, 0.065, 0.03] },
        { t: 8.0, box: [0.53, 0.325, 0.065, 0.03] },
        { t: 8.5, box: [0.49, 0.38, 0.065, 0.03] },
        { t: 9.0, box: [0.45, 0.38, 0.07, 0.03] },
        { t: 9.5, box: [0.44, 0.29, 0.075, 0.03] },
        { t: 9.8, box: [0.51, 0.115, 0.09, 0.03] },
      ],
    },
    {
      id: "handle", kind: "info", label: "Door handle", end: 8.1,
      keys: [{ t: 7.3, box: [0.31, 0.8, 0.06, 0.14] }, { t: 7.5, box: [0.31, 0.8, 0.06, 0.14] }, { t: 8.0, box: [0.19, 0.86, 0.05, 0.14] }],
    },
    {
      id: "chair1", kind: "hazard", label: "Chair", end: 19.5,
      keys: [
        { t: 16.0, box: [0.32, 0.47, 0.28, 0.21], distance_m: 2.5, urgency: "caution" },
        { t: 17.0, box: [0.28, 0.42, 0.36, 0.25], distance_m: 1.8, urgency: "caution" },
        { t: 18.0, box: [0.13, 0.4, 0.5, 0.37], distance_m: 1, urgency: "stop" },
        { t: 19.0, box: [0.14, 0.46, 0.52, 0.43], distance_m: 0.7, urgency: "stop" },
      ],
    },
    {
      id: "chair3", kind: "hazard", label: "Chair", end: 23.2,
      keys: [
        { t: 21.8, box: [0.31, 0.57, 0.5, 0.32], distance_m: 1.2, urgency: "caution" },
        { t: 22.0, box: [0.21, 0.6, 0.52, 0.3], distance_m: 1, urgency: "caution" },
        { t: 22.9, box: [0.1, 0.62, 0.36, 0.25], distance_m: 1, urgency: "caution" },
      ],
    },
    {
      id: "chair4", kind: "hazard", label: "Chair", end: 25.5,
      keys: [{ t: 23.8, box: [0.08, 0.72, 0.27, 0.28], distance_m: 0.8, urgency: "caution" }, { t: 25.0, box: [0.1, 0.72, 0.3, 0.28], distance_m: 0.8, urgency: "caution" }],
    },
  ],
  cues: [
    { t: 0, arrow: "straight", text: "Straight 12 m", say: "To Room 215. Straight ahead, 12 metres.", remaining_m: 18 },
    { t: 4.6, arrow: "right", text: "Turn right", say: "Turn right now.", remaining_m: 6 },
    { t: 7.3, arrow: "arrived", text: "Room 215 ahead", say: "Room 215, straight ahead. Handle on your left.", remaining_m: 1 },
    { t: 10.7, arrow: "enter", text: "Push to enter", say: "Push the door to enter.", remaining_m: 0 },
    { t: 13.0, arrow: "straight", text: "Aisle straight ahead", say: "Inside Room 215. Aisle ahead." },
    { t: 18.3, arrow: "right", text: "Step right", say: "Step to your right to pass it." },
    { t: 19.8, arrow: "straight", text: "Aisle clear, 3 m", say: "Aisle clear. Straight, 3 metres." },
  ],
};
