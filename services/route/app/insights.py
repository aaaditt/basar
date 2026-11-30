"""City accessibility insights: where the network fights each profile, and which single
fixes would help most.

* A grid heatmap (ease, blocking barriers, data coverage, top issues per cell).
* A ranked fix list: for every element that blocks a profile (raised kerb, steps, a crowd
  report), how much street becomes reachable from the main network if that one spot were
  fixed. This turns routing data into a to-do list a city can act on.
* Survey targets: cells where the data needed to judge accessibility is missing, i.e. where
  an hour of OSM mapping (or a few Pathwise walks) helps most.
"""
from __future__ import annotations

import math
from collections import Counter
from typing import Any

import networkx as nx

from .cost import Profile, match_when, tag_values
from .router import CityGraph, haversine

BLOCKED_WEIGHT = 4.0  # a blocked metre counts as this many metres of free walking when scoring a cell


def _cells(cg: CityGraph, cell_m: float) -> tuple[float, float, float, float]:
    lat0 = float(cg._lat.mean())
    lon0 = float(cg._lon.mean())
    return lat0, lon0, cell_m / 111_320.0, cell_m / (111_320.0 * math.cos(math.radians(lat0)))


def compute(cg: CityGraph, profile: Profile, cell_m: float = 150.0) -> dict[str, Any]:
    G = cg.G
    lat0, lon0, dlat, dlon = _cells(cg, cell_m)

    def cell_of(lat: float, lon: float) -> tuple[int, int]:
        return math.floor((lat - lat0) / dlat), math.floor((lon - lon0) / dlon)

    cells: dict[tuple[int, int], dict[str, Any]] = {}

    def cell(lat: float, lon: float) -> dict[str, Any]:
        k = cell_of(lat, lon)
        if k not in cells:
            cells[k] = {"len": 0.0, "base": 0.0, "cost": 0.0, "blocked_len": 0.0, "blocked": 0, "issues": Counter(),
                        "chk_tot": 0.0, "chk_ok": 0.0, "reports": 0}
        return cells[k]

    checks = profile.cfg["confidence_checks"]

    def check(c: dict[str, Any], tags: dict[str, Any], scope: str, amount: float) -> None:
        for chk in checks:
            if chk["scope"] == scope and match_when(tags, chk["when"]):
                c["chk_tot"] += amount
                if all(tag_values(tags, k) for k in chk["requires"]):
                    c["chk_ok"] += amount

    # ---- nodes
    node_ok: dict[Any, bool] = {}
    blockers: list[dict[str, Any]] = []
    for n, d in G.nodes(data=True):
        reps = cg.node_reports.get(n, ())
        ev = profile.eval_node(d, reps)
        node_ok[n] = not ev.blocked
        c = cell(d["y"], d["x"])
        c["cost"] += ev.cost_s
        c["reports"] += len(reps)
        check(c, d, "node", 1.0)
        for h in ev.hits:
            if h.kind in ("bad", "uncertain"):
                c["issues"][h.label] += 1
        if ev.blocked:
            c["blocked"] += 1
            blockers.append({"type": "node", "nodes": [n], "lat": d["y"], "lon": d["x"],
                             "why": sorted({h.label for h in ev.hits if h.blocking}), "reported": bool(reps)})

    # ---- edges (undirected; both directions are stored)
    H = nx.Graph()
    H.add_nodes_from(n for n, ok in node_ok.items() if ok)
    seen: set[frozenset[Any]] = set()
    total_len = 0.0
    for u, v in G.edges():
        key = frozenset((u, v))
        if key in seen or u == v:
            continue
        seen.add(key)
        data, ev = cg._best_edge(profile, u, v)
        length = float(data.get("length", 0.0))
        total_len += length
        mlat, mlon = (G.nodes[u]["y"] + G.nodes[v]["y"]) / 2, (G.nodes[u]["x"] + G.nodes[v]["x"]) / 2
        c = cell(mlat, mlon)
        c["len"] += length
        base = length / profile.speed
        c["base"] += base
        check(c, data, "edge", length)
        for h in ev.hits:
            if h.kind in ("bad", "uncertain"):
                c["issues"][h.label] += 1
        if ev.blocked:
            c["blocked_len"] += length
            c["blocked"] += 1
            blockers.append({"type": "edge", "nodes": [u, v], "lat": mlat, "lon": mlon, "length_m": round(length),
                             "why": sorted({h.label for h in ev.hits if h.blocking}), "name": data.get("name"),
                             "reported": bool(cg.edge_reports.get((u, v)))})
        else:
            c["cost"] += ev.cost_s
            if node_ok[u] and node_ok[v]:
                H.add_edge(u, v, length=length)

    # ---- components and fix impact
    comp_of: dict[Any, int] = {}
    comp_len: list[float] = []
    for i, comp in enumerate(nx.connected_components(H)):
        for n in comp:
            comp_of[n] = i
        comp_len.append(sum(d["length"] for _, _, d in H.subgraph(comp).edges(data=True)))
    main = max(range(len(comp_len)), key=comp_len.__getitem__) if comp_len else -1
    reachable_len = comp_len[main] if main >= 0 else 0.0

    def street_name(b: dict[str, Any], around: set[Any]) -> str | None:
        if b.get("name") and not str(b["nodes"][0]).startswith("in:"):
            return b["name"] if isinstance(b["name"], str) else b["name"][0]
        for nb in [*around, *cg.nearest_nodes(b["lat"], b["lon"], k=40)]:
            for _, _, d in G.edges(nb, data=True):
                nm = d.get("name")
                if nm and "pathwise:seen" not in d:  # skip recorded indoor venues
                    return nm if isinstance(nm, str) else nm[0]
        return None

    # Several barriers often guard the same island (both flights of a footbridge): fixing any
    # one of them gives the same gain, so they collapse into one fix with alternatives.
    groups: dict[frozenset[int], dict[str, Any]] = {}
    for b in blockers:
        around: set[Any] = set(b["nodes"])
        if b["type"] == "node":
            around |= set(G.predecessors(b["nodes"][0])) | set(G.successors(b["nodes"][0]))
        comps = frozenset(comp_of[n] for n in around if n in comp_of)
        if main not in comps:
            continue
        gain = sum(comp_len[i] for i in comps if i != main)
        if gain < 25:
            continue
        if comps in groups:
            groups[comps]["alternatives"] += 1
            continue
        groups[comps] = {"lat": round(b["lat"], 6), "lon": round(b["lon"], 6), "type": b["type"], "why": b["why"],
                         "near": street_name(b, around), "gain_m": round(gain), "reported": b["reported"], "alternatives": 0}
    fixes = sorted(groups.values(), key=lambda f: -f["gain_m"])

    # ---- cells -> GeoJSON
    features = []
    city_issues: Counter[str] = Counter()
    for (i, j), c in cells.items():
        if c["len"] < 20:
            continue
        denom = c["cost"] + c["blocked_len"] / profile.speed * BLOCKED_WEIGHT
        ease = 100 if denom <= 0 else max(0, min(100, round(100 * c["base"] / denom)))
        coverage = round(c["chk_ok"] / c["chk_tot"], 2) if c["chk_tot"] else None
        city_issues.update(c["issues"])
        s, w = lat0 + i * dlat, lon0 + j * dlon
        ring = [[w, s], [w + dlon, s], [w + dlon, s + dlat], [w, s + dlat], [w, s]]
        features.append({"type": "Feature", "geometry": {"type": "Polygon", "coordinates": [[[round(x, 6), round(y, 6)] for x, y in ring]]},
                         "properties": {"ease": ease, "coverage": coverage, "blocked": c["blocked"], "street_m": round(c["len"]),
                                        "reports": c["reports"], "issues": [f"{k} ×{v}" for k, v in c["issues"].most_common(3)]}})

    survey = sorted((f for f in features if f["properties"]["coverage"] is not None and f["properties"]["street_m"] >= 300),
                    key=lambda f: (f["properties"]["coverage"], -f["properties"]["street_m"]))[:6]
    eases = [f["properties"]["ease"] for f in features]
    covs = [f["properties"]["coverage"] for f in features if f["properties"]["coverage"] is not None]
    return {
        "city": cg.city_id, "profile": profile.name, "cell_m": cell_m,
        "summary": {
            "street_km": round(total_len / 1000, 1),
            "reachable_pct": round(100 * reachable_len / total_len) if total_len else 0,
            "median_ease": sorted(eases)[len(eases) // 2] if eases else None,
            "coverage_pct": round(100 * sum(covs) / len(covs)) if covs else None,
            "blocking_elements": len(blockers),
            "top_issues": [{"label": k, "count": v} for k, v in city_issues.most_common(6)],
            "fix_gain_top10_m": sum(f["gain_m"] for f in fixes[:10]),
        },
        "cells": {"type": "FeatureCollection", "features": features},
        "fixes": fixes[:15],
        "survey": [{"center": [round((f["geometry"]["coordinates"][0][0][0] + f["geometry"]["coordinates"][0][2][0]) / 2, 6),
                               round((f["geometry"]["coordinates"][0][0][1] + f["geometry"]["coordinates"][0][2][1]) / 2, 6)],
                    "coverage": f["properties"]["coverage"], "street_m": f["properties"]["street_m"]} for f in survey],
    }


__all__ = ["compute", "haversine"]
