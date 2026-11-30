"use client";

import { useEffect, useRef } from "react";
import * as maplibregl from "maplibre-gl";
import type { GeoJSONSource, Map as MlMap, MapMouseEvent } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import type { LatLon } from "@/lib/api";

export interface MapMarker { lat: number; lon: number; kind: "origin" | "destination" | "crossing_good" | "crossing_bad" | "report"; label: string }

interface Props {
  center: LatLon;
  best?: [number, number][];
  shortest?: [number, number][];
  markers: MapMarker[];
  onPick?: (p: LatLon) => void;
  pickHint?: string | null;
}

// MapLibre v6 derives its worker URL from import.meta.url, which breaks once bundled;
// serve the self-contained worker from /public (copied by the postinstall script).
maplibregl.setWorkerUrl("/maplibre/maplibre-gl-worker.mjs");

const STYLE = "https://tiles.openfreemap.org/styles/positron";
const line = (coords?: [number, number][]) => ({
  type: "FeatureCollection" as const,
  features: coords?.length ? [{ type: "Feature" as const, properties: {}, geometry: { type: "LineString" as const, coordinates: coords } }] : [],
});

export default function RouteMap({ center, best, shortest, markers, onPick, pickHint }: Props) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<MlMap | null>(null);
  const ready = useRef(false);
  const pickRef = useRef(onPick);
  const applyRef = useRef<() => void>(() => {});
  useEffect(() => { pickRef.current = onPick; }, [onPick]);

  useEffect(() => {
    if (!el.current) return;
    const m = new maplibregl.Map({ container: el.current, style: STYLE, center: [center.lon, center.lat], zoom: 14.5, attributionControl: { compact: true } });
    m.addControl(new maplibregl.NavigationControl({ showCompass: true }), "top-right");
    m.on("load", () => {
      m.addSource("shortest", { type: "geojson", data: line() });
      m.addSource("best", { type: "geojson", data: line() });
      m.addSource("markers", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      m.addLayer({ id: "shortest", type: "line", source: "shortest", paint: { "line-color": "#64748b", "line-width": 4, "line-dasharray": [1.5, 1.5] }, layout: { "line-cap": "round" } });
      m.addLayer({ id: "best-casing", type: "line", source: "best", paint: { "line-color": "#0b0f19", "line-width": 9 }, layout: { "line-cap": "round", "line-join": "round" } });
      m.addLayer({ id: "best", type: "line", source: "best", paint: { "line-color": "#f5a524", "line-width": 5.5 }, layout: { "line-cap": "round", "line-join": "round" } });
      m.addLayer({
        id: "markers", type: "circle", source: "markers",
        paint: {
          "circle-radius": ["match", ["get", "kind"], "origin", 9, "destination", 9, "report", 8, 5],
          "circle-color": ["match", ["get", "kind"], "origin", "#22c55e", "destination", "#f5a524", "crossing_good", "#38bdf8", "crossing_bad", "#f97316", "report", "#ef4444", "#fff"],
          "circle-stroke-color": "#0b0f19", "circle-stroke-width": 2,
        },
      });
      ready.current = true;
      applyRef.current();
    });
    m.on("click", (e: MapMouseEvent) => pickRef.current?.({ lat: e.lngLat.lat, lon: e.lngLat.lng }));
    map.current = m;
    return () => { m.remove(); map.current = null; ready.current = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { map.current?.flyTo({ center: [center.lon, center.lat], zoom: 14.5, duration: 900 }); }, [center.lat, center.lon]);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const apply = () => {
      (m.getSource("best") as GeoJSONSource | undefined)?.setData(line(best));
      (m.getSource("shortest") as GeoJSONSource | undefined)?.setData(line(shortest));
      (m.getSource("markers") as GeoJSONSource | undefined)?.setData({
        type: "FeatureCollection",
        features: markers.map((mk) => ({ type: "Feature", properties: { kind: mk.kind, label: mk.label }, geometry: { type: "Point", coordinates: [mk.lon, mk.lat] } })),
      });
      const all = [...(best ?? []), ...(shortest ?? [])];
      if (all.length > 1) {
        const b = all.reduce((acc, c) => acc.extend(c), new maplibregl.LngLatBounds(all[0], all[0]));
        m.fitBounds(b, { padding: 70, duration: 700, maxZoom: 17 });
      }
    };
    applyRef.current = apply;
    if (ready.current) apply();
  }, [best, shortest, markers]);

  return (
    <div className="relative h-full w-full">
      <div ref={el} className="h-full w-full" role="application" aria-label="Map showing the least-resistance route in amber and the shortest route dashed grey" />
      {pickHint && (
        <div className="pointer-events-none absolute left-1/2 top-4 -translate-x-1/2 rounded-full bg-[#0b0f19]/90 px-4 py-2 text-sm font-bold text-amber-300 shadow-lg" aria-live="polite">
          {pickHint}
        </div>
      )}
      <div className="absolute bottom-3 left-3 flex flex-col gap-1 rounded-lg bg-[#0b0f19]/85 p-3 text-xs text-slate-200" aria-hidden>
        <span><i className="mr-2 inline-block h-1.5 w-6 rounded bg-amber-400 align-middle" />Least resistance</span>
        <span><i className="mr-2 inline-block h-0 w-6 border-t-2 border-dashed border-slate-400 align-middle" />Shortest</span>
        <span><i className="mr-2 inline-block h-2.5 w-2.5 rounded-full bg-sky-400 align-middle" />Accessible crossing</span>
        <span><i className="mr-2 inline-block h-2.5 w-2.5 rounded-full bg-orange-500 align-middle" />Crossing to note</span>
        <span><i className="mr-2 inline-block h-2.5 w-2.5 rounded-full bg-red-500 align-middle" />Crowd report</span>
      </div>
    </div>
  );
}
