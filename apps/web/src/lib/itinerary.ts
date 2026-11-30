/**
 * Day planning: parse a spoken schedule into stops, then turn accessible-route ETAs
 * into departure times, buffers and spoken nudges. Pure functions — no network, so the
 * glasses can re-plan offline.
 */

export interface PlannedStop {
  place: string;            // must be a known place name for the city
  arrive_by: string | null; // "HH:MM" 24h local time, or null = whenever
  stay_min: number;
  note?: string;
}
export interface ParsedPlan { start: string | null; stops: PlannedStop[] }

export interface LegInfo { eta_min: number; ease_score: number; confidence: number | null; summary: string; blocked?: boolean }
export interface ItineraryLeg {
  from: string; to: string;
  depart_min: number; arrive_min: number; arrive_by_min: number | null;
  eta_min: number; buffer_min: number; ease_score: number; confidence: number | null; summary: string;
  late_by_min: number; stay_min: number; buffer_reasons: string[];
}
export interface Nudge { at_min: number; leg: number; text: string; kind: "prepare" | "leave" | "arrive" }

export const toMin = (hhmm: string) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
export const fmt = (min: number) => {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60), mm = m % 60;
  return `${((h + 11) % 12) + 1}:${String(mm).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
};

// ------------------------------------------------------------------ fallback parser

const TIME_RE = /\b(?:at|by|for|around|before)?\s*(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?(?=\W|$)|\b(noon|midday)\b/i;
const DURATION_RE = /\bfor\s+(?:about\s+)?(\d+(?:\.\d+)?)\s*(h|hours?|hrs?|m|mins?|minutes?)\b|\bfor\s+(an?|half an)\s+hour\b/i;
const START_RE = /\b(?:i'?m (?:at|in)|i am (?:at|in)|starting (?:at|from)|start (?:at|from)|leaving from|from)\s+/i;

function parseTime(seg: string): string | null {
  const m = TIME_RE.exec(seg);
  if (!m) return null;
  if (m[4]) return "12:00";
  let h = parseInt(m[1], 10);
  const min = m[2] ? parseInt(m[2], 10) : 0;
  const ap = m[3]?.toLowerCase().replaceAll(".", "");
  if (h > 23 || min > 59) return null;
  if (ap === "pm" && h < 12) h += 12;
  if (ap === "am" && h === 12) h = 0;
  // Bare "at 2" during a day plan almost always means 2 PM.
  if (!ap && h >= 1 && h <= 7) h += 12;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

function parseDuration(seg: string): number | null {
  const m = DURATION_RE.exec(seg);
  if (!m) return null;
  if (m[3]) return m[3].toLowerCase().startsWith("half") ? 30 : 60;
  const n = parseFloat(m[1]);
  return m[2].toLowerCase().startsWith("h") ? Math.round(n * 60) : Math.round(n);
}

/** Score how well a segment mentions a place (word overlap + aliases). */
export function matchPlace(seg: string, places: string[], aliases: Record<string, string> = {}): string | null {
  const s = seg.toLowerCase();
  let best: string | null = null, bestScore = 0;
  for (const [alias, place] of Object.entries(aliases)) {
    if (new RegExp(`\\b${alias.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`).test(s) && alias.length * 2 > bestScore) {
      best = place; bestScore = alias.length * 2;
    }
  }
  for (const p of places) {
    const words = p.toLowerCase().split(/[^a-zäöüß]+/).filter((w) => w.length > 3 && !["metro", "dubai", "berlin"].includes(w));
    const score = words.reduce((acc, w) => acc + (s.includes(w) ? w.length : 0), 0);
    if (score > bestScore) { best = p; bestScore = score; }
  }
  return best;
}

export function parseScheduleFallback(text: string, places: string[], aliases: Record<string, string> = {}): ParsedPlan {
  const segments = text.split(/\s*(?:[.;\n]|,\s*(?:then|and then|after that)?|\bthen\b|\bafter that\b|\band then\b)\s*/i).filter((s) => s.trim());
  let start: string | null = null;
  const stops: PlannedStop[] = [];
  for (const seg of segments) {
    const startHit = START_RE.exec(seg);
    const place = matchPlace(seg, places, aliases);
    if (!place) continue;
    if (startHit && !start && !stops.length) { start = place; continue; }
    if (stops.at(-1)?.place === place) continue;
    stops.push({ place, arrive_by: parseTime(seg), stay_min: parseDuration(seg) ?? 45, note: seg.trim() });
  }
  return { start, stops };
}

// ------------------------------------------------------------------ itinerary

/**
 * Departure = arrive_by − ETA − buffer. The buffer is the accessibility margin: 15% of
 * the ETA (min 5 min), +5 if the route's data confidence is low (unverified curbs can
 * force a detour), +5 if it's a hard route (ease < 60).
 */
export function bufferFor(leg: LegInfo): { min: number; reasons: string[] } {
  const reasons = [`${Math.max(5, Math.round(leg.eta_min * 0.15))} min base margin`];
  let min = Math.max(5, Math.round(leg.eta_min * 0.15));
  if (leg.confidence !== null && leg.confidence < 0.6) { min += 5; reasons.push("+5 min: route has unverified accessibility data"); }
  if (leg.ease_score < 60) { min += 5; reasons.push("+5 min: demanding route"); }
  return { min, reasons };
}

export function buildItinerary(startPlace: string, startMin: number, stops: PlannedStop[], legs: LegInfo[]): ItineraryLeg[] {
  const out: ItineraryLeg[] = [];
  let availableAt = startMin;
  let from = startPlace;
  stops.forEach((stop, i) => {
    const leg = legs[i];
    const { min: buffer, reasons } = bufferFor(leg);
    const arriveBy = stop.arrive_by ? toMin(stop.arrive_by) : null;
    const idealDepart = arriveBy !== null ? arriveBy - Math.round(leg.eta_min) - buffer : availableAt;
    const depart = Math.max(idealDepart, availableAt);
    const arrive = depart + Math.round(leg.eta_min);
    out.push({
      from, to: stop.place, depart_min: depart, arrive_min: arrive, arrive_by_min: arriveBy,
      eta_min: Math.round(leg.eta_min), buffer_min: buffer, buffer_reasons: reasons, ease_score: leg.ease_score,
      confidence: leg.confidence, summary: leg.summary, stay_min: stop.stay_min,
      late_by_min: arriveBy !== null ? Math.max(0, arrive - arriveBy) : 0,
    });
    availableAt = Math.max(arrive, arriveBy ?? arrive) + stop.stay_min;
    from = stop.place;
  });
  return out;
}

/**
 * When does the planned day start? If the first timed appointment has already passed
 * (e.g. the user plans at 10:30 PM), the plan is for tomorrow, starting early enough.
 */
export function planDay(nowMin: number, stops: PlannedStop[]): { startMin: number; tomorrow: boolean } {
  const firstTimed = stops.find((s) => s.arrive_by)?.arrive_by;
  if (firstTimed && toMin(firstTimed) < nowMin + 15) return { startMin: 6 * 60, tomorrow: true };
  return { startMin: nowMin, tomorrow: false };
}

export function nudgesFor(itinerary: ItineraryLeg[]): Nudge[] {
  const n: Nudge[] = [];
  itinerary.forEach((leg, i) => {
    const appt = leg.arrive_by_min !== null ? ` for your ${fmt(leg.arrive_by_min)} at ${leg.to}` : ` to ${leg.to}`;
    n.push({ at_min: leg.depart_min - 10, leg: i, kind: "prepare",
      text: `Leave in 10 minutes${appt}. Your route has an ease score of ${leg.ease_score} and takes about ${leg.eta_min} minutes.` });
    n.push({ at_min: leg.depart_min, leg: i, kind: "leave",
      text: `Time to leave${appt}. ${leg.summary}` });
    n.push({ at_min: leg.arrive_min, leg: i, kind: "arrive",
      text: `You should be arriving at ${leg.to}.${i + 1 < itinerary.length ? ` Next departure at ${fmt(itinerary[i + 1].depart_min)}.` : " That's your last stop today."}` });
  });
  return n.sort((a, b) => a.at_min - b.at_min);
}
