"""Seed demo venues by replaying visitor traces through the real ingestion pipeline.

These traces are SYNTHESIZED from OSM geometry (no one walked them); they stand in for
the first smart-glasses recordings so the demo shows the network effect. Replace them
with real recordings from the /indoor capture screen.

Usage: uv run python -m app.seed_venues
"""
from __future__ import annotations

import json
import math

from . import indoor
from .cost import Context, Profile, load_cities
from .graph_build import load
from .router import CityGraph, bearing, compare, haversine

STEP = 0.7
SEED_REPORTERS = ("seed-visitor-1", "seed-visitor-2")


def walk(dist_m: float, heading: float) -> dict:
    return {"type": "walk", "steps": max(1, round(dist_m / STEP)), "heading_deg": round(heading % 360, 1)}


def reset_seed_venues() -> None:
    data = indoor._read()
    keep = {k: v for k, v in data.items() if not v.get("seed")}
    indoor._write(keep)


def mark_seed(vid: str) -> None:
    data = indoor._read()
    data[vid]["seed"] = True
    indoor._write(data)


def business_bay_metro(cg: CityGraph) -> str:
    """Street -> gates -> lift -> platform island that OSM only connects by stairs."""
    city = load_cities()["dubai-downtown"]
    pin = city["demo_points"]["Business Bay Metro"]
    wc = Profile("wheelchair")
    comp = cg.main_component(wc)
    near = cg.nearest_nodes(pin["lat"], pin["lon"], k=200)
    platform = next(n for n in near if n not in comp)            # the stairs-only island
    pl = cg.G.nodes[platform]
    street = min((n for n in near if n in comp),
                 key=lambda n: haversine(pl["y"], pl["x"], cg.G.nodes[n]["y"], cg.G.nodes[n]["x"]))
    st = cg.G.nodes[street]
    h = bearing(st["y"], st["x"], pl["y"], pl["x"])
    v = indoor.create_venue("dubai-downtown", "Business Bay Metro Station", st["y"], st["x"])
    # A concourse detours: along the street side to the gates, across to the lift, then up
    # and back over the tracks to the island platform (indoor paths may exceed the straight line).
    legs = [(16.0, h - 90), (9.0, h)]
    indoor.ingest_trace(v["id"], {"reporter": SEED_REPORTERS[0], "start": {"lat": st["y"], "lon": st["x"]}, "events": [
        {"type": "landmark", "kind": "entrance", "label": "Street entrance (Al Khail side)"},
        walk(*legs[0]),
        {"type": "landmark", "kind": "gate", "label": "Ticket gates, wide gate on the right"},
        walk(*legs[1]),
        {"type": "landmark", "kind": "elevator", "label": "Station lift"},
        {"type": "level", "delta": 1, "via": "elevator", "label": "Station lift"},
        # the remaining displacement lands exactly on the platform island
        *_walk_to(st, pl, legs),
        {"type": "landmark", "kind": "platform", "label": "Platform, doors open on the left"},
    ]})
    mark_seed(v["id"])
    return v["id"]


def _walk_to(st, pl, legs: list[tuple[float, float]]) -> list[dict]:
    # position after the walked legs (metres east/north of the street node), using the same
    # whole-step quantisation the ingester applies
    x = sum(walk(d, hd)["steps"] * STEP * math.sin(math.radians(hd)) for d, hd in legs)
    y = sum(walk(d, hd)["steps"] * STEP * math.cos(math.radians(hd)) for d, hd in legs)
    tx, ty = indoor._xy({"lat": st["y"], "lon": st["x"]}, pl["y"], pl["x"])
    dx, dy = tx - x, ty - y
    return [walk(math.hypot(dx, dy), math.degrees(math.atan2(dx, dy)))]


def dubai_mall(cg: CityGraph) -> str:
    """The vision-doc scene: entrance -> lobby (temporary barrier) -> lift -> clinic."""
    pin = load_cities()["dubai-downtown"]["demo_points"]["The Dubai Mall (Fashion Ave)"]
    comp = cg.main_component(Profile("wheelchair"))
    ent = next(n for n in cg.nearest_nodes(pin["lat"], pin["lon"], k=50) if n in comp)
    e = cg.G.nodes[ent]
    v = indoor.create_venue("dubai-downtown", "The Dubai Mall — Fashion Avenue entrance", e["y"], e["x"])
    for i, drift in enumerate((0.0, 6.0)):  # second visitor's compass reads 6 degrees off
        events = [
            {"type": "landmark", "kind": "entrance", "label": "Fashion Avenue entrance"},
            walk(18, 200 + drift),
            {"type": "landmark", "kind": "desk", "label": "Concierge desk"},
        ]
        if i == 0:
            events.append({"type": "obstacle", "kind": "barrier", "note": "temporary barrier across the lobby; pass on the left"})
        events += [
            walk(9, 290 + drift),
            {"type": "landmark", "kind": "stairs", "label": "Main staircase"},
            {"type": "level", "delta": 1, "via": "stairs", "label": "Main staircase"},
            walk(12, 110 + drift),
            {"type": "landmark", "kind": "destination", "label": "Clinic, level 1"},
        ] if i == 0 else [
            walk(22, 160 + drift),
            {"type": "landmark", "kind": "elevator", "label": "Glass lift by the fountain"},
            {"type": "level", "delta": 1, "via": "elevator", "label": "Glass lift by the fountain"},
            walk(20, 290 + drift),
            {"type": "landmark", "kind": "destination", "label": "Clinic, level 1"},
            {"type": "landmark", "kind": "toilet", "label": "Accessible toilet"},
        ]
        start = {"lat": e["y"], "lon": e["x"]}
        indoor.ingest_trace(v["id"], {"reporter": SEED_REPORTERS[i], "start": start, "events": events})
    mark_seed(v["id"])
    return v["id"]


def rotes_rathaus(cg: CityGraph) -> str:
    pin = load_cities()["berlin-mitte"]["demo_points"]["Rotes Rathaus"]
    comp = cg.main_component(Profile("wheelchair"))
    ent = next(n for n in cg.nearest_nodes(pin["lat"], pin["lon"], k=50) if n in comp)
    e = cg.G.nodes[ent]
    v = indoor.create_venue("berlin-mitte", "Rotes Rathaus — visitor entrance", e["y"], e["x"])
    for i, drift in enumerate((0.0, -5.0)):
        events = [
            {"type": "landmark", "kind": "entrance", "label": "Visitor entrance (step-free, side door)"},
            walk(14, 150 + drift),
            {"type": "landmark", "kind": "desk", "label": "Reception"},
            walk(11, 240 + drift),
            {"type": "landmark", "kind": "elevator", "label": "Lift"},
            {"type": "level", "delta": 1, "via": "elevator", "label": "Lift"},
            walk(16, 330 + drift),
            {"type": "landmark", "kind": "destination", "label": "Citizens' service office"},
        ]
        if i == 1:
            events.insert(3, {"type": "obstacle", "kind": "wet_floor", "note": "freshly mopped near reception"})
        indoor.ingest_trace(v["id"], {"reporter": SEED_REPORTERS[i], "start": {"lat": e["y"], "lon": e["x"]}, "events": events})
    mark_seed(v["id"])
    return v["id"]


BITS_DUBAI = {"lat": 25.13153, "lon": 55.42045}  # BITS Pilani Dubai Campus, Dubai International Academic City


def bits_dubai_campus() -> str:
    """Room finder demo: Academic Block entrance -> central lift -> Block B, level 2 -> Room 204.

    The campus lies outside the mapped Downtown streets, so the venue is `standalone`
    (indoor guidance and the room finder only; it is not spliced into street routing).
    """
    def room(number: str, side: str, block: str = "Block B") -> dict:
        return {"type": "landmark", "kind": "room", "label": f"Room {number}", "room_number": number, "block": block, "side": side}

    v = indoor.create_venue("dubai-downtown", "BITS Pilani Dubai Campus", BITS_DUBAI["lat"], BITS_DUBAI["lon"])
    start = {"lat": BITS_DUBAI["lat"], "lon": BITS_DUBAI["lon"]}
    # Visitor 1 (wheelchair): step-free via the central lift, reports a wet floor at the desk.
    indoor.ingest_trace(v["id"], {"reporter": SEED_REPORTERS[0], "start": start, "events": [
        {"type": "landmark", "kind": "entrance", "label": "Main step-free entrance, Academic Block"},
        walk(12, 90),
        {"type": "landmark", "kind": "desk", "label": "Lobby help desk"},
        {"type": "obstacle", "kind": "wet_floor", "note": "Wet floor sign near the lobby desk"},
        walk(13, 90),
        {"type": "landmark", "kind": "elevator", "label": "Central elevator"},
        {"type": "level", "delta": 2, "via": "elevator", "label": "Central elevator"},
        walk(10, 0),
        {"type": "landmark", "kind": "door", "label": "Fire door into Block B"},
        walk(8, 0),
        room("201", "left"),
        walk(4, 0),
        room("202", "right"),
        walk(5, 0),
        room("203", "left"),
        walk(3, 0),   # 204 is just 3 m on: numbered rooms never merge with each other
        room("204", "right"),
        walk(9, 0),
        {"type": "landmark", "kind": "toilet", "label": "Accessible toilet, Block B"},
    ]})
    # Visitor 2 (cane user): the stairs by the entrance, confirms the Block B rooms.
    indoor.ingest_trace(v["id"], {"reporter": SEED_REPORTERS[1], "start": start, "events": [
        {"type": "landmark", "kind": "entrance", "label": "Main step-free entrance, Academic Block"},
        walk(6, 0),
        {"type": "landmark", "kind": "stairs", "label": "Main staircase (handrail both sides)"},
        {"type": "level", "delta": 2, "via": "stairs", "label": "Main staircase"},
        walk(25.3, 80.9),   # across the level-2 landing to the same fire door
        {"type": "landmark", "kind": "door", "label": "Fire door into Block B"},
        walk(20, 0),
        room("204", "right"),
        walk(4, 0),
        room("205", "left"),
    ]})
    data = indoor._read()
    data[v["id"]].update({"seed": True, "standalone": True, "blocks": ["Academic Block", "Block B"]})
    for n in data[v["id"]]["nodes"].values():
        n.setdefault("block", "Academic Block" if n["level"] == 0 else "Block B")
        n["link_outdoor"] = False
    indoor._write(data)
    return v["id"]


def main() -> None:
    reset_seed_venues()
    dxb = CityGraph("dubai-downtown", load("dubai-downtown"))
    ber = CityGraph("berlin-mitte", load("berlin-mitte"))

    # Before: what OSM alone gives a wheelchair user leaving Business Bay Metro.
    pts = load_cities()["dubai-downtown"]["demo_points"]
    o, d = pts["Business Bay Metro"], pts["Dubai Opera"]
    wc = Profile("wheelchair", Context(temperature_c=38))
    before = dxb.route((o["lat"], o["lon"]), (d["lat"], d["lon"]), wc)

    ids = [business_bay_metro(dxb), dubai_mall(dxb), rotes_rathaus(ber)]
    bits_dubai_campus()
    dxb.set_indoor([indoor.export_graph(indoor.get_venue(i)) for i in ids[:2]], sig="seed")
    after = dxb.route((o["lat"], o["lon"]), (d["lat"], d["lon"]), wc)

    for v in indoor.list_venues():
        print(json.dumps({k: v[k] for k in ("name", "nodes", "edges", "traces", "levels", "active_obstacles", "has_step_free_vertical")}))
    print(f"\nBusiness Bay Metro -> Dubai Opera (wheelchair)")
    print(f"  before indoor memory: start snapped {before.origin_snap_m} m away from the platform; ease {before.ease_score}")
    print(f"  after:                start snapped {after.origin_snap_m} m; ease {after.ease_score}; "
          f"elevator steps: {[s['text'] for s in after.steps if s['instruction'].startswith('Take the elevator')]}")


if __name__ == "__main__":
    main()
