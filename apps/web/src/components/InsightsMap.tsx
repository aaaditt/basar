"use client";

import { useEffect, useRef } from "react";
import * as maplibregl from "maplibre-gl";
import type { GeoJSONSource, Map as MlMap } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import type { Fix, Insights, LatLon } from "@/lib/api";

maplibregl.setWorkerUrl("/maplibre/maplibre-gl-worker.mjs");
const STYLE = "https://tiles.openfreemap.org/styles/positron";

/** One-hue sequential ramp (warm umber on paper, light -> dark = smooth -> hard going). */
export const RAMP: [number, string][] = [[0, "#efe4cf"], [20, "#d9b98a"], [40, "#b8834f"], [60, "#8a5232"], [80, "#5c2e1c"], [100, "#2b160e"]];
export type Layer = "friction" | "gaps";

/** Raw 0-100 value per cell for a layer (higher = worse), or null when unknown. */
export const cellValue = (p: { ease: number; coverage: number | null }, layer: Layer) =>
  layer === "friction" ? 100 - p.ease : p.coverage === null ? null : Math.round((1 - p.coverage) * 100);

/** 5th-95th percentile domain, so a city whose cells sit in a narrow band still shows contrast. */
export function domainOf(values: (number | null)[]): [number, number] {
  const v = values.filter((x): x is number => x !== null).sort((a, b) => a - b);
  if (!v.length) return [0, 100];
  const lo = v[Math.floor(v.length * 0.05)], hi = v[Math.min(v.length - 1, Math.floor(v.length * 0.95))];
  return hi - lo < 10 ? [Math.max(0, lo - 5), Math.min(100, lo + 5)] : [lo, hi];
}

/** Escape server-supplied text before it goes into popup HTML. */
const esc = (v: unknown) => String(v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

// Inline so the markers never depend on stylesheet loading order.
// Default: ink disc, paper numeral. Selected: saffron disc, ink numeral, larger.
const MARKER = {
  width: "28px", height: "28px", borderRadius: "9999px", background: "#16181d", color: "#f3eee4",
  font: "700 13px/1 var(--font-display), Georgia, serif", border: "2px solid #f3eee4",
  boxShadow: "0 0 0 1px #16181d, 0 1px 3px rgba(22,24,29,0.35)", cursor: "pointer", display: "grid", placeItems: "center", padding: "0",
};
const MARKER_ON = {
  width: "38px", height: "38px", background: "#e3a23b", color: "#16181d",
  font: "700 16px/1 var(--font-display), Georgia, serif", border: "2px solid #16181d",
  boxShadow: "0 0 0 3px #f3eee4, 0 0 0 5px #16181d",
};

const empty = { type: "FeatureCollection" as const, features: [] };

export default function InsightsMap({ center, data, layer, fixes, focus, onFix }: {
  center: LatLon; data: Insights | null; layer: Layer; fixes: Fix[]; focus: number | null; onFix: (i: number) => void;
}) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<MlMap | null>(null);
  const markers = useRef<maplibregl.Marker[]>([]);
  const applyRef = useRef<() => void>(() => {});
  const fixRef = useRef(onFix);
  useEffect(() => { fixRef.current = onFix; }, [onFix]);

  useEffect(() => {
    if (!el.current) return;
    const m = new maplibregl.Map({ container: el.current, style: STYLE, center: [center.lon, center.lat], zoom: 13.6, attributionControl: { compact: true } });
    m.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
    m.on("load", () => {
      m.addSource("cells", { type: "geojson", data: empty });
      m.addLayer({
        id: "cells", type: "fill", source: "cells",
        filter: ["!=", ["get", "v"], null],
        paint: {
          "fill-color": ["interpolate", ["linear"], ["get", "v"], ...RAMP.flat()] as unknown as maplibregl.ExpressionSpecification,
          "fill-opacity": 0.7,
        },
      });
      m.addLayer({ id: "cells-gap", type: "line", source: "cells", paint: { "line-color": "#f3eee4", "line-width": 1 } });
      m.addLayer({ id: "cells-hover", type: "line", source: "cells", paint: { "line-color": "#16181d", "line-width": 2.5 }, filter: ["==", ["id"], -1] });
      const pop = new maplibregl.Popup({ closeButton: false, closeOnClick: false, maxWidth: "260px" });
      m.on("mousemove", "cells", (e) => {
        const f = e.features?.[0];
        if (!f) return;
        m.setFilter("cells-hover", ["==", ["id"], f.id ?? -1]);
        const p = f.properties as Record<string, string | number>;
        const issues = JSON.parse(String(p.issues ?? "[]")) as string[];
        const cov = p.coverage === null || p.coverage === undefined || p.coverage === "null" ? "n/a" : `${Math.round(Number(p.coverage) * 100)}%`;
        pop.setLngLat(e.lngLat).setHTML(
          `<div style="font:13px/1.45 var(--font-sans),system-ui,sans-serif;color:#16181d"><strong>Ease ${esc(p.ease)}/100</strong> · data ${esc(cov)}<br>${esc(p.street_m)} m of paths${Number(p.blocked) ? ` · <b>${Number(p.blocked)} barrier${Number(p.blocked) > 1 ? "s" : ""}</b>` : ""}` +
          (issues.length ? `<br><span style="color:#4b5059">${issues.map(esc).join("<br>")}</span>` : "") + "</div>",
        ).addTo(m);
        m.getCanvas().style.cursor = "crosshair";
      });
      m.on("mouseleave", "cells", () => { pop.remove(); m.setFilter("cells-hover", ["==", ["id"], -1]); m.getCanvas().style.cursor = ""; });
      applyRef.current();
    });
    map.current = m;
    return () => { m.remove(); map.current = null; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => { map.current?.flyTo({ center: [center.lon, center.lat], zoom: 13.6, duration: 900 }); }, [center.lat, center.lon]);

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const apply = () => {
      const feats = (data?.cells.features ?? []).map((f, i) => ({
        ...f, id: i,
        properties: { ...f.properties, v: cellValue(f.properties, layer) },
      }));
      const [lo, hi] = domainOf(feats.map((f) => f.properties.v));
      for (const f of feats) if (f.properties.v !== null) f.properties.v = Math.max(0, Math.min(100, ((f.properties.v - lo) / (hi - lo)) * 100));
      (m.getSource("cells") as GeoJSONSource | undefined)?.setData({ type: "FeatureCollection", features: feats });
      markers.current.forEach((mk) => mk.remove());
      markers.current = fixes.map((f, i) => {
        const b = document.createElement("button");
        Object.assign(b.style, MARKER);
        b.textContent = String(i + 1);
        b.setAttribute("aria-label", `Fix ${i + 1}: ${f.why.join(", ")}${f.near ? ` near ${f.near}` : ""}, unlocks ${f.gain_m} metres`);
        b.onclick = () => fixRef.current(i);
        return new maplibregl.Marker({ element: b }).setLngLat([f.lon, f.lat]).addTo(m);
      });
    };
    applyRef.current = apply;
    if (m.isStyleLoaded() && m.getSource("cells")) apply();
  }, [data, layer, fixes]);

  useEffect(() => {
    if (focus === null || !fixes[focus]) return;
    map.current?.flyTo({ center: [fixes[focus].lon, fixes[focus].lat], zoom: 17, duration: 900 });
    markers.current.forEach((mk, i) => {
      const on = i === focus;
      Object.assign(mk.getElement().style, on ? MARKER_ON : {
        width: MARKER.width, height: MARKER.height, background: MARKER.background, color: MARKER.color,
        font: MARKER.font, border: MARKER.border, boxShadow: MARKER.boxShadow,
      });
      if (on) mk.getElement().setAttribute("aria-current", "true"); else mk.getElement().removeAttribute("aria-current");
      if (on) mk.getElement().parentElement?.appendChild(mk.getElement()); // bring to front
    });
  }, [focus, fixes]);

  return <div ref={el} className="h-full w-full" role="region" aria-label="Accessibility heatmap. The fix list beside the map has the same information as text." />;
}
