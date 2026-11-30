"""Least-resistance routing over an OSM walk graph, with explainable scoring."""
from __future__ import annotations

import math
from collections import defaultdict
from dataclasses import dataclass, field
from typing import Any

import networkx as nx
import numpy as np

from .cost import Context, Eval, Profile, load_weights, match_when, tag_values

EARTH_R = 6_371_000.0


def haversine(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lon2 - lon1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_R * math.asin(math.sqrt(a))


def bearing(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    x = math.sin(dl) * math.cos(p2)
    y = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return (math.degrees(math.atan2(x, y)) + 360) % 360


class NoRoute(Exception):
    pass


@dataclass
class RouteResult:
    nodes: list[Any]
    length_m: float
    eta_s: float
    cost_s: float
    blocked_by: list[str]
    ease_score: int
    confidence: float | None
    confidence_detail: list[dict[str, Any]]
    ledger: list[dict[str, Any]]
    geometry: list[list[float]]
    steps: list[dict[str, Any]] = field(default_factory=list)
    origin_snap_m: int = 0
    dest_snap_m: int = 0

    def to_json(self) -> dict[str, Any]:
        return {
            "length_m": round(self.length_m, 1),
            "eta_s": round(self.eta_s),
            "eta_min": round(self.eta_s / 60, 1),
            "cost_s": round(self.cost_s),
            "ease_score": self.ease_score,
            "confidence": None if self.confidence is None else round(self.confidence, 2),
            "confidence_detail": self.confidence_detail,
            "blocked_by": self.blocked_by,
            "ledger": self.ledger,
            "geometry": self.geometry,
            "steps": self.steps,
            "origin_snap_m": self.origin_snap_m,
            "dest_snap_m": self.dest_snap_m,
        }


class CityGraph:
    """A walk graph plus live obstacle reports for one city."""

    def __init__(self, city_id: str, G: nx.MultiDiGraph):
        self.city_id = city_id
        self.G = G
        self._ids = list(G.nodes)
        self._lat = np.array([G.nodes[n]["y"] for n in self._ids])
        self._lon = np.array([G.nodes[n]["x"] for n in self._ids])
        # reports keyed by node id or (u, v) edge pair (both directions stored)
        self.node_reports: dict[Any, list[dict[str, Any]]] = defaultdict(list)
        self.edge_reports: dict[tuple[Any, Any], list[dict[str, Any]]] = defaultdict(list)
        self._reports_version = 0
        self._components: dict[tuple[str, int], set[Any]] = {}
        self._indoor_sig: Any = None
        self._indoor_nodes: set[Any] = set()

    def _reindex(self) -> None:
        self._ids = list(self.G.nodes)
        self._lat = np.array([self.G.nodes[n]["y"] for n in self._ids])
        self._lon = np.array([self.G.nodes[n]["x"] for n in self._ids])

    # -- crowdsourced indoor venues ----------------------------------------------------
    LINK_LIMIT_M = 35.0

    def set_indoor(self, exported: list[dict[str, Any]], sig: Any) -> None:
        """Splice recorded venue graphs (see indoor.export_graph) into the walk graph.

        Venue nodes carry OSM-style tags, so profiles, scores, bundles and the offline
        router treat a recorded elevator exactly like a mapped one. Entrances/platforms
        are linked to the nearest street node.
        """
        if sig == self._indoor_sig:
            return
        self.G.remove_nodes_from(self._indoor_nodes)
        for n in self._indoor_nodes:
            self.node_reports.pop(n, None)
        self._indoor_nodes = set()
        self._reindex()  # outdoor-only index for linking

        links: list[tuple[Any, Any, float]] = []
        for ex in exported:
            for n in ex["nodes"]:
                if n["link"]:
                    out = self.nearest_nodes(n["lat"], n["lon"])[0]
                    d = haversine(n["lat"], n["lon"], self.G.nodes[out]["y"], self.G.nodes[out]["x"])
                    if d <= self.LINK_LIMIT_M:
                        links.append((n["id"], out, max(d, 1.0)))
        for ex in exported:
            for n in ex["nodes"]:
                self.G.add_node(n["id"], y=n["lat"], x=n["lon"], **n["tags"])
                self._indoor_nodes.add(n["id"])
            for e in ex["edges"]:
                self.G.add_edge(e["u"], e["v"], length=e["length"], **e["tags"])
                self.G.add_edge(e["v"], e["u"], length=e["length"], **e["tags"])
            for r in ex["reports"]:
                self.node_reports[r["node"]].append(r)
        for a, b, d in links:
            tags = {"highway": "footway", "pathwise:link": "yes"}
            self.G.add_edge(a, b, length=d, **tags)
            self.G.add_edge(b, a, length=d, **tags)
        self._reindex()
        self._components.clear()
        self._indoor_sig = sig

    # -- spatial helpers -----------------------------------------------------------
    def nearest_nodes(self, lat: float, lon: float, k: int = 1) -> list[Any]:
        # Equirectangular approximation is plenty at city scale.
        dx = (self._lon - lon) * math.cos(math.radians(lat))
        dy = self._lat - lat
        d2 = dx * dx + dy * dy
        idx = np.argsort(d2)[:k] if k > 1 else [int(np.argmin(d2))]
        return [self._ids[i] for i in idx]

    SNAP_LIMIT_M = 40.0  # a report further than this from any path is not attached

    def nearest_edge(self, lat: float, lon: float, max_m: float = float("inf")) -> tuple[Any, Any]:
        best, best_d = None, float("inf")
        for n in self.nearest_nodes(lat, lon, k=6):
            for _, v in self.G.out_edges(n):
                d = _point_segment_m(lat, lon, self.G.nodes[n], self.G.nodes[v])
                if d < best_d:
                    best, best_d = (n, v), d
        if best is None or best_d > max_m:
            raise NoRoute("No edge near that point")
        return best

    # -- reports -------------------------------------------------------------------
    def set_reports(self, reports: list[dict[str, Any]]) -> None:
        sig = hash(tuple(sorted((r.get("id", ""), r.get("confirmations", 1)) for r in reports if r.get("city") == self.city_id)))
        if sig == self._reports_version and self._components:
            return
        self._reports_version = sig
        self._components.clear()
        self.edge_reports.clear()  # node_reports belong to indoor venues (set_indoor)
        for rep in reports:
            if rep.get("city") != self.city_id:
                continue
            try:
                u, v = self.nearest_edge(rep["lat"], rep["lon"], self.SNAP_LIMIT_M)
            except NoRoute:
                continue  # not on a mapped path; never attach it to some distant street
            self.edge_reports[(u, v)].append(rep)
            self.edge_reports[(v, u)].append(rep)

    # -- evaluation ----------------------------------------------------------------
    def _best_edge(self, profile: Profile, u: Any, v: Any) -> tuple[dict[str, Any], Eval]:
        reps = self.edge_reports.get((u, v), ())
        best: tuple[dict[str, Any], Eval] | None = None
        for data in self.G[u][v].values():
            ev = profile.eval_edge(data, float(data.get("length", 0.0)), reps)
            if best is None or (not ev.blocked and (best[1].blocked or ev.cost_s < best[1].cost_s)):
                best = (data, ev)
        assert best is not None
        return best

    def _weight_fn(self, profile: Profile, shortest: bool):
        node_cache: dict[Any, Eval] = {}

        def weight(u: Any, v: Any, _edges: dict[Any, Any]) -> float | None:
            if shortest:
                return min(float(d.get("length", 0.0)) for d in _edges.values())
            _, ev = self._best_edge(profile, u, v)
            if ev.blocked:
                return None
            nev = node_cache.get(v)
            if nev is None:
                nev = node_cache[v] = profile.eval_node(self.G.nodes[v], self.node_reports.get(v, ()))
            if nev.blocked:
                return None
            return ev.cost_s + nev.cost_s

        return weight

    def _usable(self, profile: Profile, n: Any) -> bool:
        """A node the profile can stand on and leave (not a raised curb / steps-only spot)."""
        if profile.eval_node(self.G.nodes[n], self.node_reports.get(n, ())).blocked:
            return False
        for _, v in self.G.out_edges(n):
            if not self._best_edge(profile, n, v)[1].blocked and not profile.eval_node(self.G.nodes[v]).blocked:
                return True
        return False

    def main_component(self, profile: Profile) -> set[Any]:
        """Largest set of nodes mutually reachable under this profile's hard blocks.

        Snapping into it stops a pin from landing on a stairs-only island (e.g. inside an
        elevated metro station whose elevator isn't mapped). Cached per profile + reports.
        """
        key = (profile.name, self._reports_version)
        if key not in self._components:
            H = nx.Graph()
            node_ok = {n: not profile.eval_node(d, self.node_reports.get(n, ())).blocked for n, d in self.G.nodes(data=True)}
            for u, v, data in self.G.edges(data=True):
                if node_ok[u] and node_ok[v] and not profile.eval_edge(data, float(data.get("length", 0)), self.edge_reports.get((u, v), ())).blocked:
                    H.add_edge(u, v)
            self._components[key] = max(nx.connected_components(H), key=len) if len(H) else set()
        return self._components[key]

    def snap_candidates(self, lat: float, lon: float, profile: Profile, shortest: bool, k: int = 4) -> list[Any]:
        """Nearest nodes this profile can actually route from. A pin on the Altes Museum
        stairs must snap to the step-free path beside it, not to the staircase."""
        if shortest:
            return self.nearest_nodes(lat, lon, k=1)
        comp = self.main_component(profile)
        near = self.nearest_nodes(lat, lon, k=400)
        good = [n for n in near if n in comp and self._usable(profile, n)]
        return good[:k] or near[:1]

    def route(self, origin: tuple[float, float], dest: tuple[float, float], profile: Profile, shortest: bool = False) -> RouteResult:
        # Admissible A* heuristic: straight-line distance at profile speed, scaled by a
        # floor below the product of all "good" multipliers (e.g. 0.85 tactile x 0.85
        # indoor = 0.72), so the heuristic never overestimates.
        floor = 1.0 if shortest else 0.5 / profile.speed
        weight = self._weight_fn(profile, shortest)
        sources = self.snap_candidates(*origin, profile, shortest)
        targets = self.snap_candidates(*dest, profile, shortest)

        for s in sources[:2]:
            for t in targets:
                tlat, tlon = self.G.nodes[t]["y"], self.G.nodes[t]["x"]

                def h(n: Any, _t: Any, tlat: float = tlat, tlon: float = tlon) -> float:
                    return haversine(self.G.nodes[n]["y"], self.G.nodes[n]["x"], tlat, tlon) * floor

                try:
                    path = nx.astar_path(self.G, s, t, heuristic=h, weight=weight)
                except (nx.NetworkXNoPath, nx.NodeNotFound):
                    continue
                res = self.evaluate(path, profile)
                res.origin_snap_m = round(haversine(*origin, self.G.nodes[s]["y"], self.G.nodes[s]["x"]))
                res.dest_snap_m = round(haversine(*dest, tlat, tlon))
                return res
        raise NoRoute(f"No {'shortest' if shortest else profile.name.replace('_', ' ')} route between these points")

    def evaluate(self, path: list[Any], profile: Profile) -> RouteResult:
        length = eta = cost = 0.0
        blocked: list[str] = []
        node_hits: dict[str, dict[str, Any]] = {}
        edge_hits: dict[str, dict[str, Any]] = {}
        geometry: list[list[float]] = []
        segments: list[dict[str, Any]] = []
        checks = profile.cfg["confidence_checks"]
        check_tot = [0.0] * len(checks)
        check_ok = [0.0] * len(checks)

        def add_hits(store: dict[str, dict[str, Any]], ev: Eval, amount: float) -> None:
            for hit in ev.hits:
                rec = store.setdefault(hit.rule_id, {"id": hit.rule_id, "label": hit.label, "label_plural": hit.label_plural or _plural(hit.label),
                                                     "kind": hit.kind, "scope": hit.scope, "amount": 0.0})
                rec["amount"] += amount

        for u, v in zip(path, path[1:]):
            data, ev = self._best_edge(profile, u, v)
            nev = profile.eval_node(self.G.nodes[v], self.node_reports.get(v, ()))
            seg_len = float(data.get("length", 0.0))
            length += seg_len
            eta += ev.eta_s + nev.eta_s
            cost += ev.cost_s + nev.cost_s
            for e in (ev, nev):
                if e.blocked:
                    blocked += [h.label for h in e.hits if h.blocking]
            add_hits(edge_hits, ev, seg_len)
            add_hits(node_hits, nev, 1)

            for i, chk in enumerate(checks):
                if chk["scope"] == "edge" and match_when(data, chk["when"]):
                    check_tot[i] += seg_len
                    if all(tag_values(data, k) for k in chk["requires"]):
                        check_ok[i] += seg_len
                elif chk["scope"] == "node" and match_when(self.G.nodes[v], chk["when"]):
                    check_tot[i] += 1
                    if all(tag_values(self.G.nodes[v], k) for k in chk["requires"]):
                        check_ok[i] += 1

            coords = _edge_coords(self.G, u, v, data)
            geometry.extend(coords if not geometry else coords[1:])
            segments.append({"u": u, "v": v, "length": seg_len, "name": _name(data), "node_hits": nev.hits})

        base = length / profile.speed if length else 0.0
        ease = 0 if blocked else (100 if cost <= 0 else int(round(min(100.0, 100.0 * base / cost))))

        conf_detail = []
        for i, chk in enumerate(checks):
            if check_tot[i] > 0:
                conf_detail.append({"label": chk["label"], "coverage": round(check_ok[i] / check_tot[i], 2)})
        confidence = sum(c["coverage"] for c in conf_detail) / len(conf_detail) if conf_detail else None

        ledger = sorted(
            [{**r, "amount": round(r["amount"]) if r["scope"] == "edge" else int(r["amount"]), "unit": "m" if r["scope"] == "edge" else "count"}
             for r in list(node_hits.values()) + list(edge_hits.values())],
            key=lambda r: ({"bad": 0, "uncertain": 1, "good": 2}[r["kind"]], -r["amount"]),
        )
        res = RouteResult(path, length, eta, cost, sorted(set(blocked)), ease, confidence, conf_detail, ledger, geometry)
        res.steps = _steps(self.G, segments)
        return res


# --------------------------------------------------------------------------- comparison

def compare(best: RouteResult, shortest: RouteResult) -> dict[str, Any]:
    """Explain the trade-off between the least-resistance and the shortest route."""
    def counts(r: RouteResult) -> dict[str, dict[str, Any]]:
        return {e["id"]: e for e in r.ledger}

    b, s = counts(best), counts(shortest)
    avoided, gained = [], []
    for rid, rec in s.items():
        if rec["kind"] in ("bad", "uncertain"):
            diff = rec["amount"] - b.get(rid, {}).get("amount", 0)
            if diff > 0 and (rec["unit"] == "count" or diff >= 20):
                avoided.append({"id": rid, "label": rec["label"], "label_plural": rec["label_plural"], "amount": diff, "unit": rec["unit"], "kind": rec["kind"]})
    for rid, rec in b.items():
        if rec["kind"] == "good":
            diff = rec["amount"] - s.get(rid, {}).get("amount", 0)
            if diff > 0 and (rec["unit"] == "count" or diff >= 20):
                gained.append({"id": rid, "label": rec["label"], "label_plural": rec["label_plural"], "amount": diff, "unit": rec["unit"]})

    extra_s = best.eta_s - shortest.eta_s
    same = best.nodes == shortest.nodes
    return {
        "same_route": same,
        "extra_eta_s": round(extra_s),
        "extra_length_m": round(best.length_m - shortest.length_m),
        "avoided": avoided,
        "gained": gained,
        "shortest_blocked_by": shortest.blocked_by,
        "summary": _summary(same, extra_s, avoided, gained, shortest.blocked_by),
    }


def _fmt(item: dict[str, Any]) -> str:
    if item["unit"] == "m":
        return f"{item['amount']} m of {item['label']}"
    n = item["amount"]
    return f"{n} {item['label'] if n == 1 else item['label_plural']}"


def _plural(label: str) -> str:
    return label if label.endswith("s") else label + "s"


def _join(parts: list[str]) -> str:
    return parts[0] if len(parts) == 1 else ", ".join(parts[:-1]) + " and " + parts[-1]


def _summary(same: bool, extra_s: float, avoided: list, gained: list, blocked: list[str]) -> str:
    if same:
        return "The shortest route is already the easiest one for your profile."
    mins = round(extra_s / 60)
    time_part = f"Adds {mins} min" if mins > 0 else ("Saves time" if mins < 0 else "Takes about the same time")
    bits = []
    if blocked:
        bits.append(f"the shortest route is impassable ({_join(blocked)})")
    if avoided:
        bits.append("avoids " + _join([_fmt(a) for a in avoided[:3]]))
    if gained:
        bits.append("uses " + _join([_fmt(g) for g in gained[:2]]))
    return f"{time_part}; " + "; ".join(bits) + "." if bits else f"{time_part} for a smoother route."


# --------------------------------------------------------------------------- geometry & steps

def _name(data: dict[str, Any]) -> str | None:
    names = tag_values(data, "name")
    return names[0] if names else None


def _edge_coords(G: nx.MultiDiGraph, u: Any, v: Any, data: dict[str, Any]) -> list[list[float]]:
    geom = data.get("geometry")
    if geom is not None:
        pts = geom.coords if hasattr(geom, "coords") else geom  # shapely or [(lon, lat), ...]
        coords = [[float(x), float(y)] for x, y in pts]
        # osmnx stores geometry in u->v order, but be defensive.
        ux, uy = G.nodes[u]["x"], G.nodes[u]["y"]
        if (coords[0][0] - ux) ** 2 + (coords[0][1] - uy) ** 2 > (coords[-1][0] - ux) ** 2 + (coords[-1][1] - uy) ** 2:
            coords.reverse()
        return coords
    return [[G.nodes[u]["x"], G.nodes[u]["y"]], [G.nodes[v]["x"], G.nodes[v]["y"]]]


def _turn_word(delta: float) -> str:
    d = (delta + 540) % 360 - 180  # -180..180, positive = right
    a = abs(d)
    if a < 25:
        return "continue straight"
    side = "right" if d > 0 else "left"
    if a < 60:
        return f"bear {side}"
    if a < 135:
        return f"turn {side}"
    return f"make a sharp {side}"


def _steps(G: nx.MultiDiGraph, segments: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Group segments into spoken instructions; announce turns, crossings and hazards."""
    steps: list[dict[str, Any]] = []
    if not segments:
        return steps

    def seg_bearing(seg: dict[str, Any], at_end: bool) -> float:
        a, b = G.nodes[seg["u"]], G.nodes[seg["v"]]
        return bearing(a["y"], a["x"], b["y"], b["x"])

    first = segments[0]
    compass = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"]
    head = compass[int(((seg_bearing(first, False) + 22.5) % 360) // 45)]
    cur = {"instruction": f"Head {head}", "name": first["name"], "distance_m": 0.0, "notes": []}
    prev = None
    for seg in segments:
        if prev is not None:
            delta = seg_bearing(seg, False) - seg_bearing(prev, True)
            word = _turn_word(delta)
            changed_name = seg["name"] and seg["name"] != cur["name"]
            if word != "continue straight" or changed_name:
                steps.append(cur)
                cur = {"instruction": word.capitalize(), "name": seg["name"], "distance_m": 0.0, "notes": []}
        cur["distance_m"] += seg["length"]
        node = G.nodes[seg["v"]]
        if "elevator" in tag_values(node, "highway") and "elevator" not in tag_values(G.nodes[seg["u"]], "highway"):
            steps.append(cur)
            cur = {"instruction": f"Take the elevator ({_name(node) or 'recorded by visitors'})", "name": seg["name"], "distance_m": 0.0,
                   "notes": [h.label for h in seg["node_hits"] if h.rule_id != "elevator"], "lat": node["y"], "lon": node["x"]}
        elif "crossing" in tag_values(node, "highway"):
            feats = [h.label for h in seg["node_hits"]]
            steps.append(cur)
            cur = {"instruction": "Cross the street", "name": seg["name"], "distance_m": 0.0,
                   "notes": feats, "lat": node["y"], "lon": node["x"]}
        prev = seg
    steps.append(cur)

    out: list[dict[str, Any]] = []
    for st in steps:
        # Micro-steps (< 12 m) are noise for voice guidance: fold them into the previous one.
        special = st["instruction"] == "Cross the street" or st["instruction"].startswith("Take the elevator")
        if not special and st["distance_m"] < 12 and out and not (out[-1]["instruction"] == "Cross the street" or out[-1]["instruction"].startswith("Take the elevator")):
            out[-1]["distance_m"] += st["distance_m"]
            out[-1]["text"] = None
            continue
        st["distance_m"] = round(st["distance_m"])
        text = st["instruction"]
        if special:
            text += (" (" + ", ".join(st["notes"]) + ")") if st["notes"] else ""
        else:
            if st["name"]:
                text += f" on {st['name']}"
            text += f" for {st['distance_m']} m"
        st["text"] = text
        out.append(st)
    for st in out:  # re-render texts whose distance changed after folding
        if st["text"] is None:
            st["distance_m"] = round(st["distance_m"])
            st["text"] = f"{st['instruction']}{' on ' + st['name'] if st['name'] else ''} for {st['distance_m']} m"
    return out


def _point_segment_m(lat: float, lon: float, a: dict[str, Any], b: dict[str, Any]) -> float:
    k = math.cos(math.radians(lat)) * 111_320
    px, py = lon * k, lat * 110_540
    ax, ay, bx, by = a["x"] * k, a["y"] * 110_540, b["x"] * k, b["y"] * 110_540
    dx, dy = bx - ax, by - ay
    L2 = dx * dx + dy * dy
    t = 0.0 if L2 == 0 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / L2))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))


def all_profiles() -> list[dict[str, str]]:
    return [{"id": k, "label": v["label"]} for k, v in load_weights()["profiles"].items()]
