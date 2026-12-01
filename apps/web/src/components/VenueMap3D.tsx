"use client";

import { useEffect, useRef } from "react";
import * as maplibregl from "maplibre-gl";
import type { ExpressionSpecification, GeoJSONSource, Map as MlMap } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import type { Venue, VenueNode } from "@/lib/api";

maplibregl.setWorkerUrl("/maplibre/maplibre-gl-worker.mjs");
const STYLE = "https://tiles.openfreemap.org/styles/positron";
const FLOOR_M = 4;

const COLOR: Record<string, string> = {
  room: "#1f6f78", shop: "#b4562b", elevator: "#5b3fa0", stairs: "#5b3fa0", escalator: "#5b3fa0", ramp: "#2f7d32",
  entrance: "#111111", exit: "#111111", door: "#6b6b6b", toilet: "#2b5fb4", desk: "#2b5fb4",
};

type Ring = [number, number][];
const mPerDegLat = 111_320;
const offset = (lat: number, lon: number, dx: number, dy: number): [number, number] =>
  [lon + dx / (mPerDegLat * Math.cos((lat * Math.PI) / 180)), lat + dy / mPerDegLat];
const square = (n: VenueNode, half: number): Ring => {
  const c = [[-half, -half], [half, -half], [half, half], [-half, half], [-half, -half]];
  return c.map(([dx, dy]) => offset(n.lat, n.lon, dx, dy));
};
/** A corridor between two nodes as a thin rectangle (MapLibre can only lift polygons off the ground). */
const ribbon = (a: VenueNode, b: VenueNode, width: number): Ring | null => {
  const dx = (b.lon - a.lon) * mPerDegLat * Math.cos((a.lat * Math.PI) / 180), dy = (b.lat - a.lat) * mPerDegLat;
  const len = Math.hypot(dx, dy);
  if (len < 0.1) return null;
  const nx = (-dy / len) * (width / 2), ny = (dx / len) * (width / 2);
  return [offset(a.lat, a.lon, nx, ny), offset(b.lat, b.lon, nx, ny), offset(b.lat, b.lon, -nx, -ny), offset(a.lat, a.lon, -nx, -ny), offset(a.lat, a.lon, nx, ny)];
};
const poly = (ring: Ring, props: Record<string, unknown>) =>
  ({ type: "Feature" as const, properties: props, geometry: { type: "Polygon" as const, coordinates: [ring] } });

function build(venue: Venue, path?: string[]) {
  const nodes = Object.values(venue.nodes);
  const byLevel = new Map<number, VenueNode[]>();
  nodes.forEach((n) => byLevel.set(n.level, [...(byLevel.get(n.level) ?? []), n]));

  const slabs = [...byLevel.entries()].map(([level, ns]) => {
    const pad = 6;
    const lats = ns.map((n) => n.lat), lons = ns.map((n) => n.lon);
    const sw = offset(Math.min(...lats), Math.min(...lons), -pad, -pad), ne = offset(Math.max(...lats), Math.max(...lons), pad, pad);
    return poly([[sw[0], sw[1]], [ne[0], sw[1]], [ne[0], ne[1]], [sw[0], ne[1]], [sw[0], sw[1]]],
      { base: level * FLOOR_M, top: level * FLOOR_M + 0.15, color: "#d9d2c3" });
  });

  const onPath = (u: string, v: string) => !!path?.some((p, i) => (p === u && path[i + 1] === v) || (p === v && path[i + 1] === u));
  const objects: ReturnType<typeof poly>[] = [];
  for (const e of venue.edges) {
    const a = venue.nodes[e.u], b = venue.nodes[e.v];
    if (!a || !b) continue;
    if (a.level !== b.level) { // vertical connector: one shaft spanning both floors
      const lo = Math.min(a.level, b.level), hi = Math.max(a.level, b.level);
      objects.push(poly(square(a, 1.2), { base: lo * FLOOR_M, top: hi * FLOOR_M + 0.5, color: onPath(e.u, e.v) ? "#f2a900" : "#5b3fa0" }));
      continue;
    }
    const r = ribbon(a, b, onPath(e.u, e.v) ? 1.4 : 0.6);
    if (r) objects.push(poly(r, { base: a.level * FLOOR_M + 0.15, top: a.level * FLOOR_M + (onPath(e.u, e.v) ? 0.6 : 0.3), color: onPath(e.u, e.v) ? "#f2a900" : e.seen > 1 ? "#333" : "#999" }));
  }
  for (const n of nodes) {
    const h = n.kind === "room" || n.kind === "shop" ? 2.6 : 1.6;
    objects.push(poly(square(n, n.kind === "shop" || n.kind === "room" ? 1.6 : 1), {
      base: n.level * FLOOR_M + 0.15, top: n.level * FLOOR_M + h, color: COLOR[n.kind] ?? "#444",
    }));
  }
  const labels = nodes.filter((n) => ["room", "shop", "elevator", "entrance", "toilet"].includes(n.kind)).map((n) => ({
    type: "Feature" as const, properties: { label: `${n.label}${n.level ? ` · L${n.level}` : ""}` },
    geometry: { type: "Point" as const, coordinates: [n.lon, n.lat] },
  }));
  return {
    slabs: { type: "FeatureCollection" as const, features: slabs },
    objects: { type: "FeatureCollection" as const, features: objects },
    labels: { type: "FeatureCollection" as const, features: labels },
  };
}

/** Crowdsourced venue graph as stacked 3D floors: rooms, shops, corridors, lift shafts and the guided route. */
export default function VenueMap3D({ venue, path }: { venue: Venue; path?: string[] }) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<MlMap | null>(null);
  const latest = useRef({ venue, path });
  useEffect(() => { latest.current = { venue, path }; }, [venue, path]);

  useEffect(() => {
    if (!el.current) return;
    const m = new maplibregl.Map({
      container: el.current, style: STYLE, center: [venue.anchor.lon, venue.anchor.lat], zoom: 18.5, pitch: 60, bearing: -20,
      attributionControl: { compact: true },
    });
    m.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "bottom-right");
    m.on("load", () => {
      const d = build(latest.current.venue, latest.current.path);
      m.addSource("slabs", { type: "geojson", data: d.slabs });
      m.addSource("objects", { type: "geojson", data: d.objects });
      m.addSource("labels", { type: "geojson", data: d.labels });
      const get = (k: string): ExpressionSpecification => ["get", k];
      const extrude = { "fill-extrusion-color": get("color"), "fill-extrusion-base": get("base"), "fill-extrusion-height": get("top") };
      m.addLayer({ id: "slabs", type: "fill-extrusion", source: "slabs", paint: { ...extrude, "fill-extrusion-opacity": 0.35 } });
      m.addLayer({ id: "objects", type: "fill-extrusion", source: "objects", paint: { ...extrude, "fill-extrusion-opacity": 0.9 } });
      m.addLayer({ id: "labels", type: "symbol", source: "labels",
        layout: { "text-field": ["get", "label"], "text-size": 12, "text-offset": [0, -1.4], "text-allow-overlap": false },
        paint: { "text-color": "#111", "text-halo-color": "#fff", "text-halo-width": 1.5 } });
      const pts = Object.values(latest.current.venue.nodes);
      if (pts.length > 1) {
        const b = new maplibregl.LngLatBounds();
        pts.forEach((n) => b.extend([n.lon, n.lat]));
        m.fitBounds(b, { padding: 60, pitch: 60, bearing: -20, maxZoom: 19.5, duration: 0 });
      }
    });
    map.current = m;
    return () => { m.remove(); map.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [venue.id]);

  useEffect(() => {
    const m = map.current;
    if (!m?.isStyleLoaded() || !m.getSource("objects")) return;
    const d = build(venue, path);
    (m.getSource("slabs") as GeoJSONSource).setData(d.slabs);
    (m.getSource("objects") as GeoJSONSource).setData(d.objects);
    (m.getSource("labels") as GeoJSONSource).setData(d.labels);
  }, [venue, path]);

  return <div ref={el} className="h-full w-full rounded-md" role="img" aria-label={`3D map of ${venue.name}: ${Object.keys(venue.nodes).length} crowdsourced landmarks`} />;
}
