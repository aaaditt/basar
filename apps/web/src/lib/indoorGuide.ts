/**
 * On-device indoor guidance: a faithful port of services/route/app/indoor.py `guide()`, so a
 * venue saved in the offline bundle still gives step-by-step directions with no signal.
 * Parity with the server is checked by scripts/indoor.test.ts against Python-generated fixtures.
 */
import type { Guide, GuideStep, Venue, VenueEdge, VenueNode, VenueObstacle } from "./api";
import { Profile, type Report, type Tags, type Weights } from "./model";

export const DEFAULT_STEP_M = 0.7;
const MAX_CONNECTOR_SPAN_M = 10;
const CLEAR_MARGIN = 1;

const EDGE_TAGS: Record<VenueEdge["kind"], Tags> = {
  walk: { highway: "corridor", indoor: "yes", surface: "indoor" },
  ramp: { highway: "footway", indoor: "yes", incline: "up", surface: "indoor" },
  stairs: { highway: "steps", indoor: "yes" },
  escalator: { highway: "steps", conveying: "yes", indoor: "yes" },
  elevator: { highway: "elevator", indoor: "yes", surface: "indoor" },
};
const OBSTACLE_TO_REPORT: Record<string, string> = {
  barrier: "indoor_barrier", construction: "indoor_barrier", parked_vehicle: "indoor_barrier",
  wet_floor: "wet_floor", crowd: "crowd", broken_elevator: "broken_elevator", other: "other",
};

// Python semantics, so text like "Walk about 13 steps" matches the server exactly.
const pyMod = (a: number, n: number) => ((a % n) + n) % n;
/** Python's round(): half to even. */
const pyRound = (x: number) => (Math.abs(x % 1) === 0.5 ? 2 * Math.round(x / 2) : Math.round(x));

function nodeTags(n: VenueNode): Tags {
  const t: Tags = { indoor: "yes", name: n.label, level: String(n.level), "baseera:kind": n.kind };
  if (n.kind === "elevator") t.highway = "elevator";
  if (n.kind === "entrance" || n.kind === "exit") t.entrance = "yes";
  return t;
}

export function plausible(v: Venue, e: VenueEdge): boolean {
  const a = v.nodes[e.u], b = v.nodes[e.v];
  if (!a || !b) return false;
  const span = Math.hypot(a.x - b.x, a.y - b.y);
  return e.kind !== "walk" ? span <= MAX_CONNECTOR_SPAN_M : e.dist_m >= span * 0.8 - 1.0;
}

/** Obstacles still live at `now` (seconds): within TTL and not voted away. */
export function activeObstacles(v: Venue, now: number): VenueObstacle[] {
  return v.obstacles.filter((o) => now < o.last_confirmed + (o.ttl_s ?? Infinity)
    && (o.cleared_votes ?? 0) < o.confirmations + CLEAR_MARGIN);
}

function clock(delta: number) {
  const h = pyRound(pyMod(delta + 360, 360) / 30) % 12;
  return h === 0 ? "straight ahead" : `at ${h} o'clock`;
}
function turn(delta: number) {
  const d = pyMod(delta + 540, 360) - 180;
  if (Math.abs(d) < 25) return "straight ahead";
  const side = d > 0 ? "right" : "left";
  return Math.abs(d) < 60 ? `slightly ${side}` : Math.abs(d) < 135 ? `to your ${side}` : `behind you, on the ${side}`;
}

type E = { w: number; kind: VenueEdge["kind"]; dist: number };

/** Dijkstra with networkx's tie-breaking (heap of [dist, insertion counter]; strict improvement only). */
function dijkstra(adj: Map<string, Map<string, E>>, src: string, dst: string): [number, string[]] | null {
  if (!adj.has(src)) return null; // networkx: NodeNotFound for nodes with no usable edges
  const dist = new Map<string, number>(), seen = new Map<string, number>([[src, 0]]);
  const paths = new Map<string, string[]>([[src, [src]]]);
  const fringe: [number, number, string][] = [[0, 0, src]];
  let c = 1;
  while (fringe.length) {
    let bi = 0;
    for (let i = 1; i < fringe.length; i++) {
      const [d, k] = fringe[i];
      if (d < fringe[bi][0] || (d === fringe[bi][0] && k < fringe[bi][1])) bi = i;
    }
    const [d, , v] = fringe.splice(bi, 1)[0];
    if (dist.has(v)) continue;
    dist.set(v, d);
    if (v === dst) break;
    for (const [u, e] of adj.get(v)!) {
      const vu = d + e.w;
      if (dist.has(u)) continue;
      if (!seen.has(u) || vu < seen.get(u)!) {
        seen.set(u, vu); fringe.push([vu, c++, u]); paths.set(u, [...paths.get(v)!, u]);
      }
    }
  }
  return dist.has(dst) ? [dist.get(dst)!, paths.get(dst)!] : null;
}

/**
 * Spoken, landmark-to-landmark guidance. `to` is a node id or a landmark kind ("elevator").
 * `now` is in seconds since the epoch; obstacles in an old bundle expire on their own TTL.
 */
export function guideOffline(v: Venue, weights: Weights, profileName: string, from: string, to: string,
  now = Date.now() / 1000, stepM = DEFAULT_STEP_M): Guide {
  const prof = new Profile(profileName, { temperature_c: 20, raining: false, is_dark: false }, weights);
  const nodes = v.nodes;
  const obstacles = activeObstacles(v, now);
  const obsAt = new Map<string, VenueObstacle[]>();
  for (const o of obstacles) obsAt.set(o.node, [...(obsAt.get(o.node) ?? []), o]);
  const reps = (id: string) => (obsAt.get(id) ?? []).map((o) => ({ kind: OBSTACLE_TO_REPORT[o.kind] ?? "other" }) as Report);

  const adj = new Map<string, Map<string, E>>();
  const link = (a: string, b: string, e: E) => {
    if (!adj.has(a)) adj.set(a, new Map());
    adj.get(a)!.set(b, e); // re-adding an edge keeps its position and overwrites data, like nx.Graph
  };
  for (const e of v.edges) {
    if (!plausible(v, e)) continue;
    const ev = prof.evalEdge(EDGE_TAGS[e.kind], e.dist_m);
    const nv = prof.evalNode(nodeTags(nodes[e.v]), reps(e.v));
    const nu = prof.evalNode(nodeTags(nodes[e.u]), reps(e.u));
    if (ev.blocked || nv.blocked || nu.blocked) continue;
    const data: E = { w: ev.cost_s + (nv.cost_s + nu.cost_s) / 2, kind: e.kind, dist: e.dist_m };
    link(e.u, e.v, data); link(e.v, e.u, data);
  }

  if (!(from in nodes)) throw new Error("Unknown from point");
  const targets = to in nodes ? [to] : Object.values(nodes).filter((n) => n.kind === to).map((n) => n.id);
  if (!targets.length) throw new Error("Unknown to point");
  let best: string[] | null = null, bestCost = Infinity;
  for (const t of targets) {
    const r = dijkstra(adj, from, t);
    if (r && r[0] < bestCost) [bestCost, best] = [r[0], r[1]];
  }
  if (!best) return { found: false, reason: `No ${prof.cfg.label.toLowerCase()}-accessible path recorded yet.`, steps: [] };

  const blind = profileName === "blind" || profileName === "low_vision";
  const steps: GuideStep[] = [];
  let heading: number | null = null, total = 0;
  for (let i = 0; i + 1 < best.length; i++) {
    const a = best[i], b = best[i + 1], na = nodes[a], nb = nodes[b], ed = adj.get(a)!.get(b)!;
    total += ed.dist;
    let text: string;
    if (ed.kind !== "walk") {
      text = `Take the ${ed.kind} ${nb.level > na.level ? "up" : "down"} to level ${nb.level}.`;
    } else {
      const bearing = pyMod((Math.atan2(nb.x - na.x, nb.y - na.y) * 180) / Math.PI, 360);
      const where = heading === null ? "ahead" : blind ? clock(bearing - heading) : turn(bearing - heading);
      heading = bearing;
      text = `Walk about ${Math.max(1, pyRound(ed.dist / stepM))} steps ${where} to the ${nb.label}.`;
    }
    const warnings = (obsAt.get(b) ?? []).map((o) => {
      const mins = Math.floor((now - o.last_confirmed) / 60);
      const ago = mins < 1 ? "just now" : mins < 120 ? `${mins} min ago` : `${Math.floor(mins / 60)} h ago`;
      const who = o.confirmations === 1 ? "1 visitor" : `${o.confirmations} visitors`;
      return `Caution: ${o.kind.replaceAll("_", " ")} reported near the ${nb.label} ${ago} by ${who}${o.note ? " — " + o.note : ""}.`;
    });
    steps.push({ from: a, to: b, kind: ed.kind, text, warnings, level: nb.level });
  }
  const start_warnings = (obsAt.get(from) ?? []).map((o) =>
    `Caution: ${o.kind.replaceAll("_", " ")} reported here${o.note ? " — " + o.note : ""}.`);
  const path = best;
  return { found: true, path, distance_m: pyRound(total), steps, start_warnings,
    avoided_obstacles: obstacles.filter((o) => !path.includes(o.node)) };
}

// ------------------------------------------------------------------ room finder
// Port of indoor.py parse_room_query / find_room / arrival_phrase (parity: scripts/indoor.test.ts).

const norm = (s: string | null | undefined) => (s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const BLOCK_WORDS = new Set(["block", "blk", "building", "bldg", "wing", "tower"]);
const ROOM_WORDS = new Set(["room", "rm", "lab", "office", "classroom", "apartment", "apt", "flat", "unit", "suite", "no", "number"]);

/** "Room 204, Block B" / "B-204" / "204 block b" -> ["204", "b"]. */
export function parseRoomQuery(q: string): [string | null, string | null] {
  const toks = q.toLowerCase().replace(/[^\p{L}\p{N}]/gu, " ").split(/\s+/).filter(Boolean);
  let number: string | null = null, block: string | null = null;
  for (let i = 0; i < toks.length;) {
    const t = toks[i];
    if (BLOCK_WORDS.has(t) && i + 1 < toks.length) { block = toks[i + 1]; i += 2; continue; }
    if (["floor", "level", "lvl"].includes(t) && i + 1 < toks.length) { i += 2; continue; }
    if (ROOM_WORDS.has(t)) { i++; continue; }
    if (/\p{N}/u.test(t)) { if (number === null) number = t; i++; continue; }
    if (t.length === 1 && block === null) block = t;
    i++;
  }
  if (number && block === null && /^\p{L}\p{N}+$/u.test(number) && /^\p{N}+$/u.test(number.slice(1))) {
    block = number[0]; number = number.slice(1);
  }
  return [number, block];
}

function blockMatch(nodeBlock: string | null | undefined, block: string | null): boolean {
  if (!block) return true;
  let nb = norm(nodeBlock);
  for (const w of BLOCK_WORDS) if (nb.startsWith(w)) nb = nb.slice(w.length);
  return nb === norm(block) || norm(nodeBlock) === norm(block);
}

/** Node id of the room the query names, or null. */
export function findRoom(v: Venue, query: string): string | null {
  const [number, block] = parseRoomQuery(query);
  if (!number) return null;
  const nodes = Object.values(v.nodes);
  let hits = nodes.filter((n) => n.room_number && norm(n.room_number) === norm(number) && blockMatch(n.block, block));
  if (!hits.length && block) hits = nodes.filter((n) => norm(n.room_number) === norm(block + number));
  hits.sort((a, b) => b.seen - a.seen || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return hits[0]?.id ?? null;
}

export function entranceOf(v: Venue): string | null {
  const ents = Object.values(v.nodes).filter((n) => n.kind === "entrance")
    .sort((a, b) => b.seen - a.seen || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return ents[0]?.id ?? null;
}

/** "Room 204 (Block B) is on your right." */
export function arrivalPhrase(n: VenueNode): string {
  let name = n.room_number ? `Room ${n.room_number}` : n.label;
  if (n.block) name += ` (${n.block})`;
  const side = ({ left: "on your left", right: "on your right", ahead: "straight ahead" } as Record<string, string>)[n.side ?? ""] ?? "here";
  return `${name} is ${side}.`;
}
