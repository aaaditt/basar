"use client";

import type { Venue } from "@/lib/api";

const ICON: Record<string, string> = {
  entrance: "⇥", exit: "⇤", door: "▯", elevator: "⇅", stairs: "≋", escalator: "⟋", ramp: "◢", desk: "ⓘ",
  gate: "⫴", toilet: "WC", platform: "▭", shop: "◆", seating: "▫", destination: "★", landmark: "•",
};

/** Schematic floor plan of a crowdsourced venue graph for one level, with the guided path. */
export default function FloorPlan({ venue, level, path, live }: { venue: Venue; level: number; path?: string[]; live?: [number, number][] }) {
  const nodes = Object.values(venue.nodes);
  const pts = [...nodes.map((n) => [n.x, n.y] as [number, number]), ...(live ?? [])];
  if (!pts.length) return <p className="p-6 text-sm text-ink-2">No landmarks recorded yet. Be the first to map this venue.</p>;
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const pad = 8;
  const lvl = nodes.filter((n) => n.level === level);
  // A label goes left of its node when another landmark sits just to its right, so names never collide.
  const leftLabel = new Set(lvl.filter((n) => lvl.some((o) => o !== n && o.x > n.x && o.x - n.x < 16 && Math.abs(o.y - n.y) < 5)).map((n) => n.id));
  const labelW = (n: { label: string; seen: number }) => (n.label.length + (n.seen > 1 ? 3 : 0)) * 1.25 + 4;
  const right = Math.max(...lvl.filter((n) => !leftLabel.has(n.id)).map((n) => n.x + labelW(n)), ...xs);
  const left = Math.min(...lvl.filter((n) => leftLabel.has(n.id)).map((n) => n.x - labelW(n)), ...xs);
  let minX = left - pad, maxX = right + pad;
  const minY = Math.min(...ys) - pad, maxY = Math.max(...ys) + pad;
  const h = Math.max(maxY - minY, 20);
  if (maxX - minX < h * 1.2) { const grow = (h * 1.2 - (maxX - minX)) / 2; minX -= grow; maxX += grow; } // keep a landscape frame
  const w = maxX - minX;
  const sx = (x: number) => x - minX, sy = (y: number) => maxY - y; // north up
  const onPath = new Set(path ?? []);
  const pathEdge = (u: string, v: string) => path?.some((p, i) => (p === u && path[i + 1] === v) || (p === v && path[i + 1] === u));
  const obstaclesAt = new Map<string, number>();
  venue.obstacles.forEach((o) => obstaclesAt.set(o.node, (obstaclesAt.get(o.node) ?? 0) + 1));

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-full w-full" role="img"
      aria-label={`Floor plan of ${venue.name}, level ${level}: ${lvl.map((n) => n.label).join(", ")}`}>
      <defs>
        <pattern id="grid" width="5" height="5" patternUnits="userSpaceOnUse"><path d="M5 0H0V5" fill="none" stroke="#c9bfac" strokeWidth="0.12" /></pattern>
      </defs>
      <rect width={w} height={h} fill="#e9e2d4" />
      <rect width={w} height={h} fill="url(#grid)" />
      {venue.edges.map((e, i) => {
        const a = venue.nodes[e.u], b = venue.nodes[e.v];
        if (!a || !b || (a.level !== level && b.level !== level)) return null;
        if (a.level !== b.level) return null; // vertical connectors drawn as node badges
        const hot = pathEdge(e.u, e.v);
        const [x1, y1, x2, y2] = [sx(a.x), sy(a.y), sx(b.x), sy(b.y)];
        if (hot) return (
          <g key={i}>
            <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#16181d" strokeWidth={2.4} strokeLinecap="round" />
            <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#e3a23b" strokeWidth={1.5} strokeLinecap="round" />
          </g>
        );
        return <line key={i} x1={x1} y1={y1} x2={x2} y2={y2}
          stroke="#4b5059" strokeWidth={0.6} strokeLinecap="round"
          strokeDasharray={e.seen > 1 ? undefined : "1.5 1"} />;
      })}
      {live && live.length > 1 && (
        <polyline points={live.map(([x, y]) => `${sx(x)},${sy(y)}`).join(" ")} fill="none" stroke="#0b5c63" strokeWidth="0.9" strokeDasharray="1 1" />
      )}
      {lvl.map((n) => (
        <g key={n.id} transform={`translate(${sx(n.x)},${sy(n.y)})`}>
          {obstaclesAt.has(n.id) && <circle r="4.2" fill="none" stroke="#9f3519" strokeWidth="0.8" strokeDasharray="1.2 0.6" />}
          <circle r="2.6" fill={onPath.has(n.id) ? "#e3a23b" : "#f3eee4"} stroke={n.kind === "elevator" ? "#0b5c63" : "#16181d"} strokeWidth={n.kind === "elevator" ? 0.8 : 0.45} />
          <text textAnchor="middle" dy="0.9" fontSize="2.4" fill="#16181d" fontWeight="700">{ICON[n.kind] ?? "•"}</text>
          <text x={leftLabel.has(n.id) ? -3.6 : 3.6} textAnchor={leftLabel.has(n.id) ? "end" : "start"} dy="0.9" fontSize="2.3" fill="#16181d" paintOrder="stroke" stroke="#e9e2d4" strokeWidth="0.6" strokeLinejoin="round">{n.label}{n.seen > 1 ? ` ·${n.seen}` : ""}</text>
        </g>
      ))}
    </svg>
  );
}
