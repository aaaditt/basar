import type { TraceEvent } from "./pdr";

/** Hands-free capture: map a spoken phrase to a trace event (or null if not understood). */
type Marked = Exclude<TraceEvent, { type: "walk" }>;

const OBSTACLES: [RegExp, string][] = [
  [/\b(out of (order|service)|broken)\b.*\b(lift|elevator)\b|\b(lift|elevator)\b.*\b(broken|out of (order|service))\b/, "broken_elevator"],
  [/\b(wet|slippery|mopped|spill)\b/, "wet_floor"],
  [/\b(construction|works|scaffold)/, "construction"],
  [/\b(crowd|crowded|queue|busy)\b/, "crowd"],
  [/\b(barrier|blocked|obstacle|cones?|rope|stanchion)s?\b/, "barrier"],
];
const CONNECTORS: [RegExp, "elevator" | "stairs" | "escalator" | "ramp"][] = [
  [/\b(lift|elevator)\b/, "elevator"], [/\bescalator\b/, "escalator"], [/\b(stairs|staircase|steps)\b/, "stairs"], [/\bramp\b/, "ramp"],
];
const LANDMARKS: [RegExp, string][] = [
  [/\b(entrance|way in)\b/, "entrance"], [/\b(exit|way out)\b/, "exit"], [/\b(reception|desk|counter|information|info)\b/, "desk"],
  [/\b(gate|gates|turnstile|barriers?)\b/, "gate"], [/\b(toilet|restroom|bathroom|wc)\b/, "toilet"], [/\bplatform\b/, "platform"],
  [/\b(door|doors|doorway)\b/, "door"], [/\b(bench|seat|seating)\b/, "seating"], [/\b(shop|store|cafe|café)\b/, "shop"],
];

export function parseVoiceCommand(phrase: string): Marked | null {
  const p = phrase.toLowerCase();
  for (const [re, kind] of OBSTACLES) {
    // "gate barriers" are landmarks, not obstacles
    if (kind === "barrier" && /\bgates?\b|turnstile/.test(p)) continue;
    if (re.test(p)) return { type: "obstacle", kind, note: phrase.trim().slice(0, 140) };
  }
  const goingUp = /\b(up|upstairs|going up|level up)\b/.test(p);
  const goingDown = /\b(down|downstairs|going down|level down)\b/.test(p);
  for (const [re, via] of CONNECTORS) {
    if (re.test(p)) {
      if (goingUp || goingDown) return { type: "level", delta: goingUp ? 1 : -1, via };
      return { type: "landmark", kind: via };
    }
  }
  for (const [re, kind] of LANDMARKS) if (re.test(p)) return { type: "landmark", kind, label: phrase.trim().slice(0, 60) };
  return null;
}
