import type { Context, Weights, Report } from "./model";
import type { BundleGraph } from "./offlineRouter";

// Local dev talks to the routing service on :8000; any deployed host (Vercel) reaches it
// through the same-origin /rapi rewrite in vercel.json.
export const ROUTE_API = process.env.NEXT_PUBLIC_ROUTE_API
  ?? (typeof window !== "undefined" && !["localhost", "127.0.0.1"].includes(window.location.hostname) ? "/rapi" : "http://127.0.0.1:8000");

export type ProfileId = "wheelchair" | "blind" | "low_vision";
export interface LatLon { lat: number; lon: number }
export interface City {
  name: string; country: string; center: LatLon; radius_m: number; timezone: string; aliases?: Record<string, string>; demo_route?: [string, string];
  default_context: Context; demo_points: Record<string, LatLon>;
}
export interface LedgerItem { id: string; label: string; label_plural: string; kind: "bad" | "good" | "uncertain"; scope: string; amount: number; unit: "m" | "count" }
export interface Step { instruction: string; name: string | null; distance_m: number; notes: string[]; text: string; lat?: number; lon?: number }
export interface RouteOut {
  length_m: number; eta_s: number; eta_min: number; cost_s: number; ease_score: number;
  confidence: number | null; confidence_detail: { label: string; coverage: number }[];
  blocked_by: string[]; ledger: LedgerItem[]; geometry: [number, number][]; steps: Step[];
  origin_snap_m: number; dest_snap_m: number;
}
export interface Comparison {
  same_route: boolean; extra_eta_s: number; extra_length_m: number; summary: string;
  avoided: (LedgerItem & { amount: number })[]; gained: (LedgerItem & { amount: number })[]; shortest_blocked_by: string[];
}
export interface RouteResponse { best: RouteOut; shortest: RouteOut; comparison: Comparison; context: Context }
export interface Bundle {
  city: string; profile: ProfileId; context: Context; legs: RouteResponse[]; venues?: Venue[];
  graph: BundleGraph; reports: Report[]; weights: Weights; downloaded_at?: number;
}
export interface StoredReport extends Report { id: string; city: string; confirmations: number; notes: string[]; first_seen: number }

async function j<T>(res: Response): Promise<T> {
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body.detail ?? `Request failed (${res.status})`);
  }
  return res.json();
}

export const getWeights = () => fetch(`${ROUTE_API}/weights`).then((r) => j<Weights>(r));
export const getCities = () => fetch(`${ROUTE_API}/cities`).then((r) => j<Record<string, City>>(r));

export const postRoute = (body: { city: string; profile: ProfileId; origin: LatLon; destination: LatLon; context: Context }) =>
  fetch(`${ROUTE_API}/route`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => j<RouteResponse>(r));

export const postBundle = (body: { city: string; profile: ProfileId; stops: LatLon[]; context: Context }) =>
  fetch(`${ROUTE_API}/bundle`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => j<Bundle>(r));

export const getReports = (city: string) => fetch(`${ROUTE_API}/reports?city=${city}`).then((r) => j<StoredReport[]>(r));

export const postReport = (body: { city: string; lat: number; lon: number; kind: string; note?: string }) =>
  fetch(`${ROUTE_API}/reports`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => j<StoredReport>(r));

// ------------------------------------------------------------------ indoor memory
export interface VenueNode { id: string; kind: string; label: string; level: number; x: number; y: number; lat: number; lon: number; seen: number; link_outdoor?: boolean;
  room_number?: string | null; block?: string | null; side?: "left" | "right" | "ahead" | null }
export interface VenueEdge { u: string; v: string; kind: "walk" | "elevator" | "stairs" | "escalator" | "ramp"; dist_m: number; seen: number }
export interface VenueObstacle { id: string; node: string; kind: string; note: string; first_seen: number; last_confirmed: number; confirmations: number; ttl_s?: number; cleared_votes?: number }
export interface VenueSummary { id: string; city: string; name: string; anchor: LatLon; nodes: number; edges: number; traces: number; levels: number[]; active_obstacles: number; has_step_free_vertical: boolean }
export interface Venue { id: string; city: string; name: string; anchor: LatLon; nodes: Record<string, VenueNode>; edges: VenueEdge[]; obstacles: VenueObstacle[]; traces: number }
export interface GuideStep { from: string; to: string; kind: string; text: string; warnings: string[]; level: number }
export interface Guide {
  found: boolean; reason?: string; path?: string[]; distance_m?: number; steps: GuideStep[]; start_warnings?: string[];
  avoided_obstacles?: VenueObstacle[]; /** set client-side: where the directions were computed */ source?: "server" | "device";
}
export interface TraceSummary { new_nodes: number; merged_nodes: number; new_edges: number; confirmed_edges: number; obstacles_added: number; obstacles_confirmed: number; drift_corrections_m: number[] }

const post = <T,>(url: string, body: unknown) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => j<T>(r));

export const getVenues = (city: string) => fetch(`${ROUTE_API}/venues?city=${encodeURIComponent(city)}`).then((r) => j<VenueSummary[]>(r));
export const getVenue = (id: string) => fetch(`${ROUTE_API}/venues/${encodeURIComponent(id)}`).then((r) => j<Venue>(r));
export const createVenue = (body: { city: string; name: string; lat: number; lon: number }) => post<Venue>(`${ROUTE_API}/venues`, body);
export const postTrace = (id: string, body: { start: { node_id?: string; lat?: number; lon?: number; level?: number }; events: unknown[]; reporter?: string }) =>
  post<TraceSummary>(`${ROUTE_API}/venues/${encodeURIComponent(id)}/traces`, body);
export interface RoomRoute extends Guide { room: { id: string; label: string; room_number: string; block?: string | null; level: number; side?: string | null }; from: string; arrival: string }
export const getRoomRoute = (id: string, profile: ProfileId, room: string) =>
  fetch(`${ROUTE_API}/venues/${encodeURIComponent(id)}/route?profile=${profile}&to_room=${encodeURIComponent(room)}`).then((r) => j<RoomRoute>(r));
export const getGuide = (id: string, profile: ProfileId, from: string, to: string) =>
  fetch(`${ROUTE_API}/venues/${encodeURIComponent(id)}/guide?profile=${profile}&from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`).then((r) => j<Guide>(r));

// ---------------------------------------------------------------- city insights
export interface Fix { lat: number; lon: number; type: "node" | "edge"; why: string[]; near: string | null; gain_m: number; reported: boolean; alternatives: number }
export interface CellProps { ease: number; coverage: number | null; blocked: number; street_m: number; reports: number; issues: string[] }
export interface Insights {
  city: string; profile: ProfileId; cell_m: number;
  summary: { street_km: number; reachable_pct: number; median_ease: number | null; coverage_pct: number | null; blocking_elements: number; top_issues: { label: string; count: number }[]; fix_gain_top10_m: number };
  cells: { type: "FeatureCollection"; features: { type: "Feature"; geometry: { type: "Polygon"; coordinates: number[][][] }; properties: CellProps }[] };
  fixes: Fix[];
  survey: { center: [number, number]; coverage: number; street_m: number }[];
}
export const getInsights = (city: string, profile: ProfileId) =>
  fetch(`${ROUTE_API}/cities/${encodeURIComponent(city)}/insights?profile=${profile}`).then((r) => j<Insights>(r));
