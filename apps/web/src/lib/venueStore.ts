/**
 * Local copies of everything indoor guidance needs, so it keeps working with no signal:
 * every venue the user opens, the resistance weights, and the city list. Venues inside
 * downloaded day bundles count too.
 */
import { get, getMany, keys, set } from "idb-keyval";
import type { Bundle, City, Venue, VenueSummary } from "./api";
import type { Weights } from "./model";
import { activeObstacles } from "./indoorGuide";

export const cacheVenue = (v: Venue) => set(`venue:${v.id}`, { ...v, cached_at: Date.now() });
export const cacheWeights = (w: Weights) => set("weights", w);
export const cacheCities = (c: Record<string, City>) => set("cities", c);
export const loadCachedCities = () => get<Record<string, City>>("cities");

async function bundles(): Promise<Bundle[]> {
  const ks = (await keys()).map(String).filter((k) => k.startsWith("bundle:"));
  return (await getMany<Bundle | undefined>(ks)).filter((b): b is Bundle => !!b);
}

export async function loadWeights(): Promise<Weights | undefined> {
  return (await get<Weights>("weights")) ?? (await bundles())[0]?.weights;
}

/** All venues stored on this device for a city: opened ones plus those in bundles (newest copy wins). */
export async function cachedVenues(city: string): Promise<Venue[]> {
  const opened = await getMany<Venue & { cached_at?: number }>((await keys()).map(String).filter((k) => k.startsWith("venue:")));
  const byId = new Map<string, Venue & { cached_at?: number }>();
  for (const b of await bundles()) for (const v of b.venues ?? []) byId.set(v.id, { ...v, cached_at: b.downloaded_at });
  for (const v of opened) if (v && (byId.get(v.id)?.cached_at ?? 0) <= (v.cached_at ?? 0)) byId.set(v.id, v);
  return [...byId.values()].filter((v) => v.city === city);
}

export const summarize = (v: Venue): VenueSummary => {
  const ns = Object.values(v.nodes);
  return {
    id: v.id, city: v.city, name: v.name, anchor: v.anchor, nodes: ns.length, edges: v.edges.length, traces: v.traces,
    levels: [...new Set(ns.map((n) => n.level))].sort((a, b) => a - b), active_obstacles: activeObstacles(v, Date.now() / 1000).length,
    has_step_free_vertical: v.edges.some((e) => e.kind === "elevator" || e.kind === "ramp"),
  };
};
