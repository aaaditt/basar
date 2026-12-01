"""Crowdsourced indoor memory.

A visitor's walk is recorded as a *trace*: walking segments from pedestrian dead
reckoning (steps x heading) plus landmarks marked by voice/button or suggested by the
glasses' camera. Traces from many visitors merge into one shared per-venue graph:

* landmarks of the same kind on the same level within MERGE_M are the same node; their
  position becomes the visit-weighted mean, which averages out PDR drift;
* reaching a known landmark resets the walker's position to it (drift reset);
* edges keep the mean walked distance and how many visits confirmed them;
* obstacles attach to the last landmark passed and decay like outdoor reports.

The venue graph is exported with OSM-style tags (indoor=yes, highway=elevator/steps...)
so the outdoor router, scores, offline bundles and the TS router all use it unchanged.
"""
from __future__ import annotations

import json
import math
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Literal

from .storage import store_path
from .cost import load_weights

STORE = store_path("venues.json")
MERGE_M = 4.0
DEFAULT_STEP_M = 0.7
CONNECTOR_M = 5.0
MAX_RADIUS_M = 300.0         # every landmark must lie within this distance of the venue anchor
MAX_CONNECTOR_SPAN_M = 10.0  # a lift/stair links points stacked (almost) vertically
CLEAR_MARGIN = 1             # clear votes must exceed confirmations by this many
_lock = threading.Lock()

LandmarkKind = Literal[
    "entrance", "exit", "door", "elevator", "stairs", "escalator", "ramp", "desk",
    "gate", "toilet", "platform", "shop", "seating", "destination", "landmark", "room",
]
ConnectorKind = Literal["elevator", "stairs", "escalator", "ramp"]
LINKABLE = {"entrance", "exit", "platform"}  # kinds joined to the outdoor street graph


# --------------------------------------------------------------------------- storage

def _read() -> dict[str, Any]:
    if not STORE.exists():
        return {}
    return json.loads(STORE.read_text(encoding="utf-8"))


def _write(data: dict[str, Any]) -> None:
    STORE.parent.mkdir(parents=True, exist_ok=True)
    STORE.write_text(json.dumps(data, indent=1), encoding="utf-8")


def version() -> float:
    return STORE.stat().st_mtime if STORE.exists() else 0.0


def _latlon(anchor: dict[str, float], x: float, y: float) -> tuple[float, float]:
    lat = anchor["lat"] + y / 110_540
    lon = anchor["lon"] + x / (111_320 * math.cos(math.radians(anchor["lat"])))
    return lat, lon


def _xy(anchor: dict[str, float], lat: float, lon: float) -> tuple[float, float]:
    return ((lon - anchor["lon"]) * 111_320 * math.cos(math.radians(anchor["lat"])), (lat - anchor["lat"]) * 110_540)


# --------------------------------------------------------------------------- venues

def list_venues(city: str | None = None) -> list[dict[str, Any]]:
    with _lock:
        data = _read()
    out = []
    for v in data.values():
        if city and v["city"] != city:
            continue
        out.append({
            "id": v["id"], "city": v["city"], "name": v["name"], "anchor": v["anchor"],
            "nodes": len(v["nodes"]), "edges": len(v["edges"]), "traces": v["traces"],
            "levels": sorted({n["level"] for n in v["nodes"].values()}),
            "active_obstacles": len(active_obstacles(v)),
            "has_step_free_vertical": any(e["kind"] in ("elevator", "ramp") for e in v["edges"]),
        })
    return out


def public(v: dict[str, Any]) -> dict[str, Any]:
    """Venue for API responses: no reporter / voter identities."""
    hidden = {"reporters", "clear_voters"}
    return {**v, "obstacles": [{k: val for k, val in o.items() if k not in hidden} for o in v["obstacles"]]}


def get_venue(venue_id: str) -> dict[str, Any] | None:
    with _lock:
        v = _read().get(venue_id)
    if v is None:
        return None
    return {**v, "obstacles": active_obstacles(v)}


def create_venue(city: str, name: str, lat: float, lon: float) -> dict[str, Any]:
    vid = uuid.uuid4().hex[:10]
    venue = {"id": vid, "city": city, "name": name, "anchor": {"lat": lat, "lon": lon},
             "created": time.time(), "nodes": {}, "edges": [], "obstacles": [], "traces": 0}
    with _lock:
        data = _read()
        data[vid] = venue
        _write(data)
    return venue


def active_obstacles(v: dict[str, Any], now: float | None = None) -> list[dict[str, Any]]:
    now = now or time.time()
    return [o for o in v["obstacles"]
            if now < o["last_confirmed"] + o["ttl_s"] and o.get("cleared_votes", 0) < o["confirmations"] + CLEAR_MARGIN]


def clear_obstacle(venue_id: str, obstacle_id: str, reporter: str) -> dict[str, Any] | None:
    with _lock:
        data = _read()
        v = data.get(venue_id)
        for o in (v or {}).get("obstacles", []):
            if o["id"] == obstacle_id:
                voters = o.setdefault("clear_voters", [])
                if reporter not in voters:
                    voters.append(reporter)
                    o["cleared_votes"] = len(voters)
                    _write(data)
                return o
    return None


# --------------------------------------------------------------------------- trace ingestion

def ingest_trace(venue_id: str, trace: dict[str, Any]) -> dict[str, Any]:
    """Merge one recorded walk into the shared venue graph. Returns what changed."""
    ttls = load_weights()["report_ttl_s"]
    step_m = float(trace.get("step_length_m") or DEFAULT_STEP_M)
    reporter = trace.get("reporter", "anon")
    now = time.time()
    summary = {"new_nodes": 0, "merged_nodes": 0, "new_edges": 0, "confirmed_edges": 0,
               "obstacles_added": 0, "obstacles_confirmed": 0, "drift_corrections_m": []}

    with _lock:
        data = _read()
        v = data.get(venue_id)
        if v is None:
            raise KeyError(venue_id)
        nodes, edges = v["nodes"], v["edges"]

        # Starting position: an existing node, or a lat/lon (first visit anchors the venue).
        start = trace["start"]
        if start.get("node_id") in nodes:
            n0 = nodes[start["node_id"]]
            x, y, level = n0["x"], n0["y"], n0["level"]
            prev: str | None = n0["id"]
        else:
            x, y = _xy(v["anchor"], start["lat"], start["lon"])
            level = int(start.get("level", 0))
            prev = None
        walked = 0.0
        pending_edge_kind = "walk"

        def place(kind: str, label: str | None, room: dict[str, Any] | None = None) -> str:
            nonlocal x, y, prev, walked, pending_edge_kind
            if math.hypot(x, y) > MAX_RADIUS_M:
                raise ValueError(f"Trace leaves the venue (more than {MAX_RADIUS_M:.0f} m from its entrance)")
            # Merge with a known landmark of the same kind/level nearby; otherwise create.
            best, best_d = None, MERGE_M
            for n in nodes.values():
                # Neighbouring rooms are often < MERGE_M apart: a numbered room only merges
                # with the same number (an unnumbered sighting can still confirm it).
                if n["kind"] == kind and n["level"] == level and not (
                        room and room.get("room_number") and n.get("room_number")
                        and _norm(n["room_number"]) != _norm(room["room_number"])):
                    d = math.hypot(n["x"] - x, n["y"] - y)
                    if d <= best_d:
                        best, best_d = n, d
            if best is not None:
                k = best["seen"]
                best["x"] = (best["x"] * k + x) / (k + 1)
                best["y"] = (best["y"] * k + y) / (k + 1)
                best["seen"] = k + 1
                best["last_seen"] = now
                if label and not best.get("label"):
                    best["label"] = label
                for k, val in (room or {}).items():
                    if val and not best.get(k):
                        best[k] = val
                summary["merged_nodes"] += 1
                summary["drift_corrections_m"].append(round(best_d, 2))
                node = best
                x, y = node["x"], node["y"]  # drift reset at a recognised landmark
            else:
                nid = f"n{len(nodes) + 1}_{uuid.uuid4().hex[:4]}"
                node = {"id": nid, "kind": kind, "label": label or kind.replace("_", " "), "level": level,
                        "x": x, "y": y, "seen": 1, "first_seen": now, "last_seen": now,
                        "link_outdoor": kind in LINKABLE}  # server-decided, never client-supplied
                node.update({k: val for k, val in (room or {}).items() if val})
                nodes[nid] = node
                summary["new_nodes"] += 1
            lat, lon = _latlon(v["anchor"], node["x"], node["y"])
            node["lat"], node["lon"] = lat, lon

            if prev is not None and prev != node["id"]:
                kind_e = pending_edge_kind
                if kind_e != "walk":
                    span = math.hypot(nodes[prev]["x"] - node["x"], nodes[prev]["y"] - node["y"])
                    if span > MAX_CONNECTOR_SPAN_M:
                        raise ValueError(f"{kind_e} would connect points {span:.0f} m apart horizontally")
                if walked > 0:
                    dist = walked
                elif kind_e != "walk":
                    dist = CONNECTOR_M  # vertical connector: nominal effort, never free
                else:
                    dist = math.hypot(nodes[prev]["x"] - node["x"], nodes[prev]["y"] - node["y"])
                existing = next((e for e in edges if {e["u"], e["v"]} == {prev, node["id"]} and e["kind"] == kind_e), None)
                if existing:
                    k = existing["seen"]
                    existing["dist_m"] = (existing["dist_m"] * k + dist) / (k + 1)
                    existing["seen"] = k + 1
                    summary["confirmed_edges"] += 1
                else:
                    edges.append({"u": prev, "v": node["id"], "kind": kind_e, "dist_m": dist, "seen": 1})
                    summary["new_edges"] += 1
            prev, walked, pending_edge_kind = node["id"], 0.0, "walk"
            return node["id"]

        for ev in trace["events"]:
            t = ev["type"]
            if t == "walk":
                d = ev["steps"] * step_m
                h = math.radians(ev["heading_deg"])
                x += d * math.sin(h)
                y += d * math.cos(h)
                walked += d
            elif t == "landmark":
                place(ev["kind"], ev.get("label"),
                      {k: ev.get(k) for k in ("room_number", "block", "side")})
            elif t == "level":
                via = ev["via"]
                # Place the connector where the walker actually is; reusing one marked
                # earlier (after walking away) would create a short "wormhole" edge.
                if prev is None or nodes[prev]["kind"] != via or walked > 0:
                    place(via, ev.get("label"))  # connector on the current level
                level += int(ev["delta"])
                pending_edge_kind = via
                walked = 0.0
                place(via, ev.get("label"))      # same connector on the new level
            elif t == "obstacle":
                at = prev or place("landmark", "unnamed spot")
                kind = ev["kind"] if ev["kind"] in ttls else "other"
                match = next((o for o in active_obstacles(v, now) if o["node"] == at and o["kind"] == kind), None)
                if match:
                    if reporter not in match["reporters"]:
                        match["reporters"].append(reporter)
                        match["confirmations"] += 1
                    match["last_confirmed"] = now
                    summary["obstacles_confirmed"] += 1
                else:
                    v["obstacles"].append({
                        "id": uuid.uuid4().hex[:10], "node": at, "kind": kind, "note": ev.get("note", ""),
                        "first_seen": now, "last_confirmed": now, "ttl_s": ttls[kind],
                        "confirmations": 1, "reporters": [reporter], "cleared_votes": 0, "clear_voters": [],
                    })
                    summary["obstacles_added"] += 1
            elif t == "clear":
                for o in active_obstacles(v, now):
                    if o["id"] == ev.get("obstacle_id"):
                        voters = o.setdefault("clear_voters", [])
                        if reporter not in voters:
                            voters.append(reporter)
                            o["cleared_votes"] = len(voters)

        v["traces"] += 1
        _write(data)
    return summary


# --------------------------------------------------------------------------- export as OSM-style graph

EDGE_TAGS = {
    "walk": {"highway": "corridor", "indoor": "yes", "surface": "indoor"},
    "ramp": {"highway": "footway", "indoor": "yes", "incline": "up", "surface": "indoor"},
    "stairs": {"highway": "steps", "indoor": "yes"},
    "escalator": {"highway": "steps", "conveying": "yes", "indoor": "yes"},
    "elevator": {"highway": "elevator", "indoor": "yes", "surface": "indoor"},
}
# Indoor obstacles are attached to an *area* (the landmark they were seen near), not to a
# passage, so blocking the node would cut off a whole lobby ("barrier in the lobby, pass on
# the left"). Only an out-of-service elevator truly removes a path; everything else is a
# heavy penalty plus a spoken warning.
OBSTACLE_TO_REPORT = {"barrier": "indoor_barrier", "construction": "indoor_barrier", "parked_vehicle": "indoor_barrier",
                      "wet_floor": "wet_floor", "crowd": "crowd", "broken_elevator": "broken_elevator", "other": "other"}


def node_tags(n: dict[str, Any]) -> dict[str, Any]:
    tags: dict[str, Any] = {"indoor": "yes", "name": n["label"], "level": str(n["level"]), "baseera:kind": n["kind"]}
    if n["kind"] == "elevator":
        tags["highway"] = "elevator"
    if n["kind"] in ("entrance", "exit"):
        tags["entrance"] = "yes"
    return tags


def plausible(v: dict[str, Any], e: dict[str, Any]) -> bool:
    """Reject edges that can't physically exist (defence in depth against crafted traces)."""
    a, b = v["nodes"][e["u"]], v["nodes"][e["v"]]
    span = math.hypot(a["x"] - b["x"], a["y"] - b["y"])
    if e["kind"] != "walk":
        return span <= MAX_CONNECTOR_SPAN_M
    return e["dist_m"] >= span * 0.8 - 1.0  # a walked path can't be shorter than the straight line


def export_graph(v: dict[str, Any]) -> dict[str, Any]:
    """Venue as tagged nodes/edges + obstacle reports, ready to splice into a city graph."""
    nodes = [{"id": f"in:{v['id']}:{n['id']}", "lat": n["lat"], "lon": n["lon"], "tags": node_tags(n),
              "link": n.get("link_outdoor", False)} for n in v["nodes"].values()]
    edges = [{"u": f"in:{v['id']}:{e['u']}", "v": f"in:{v['id']}:{e['v']}", "length": e["dist_m"],
              "tags": {**EDGE_TAGS[e["kind"]], "name": v["name"], "baseera:seen": e["seen"]}}
             for e in v["edges"] if plausible(v, e)]
    reports = [{"node": f"in:{v['id']}:{o['node']}", "kind": OBSTACLE_TO_REPORT.get(o["kind"], "other"),
                "note": o["note"], "confirmations": o["confirmations"]} for o in active_obstacles(v)]
    return {"nodes": nodes, "edges": edges, "reports": reports}


# --------------------------------------------------------------------------- indoor guidance

def _clock(delta: float) -> str:
    h = round(((delta + 360) % 360) / 30) % 12
    return "straight ahead" if h == 0 else f"at {h} o'clock"


def _turn(delta: float) -> str:
    d = (delta + 540) % 360 - 180
    if abs(d) < 25:
        return "straight ahead"
    side = "right" if d > 0 else "left"
    return f"slightly {side}" if abs(d) < 60 else (f"to your {side}" if abs(d) < 135 else f"behind you, on the {side}")


def guide(v: dict[str, Any], profile_name: str, from_node: str, to: str, step_m: float = DEFAULT_STEP_M,
          now: float | None = None) -> dict[str, Any]:
    """Spoken, landmark-to-landmark guidance inside a venue.

    Mirrored on-device by apps/web/src/lib/indoorGuide.ts (parity: scripts/indoor.test.ts).
    """
    import networkx as nx

    from .cost import Profile

    prof = Profile(profile_name)
    nodes = v["nodes"]
    now = now or time.time()
    obstacles = active_obstacles(v, now)
    obs_at: dict[str, list[dict[str, Any]]] = {}
    for o in obstacles:
        obs_at.setdefault(o["node"], []).append(o)

    G = nx.Graph()
    for e in v["edges"]:
        if not plausible(v, e):
            continue
        tags = EDGE_TAGS[e["kind"]]
        ev = prof.eval_edge(tags, e["dist_m"])
        nv = prof.eval_node(node_tags(nodes[e["v"]]), [{"kind": OBSTACLE_TO_REPORT.get(o["kind"], "other")} for o in obs_at.get(e["v"], [])])
        nu = prof.eval_node(node_tags(nodes[e["u"]]), [{"kind": OBSTACLE_TO_REPORT.get(o["kind"], "other")} for o in obs_at.get(e["u"], [])])
        if ev.blocked or nv.blocked or nu.blocked:
            continue
        G.add_edge(e["u"], e["v"], w=ev.cost_s + (nv.cost_s + nu.cost_s) / 2, kind=e["kind"], dist=e["dist_m"])

    if from_node not in nodes:
        raise KeyError("from")
    targets = [to] if to in nodes else [n["id"] for n in nodes.values() if n["kind"] == to]
    if not targets:
        raise KeyError("to")
    best_path, best_cost = None, math.inf
    for t in targets:
        try:
            c, p = nx.single_source_dijkstra(G, from_node, t, weight="w")
        except (nx.NetworkXNoPath, nx.NodeNotFound):
            continue
        if c < best_cost:
            best_path, best_cost = p, c
    if best_path is None:
        return {"found": False, "reason": f"No {prof.cfg['label'].lower()}-accessible path recorded yet.", "steps": []}

    blind = profile_name in ("blind", "low_vision")
    steps: list[dict[str, Any]] = []
    heading = None
    total = 0.0
    for a, b in zip(best_path, best_path[1:]):
        na, nb, ed = nodes[a], nodes[b], G[a][b]
        total += ed["dist"]
        if ed["kind"] in ("elevator", "stairs", "escalator", "ramp"):
            direction = "up" if nb["level"] > na["level"] else "down"
            text = f"Take the {ed['kind']} {direction} to level {nb['level']}."
        else:
            bearing = math.degrees(math.atan2(nb["x"] - na["x"], nb["y"] - na["y"])) % 360
            where = "ahead" if heading is None else (_clock(bearing - heading) if blind else _turn(bearing - heading))
            heading = bearing
            n_steps = max(1, round(ed["dist"] / step_m))
            text = f"Walk about {n_steps} steps {where} to the {nb['label']}."
        warn = []
        for o in obs_at.get(b, []):
            mins = int((now - o["last_confirmed"]) // 60)
            ago = "just now" if mins < 1 else f"{mins} min ago" if mins < 120 else f"{mins // 60} h ago"
            who = "1 visitor" if o["confirmations"] == 1 else f"{o['confirmations']} visitors"
            warn.append(f"Caution: {o['kind'].replace('_', ' ')} reported near the {nb['label']} {ago} by {who}{' — ' + o['note'] if o['note'] else ''}.")
        steps.append({"from": a, "to": b, "kind": ed["kind"], "text": text, "warnings": warn, "level": nb["level"]})

    # Warn about obstacles on the start node too (e.g. barrier right inside the entrance).
    first_warn = [f"Caution: {o['kind'].replace('_', ' ')} reported here{' — ' + o['note'] if o['note'] else ''}." for o in obs_at.get(from_node, [])]
    return {"found": True, "path": best_path, "distance_m": round(total), "steps": steps, "start_warnings": first_warn,
            "avoided_obstacles": [o for o in obstacles if o["node"] not in best_path]}


# --------------------------------------------------------------------------- room finder

def _norm(s: str | None) -> str:
    return "".join(ch for ch in (s or "").lower() if ch.isalnum())


_BLOCK_WORDS = {"block", "blk", "building", "bldg", "wing", "tower"}
_ROOM_WORDS = {"room", "rm", "lab", "office", "classroom", "apartment", "apt", "flat", "unit", "suite", "no", "number"}


def parse_room_query(q: str) -> tuple[str | None, str | None]:
    """'Room 204, Block B' / 'B-204' / '204 block b' -> ('204', 'b'). Mirrored in indoorGuide.ts."""
    toks = [t for t in "".join(ch if ch.isalnum() else " " for ch in q.lower()).split() if t]
    number = block = None
    i = 0
    while i < len(toks):
        t = toks[i]
        if t in _BLOCK_WORDS and i + 1 < len(toks):
            block = toks[i + 1]; i += 2; continue
        if t in ("floor", "level", "lvl") and i + 1 < len(toks):  # "floor 2" is not the room
            i += 2; continue
        if t in _ROOM_WORDS:
            i += 1; continue
        if any(ch.isdigit() for ch in t):
            if number is None:
                number = t
            i += 1; continue
        if len(t) == 1 and block is None:   # "B 204", "204 B"
            block = t
        i += 1
    # "b204" -> block b, number 204 (only when no explicit block was given)
    if number and block is None and number[0].isalpha() and number[1:].isdigit():
        block, number = number[0], number[1:]
    return number, block


def _block_match(node_block: str | None, block: str | None) -> bool:
    if not block:
        return True
    nb = _norm(node_block)
    for w in _BLOCK_WORDS:
        nb = nb.removeprefix(w)
    return nb == _norm(block) or _norm(node_block) == _norm(block)


def find_room(v: dict[str, Any], query: str) -> str | None:
    """Node id of the room the query names, or None. Prefers an exact block match."""
    number, block = parse_room_query(query)
    if not number:
        return None
    hits = [n for n in v["nodes"].values()
            if n.get("room_number") and _norm(n["room_number"]) == _norm(number) and _block_match(n.get("block"), block)]
    if not hits and block:  # "Room 204, Block B" vs a node recorded as room "B204"
        hits = [n for n in v["nodes"].values() if _norm(n.get("room_number")) == _norm(block + number)]
    hits.sort(key=lambda n: (-n["seen"], n["id"]))
    return hits[0]["id"] if hits else None


def entrance_of(v: dict[str, Any]) -> str | None:
    ents = sorted((n for n in v["nodes"].values() if n["kind"] == "entrance"), key=lambda n: (-n["seen"], n["id"]))
    return ents[0]["id"] if ents else None


def arrival_phrase(n: dict[str, Any]) -> str:
    """'Room 204 (Block B) is on your right.' Mirrored in indoorGuide.ts."""
    name = f"Room {n['room_number']}" if n.get("room_number") else n["label"]
    if n.get("block"):
        name += f" ({n['block']})"
    side = {"left": "on your left", "right": "on your right", "ahead": "straight ahead"}.get(n.get("side") or "", "here")
    return f"{name} is {side}."
