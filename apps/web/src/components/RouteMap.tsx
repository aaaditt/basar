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
      m.addLayer({ id: "shortest", type: "line", source: "shortest", paint: { "line-color": "#4b5059", "line-width": 3.5, "line-dasharray": [1.6, 1.4] }, layout: { "line-cap": "round" } });
      m.addLayer({ id: "best-casing", type: "line", source: "best", paint: { "line-color": "#16181d", "line-width": 9 }, layout: { "line-cap": "round", "line-join": "round" } });
      m.addLayer({ id: "best", type: "line", source: "best", paint: { "line-color": "#e3a23b", "line-width": 5 }, layout: { "line-cap": "round", "line-join": "round" } });
      m.addLayer({
        id: "markers", type: "circle", source: "markers",
        paint: {
          "circle-radius": ["match", ["get", "kind"], "origin", 9, "destination", 9, "report", 8, 5],
          "circle-color": ["match", ["get", "kind"], "origin", "#0b5c63", "destination", "#e3a23b", "crossing_good", "#0b5c63", "crossing_bad", "#9f3519", "report", "#9f3519", "#f3eee4"],
          "circle-stroke-color": ["match", ["get", "kind"], "destination", "#16181d", "report", "#16181d", "#f3eee4"],
          "circle-stroke-width": ["match", ["get", "kind"], "destination", 2.5, "report", 2.5, "origin", 3, 2],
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
      <div ref={el} className="h-full w-full" role="application" aria-label="Map showing the least-resistance route as a saffron line outlined in black and the shortest route as a dashed grey line" />
      {pickHint && (
        <div className="pointer-events-none absolute left-1/2 top-4 -translate-x-1/2 rounded-md border-2 border-ink bg-saffron px-4 py-2 text-sm font-bold text-ink shadow-[0_2px_0_#16181d]" aria-live="polite">
          {pickHint}
        </div>
      )}
      <div className="absolute bottom-3 left-3 flex flex-col gap-1.5 rounded-md border border-ink bg-paper/95 px-3 py-2.5 text-xs text-ink shadow-[0_1px_0_#16181d]" aria-hidden>
        <span className="eyebrow text-[10px]">Key</span>
        <span className="flex items-center gap-2"><i className="inline-block h-[7px] w-7 border-y-2 border-ink bg-saffron" />Least resistance</span>
        <span className="flex items-center gap-2"><i className="inline-block h-0 w-7 border-t-[3px] border-dashed border-ink-2" />Shortest</span>
        <span className="flex items-center gap-2"><i className="inline-block h-2.5 w-2.5 rounded-full border border-paper bg-teal outline outline-1 outline-ink" />Accessible crossing</span>
        <span className="flex items-center gap-2"><i className="inline-block h-2.5 w-2.5 rounded-full border border-paper bg-oxide outline outline-1 outline-ink" />Crossing to note</span>
        <span className="flex items-center gap-2"><i className="inline-block h-3 w-3 rounded-full border-2 border-ink bg-oxide" />Obstacle report</span>
      </div>
    </div>
  );
}
