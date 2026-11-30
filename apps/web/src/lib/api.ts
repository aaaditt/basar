import type { Context, Weights, Report } from "./model";
import type { BundleGraph } from "./offlineRouter";

export const ROUTE_API = process.env.NEXT_PUBLIC_ROUTE_API ?? "http://127.0.0.1:8000";

export type ProfileId = "wheelchair" | "blind" | "low_vision";
export interface LatLon { lat: number; lon: number }
export interface City {
  name: string; country: string; center: LatLon; radius_m: number; timezone: string; aliases?: Record<string, string>;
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
  city: string; profile: ProfileId; context: Context; legs: RouteResponse[];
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

export const getCities = () => fetch(`${ROUTE_API}/cities`).then((r) => j<Record<string, City>>(r));

export const postRoute = (body: { city: string; profile: ProfileId; origin: LatLon; destination: LatLon; context: Context }) =>
  fetch(`${ROUTE_API}/route`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => j<RouteResponse>(r));

export const postBundle = (body: { city: string; profile: ProfileId; stops: LatLon[]; context: Context }) =>
  fetch(`${ROUTE_API}/bundle`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => j<Bundle>(r));

export const getReports = (city: string) => fetch(`${ROUTE_API}/reports?city=${city}`).then((r) => j<StoredReport[]>(r));

export const postReport = (body: { city: string; lat: number; lon: number; kind: string; note?: string }) =>
  fetch(`${ROUTE_API}/reports`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => j<StoredReport>(r));
