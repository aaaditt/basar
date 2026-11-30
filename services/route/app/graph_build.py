"""Download and cache accessibility-tagged OSM walk graphs straight from Overpass.

No osmnx/pandas: a ~100-line loader gives us exact control over which nodes survive
simplification (crossings and kerbs must!) and keeps the deploy small.

Usage:  uv run python -m app.graph_build            # all cities
        uv run python -m app.graph_build dubai-downtown
"""
from __future__ import annotations

import json
import math
import pickle
import sys
import time
import urllib.parse
import urllib.request
from collections import defaultdict
from pathlib import Path
from typing import Any

import networkx as nx

from .cost import load_cities, relevant_tag_keys

DATA_DIR = Path(__file__).resolve().parents[1] / "data"
OVERPASS_URLS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
]

# Nodes carrying any of these keys become graph vertices so their tags are never merged away.
KEEP_NODE_KEYS = {"highway", "crossing", "kerb", "tactile_paving", "traffic_signals:sound", "entrance", "door", "barrier"}

# Mirrors osmnx's "walk" filter, but keeps highway=construction so we can penalise it.
WALK_FILTER = (
    '["highway"]["area"!~"yes"]'
    '["highway"!~"abandoned|bus_guideway|cycleway|motor|planned|platform|proposed|raceway|razed|trunk"]'
    '["foot"!~"no"]["service"!~"private"]["access"!~"private|no"]'
)


def _overpass(query: str) -> dict[str, Any]:
    body = urllib.parse.urlencode({"data": query}).encode()
    last: Exception | None = None
    for url in OVERPASS_URLS:
        for attempt in range(2):
            try:
                req = urllib.request.Request(url, data=body, headers={"User-Agent": "pathwise-hackathon/0.1"})
                with urllib.request.urlopen(req, timeout=300) as resp:
                    return json.loads(resp.read())
            except Exception as exc:  # network / 429 / 504: back off then try the mirror
                last = exc
                time.sleep(5 * (attempt + 1))
    raise RuntimeError(f"Overpass failed: {last}")


def _haversine(a: tuple[float, float], b: tuple[float, float]) -> float:
    from .router import haversine
    return haversine(a[0], a[1], b[0], b[1])


def build_from_osm(osm: dict[str, Any], keys: set[str]) -> nx.MultiDiGraph:
    nodes: dict[int, dict[str, Any]] = {}
    ways: list[dict[str, Any]] = []
    for el in osm["elements"]:
        if el["type"] == "node":
            nodes[el["id"]] = el
        elif el["type"] == "way":
            ways.append(el)

    # Vertex = way endpoint, junction shared by 2+ ways / used twice, or interesting tags.
    use = defaultdict(int)
    for w in ways:
        for nid in w["nodes"]:
            use[nid] += 1
    vertex = set()
    for w in ways:
        vertex.add(w["nodes"][0])
        vertex.add(w["nodes"][-1])
    for nid, c in use.items():
        tags = nodes.get(nid, {}).get("tags", {})
        if c > 1 or KEEP_NODE_KEYS & tags.keys():
            vertex.add(nid)

    G = nx.MultiDiGraph(crs="EPSG:4326")
    for nid in vertex:
        n = nodes.get(nid)
        if n is None:
            continue
        attrs = {k: v for k, v in n.get("tags", {}).items() if k in keys}
        G.add_node(nid, y=n["lat"], x=n["lon"], **attrs)

    for w in ways:
        wtags = {k: v for k, v in w.get("tags", {}).items() if k in keys}
        wtags["osmid"] = w["id"]
        seq = [nid for nid in w["nodes"] if nid in nodes]
        start = 0
        for i in range(1, len(seq)):
            if seq[i] in vertex:
                chunk = seq[start:i + 1]
                coords = [(nodes[c]["lat"], nodes[c]["lon"]) for c in chunk]
                length = sum(_haversine(coords[j], coords[j + 1]) for j in range(len(coords) - 1))
                u, v = chunk[0], chunk[-1]
                if u != v and length > 0:
                    geom = [(lon, lat) for lat, lon in coords]
                    # Walking ignores oneway: add both directions, geometry in travel order.
                    G.add_edge(u, v, length=length, geometry=geom, **wtags)
                    G.add_edge(v, u, length=length, geometry=geom[::-1], **wtags)
                start = i

    # Keep the largest connected component so every vertex is routable.
    if len(G):
        largest = max(nx.weakly_connected_components(G), key=len)
        G = G.subgraph(largest).copy()
    return G


def build_city(city_id: str) -> nx.MultiDiGraph:
    city = load_cities()[city_id]
    lat, lon, r = city["center"]["lat"], city["center"]["lon"], city["radius_m"]
    # A bbox query is far cheaper for Overpass than around: with regex filters.
    dlat = r / 110_540
    dlon = r / (111_320 * math.cos(math.radians(lat)))
    bbox = f"{lat - dlat},{lon - dlon},{lat + dlat},{lon + dlon}"
    query = f"[out:json][timeout:240][bbox:{bbox}];way{WALK_FILTER};(._;>;);out body;"
    print(f"[{city_id}] querying Overpass for walk network within {r} m of ({lat}, {lon}) ...")
    osm = _overpass(query)
    (DATA_DIR / "cache").mkdir(parents=True, exist_ok=True)
    (DATA_DIR / "cache" / f"{city_id}.osm.json").write_text(json.dumps(osm), encoding="utf-8")
    G = build_from_osm(osm, relevant_tag_keys() | {"name", "highway", "level", "tunnel", "bridge", "access"})
    print(f"[{city_id}] graph: {len(G.nodes)} nodes / {len(G.edges)} edges")
    return G


def save(city_id: str, G: nx.MultiDiGraph) -> Path:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    path = DATA_DIR / f"{city_id}.pkl"
    with path.open("wb") as f:
        pickle.dump(G, f, protocol=pickle.HIGHEST_PROTOCOL)
    return path


def load(city_id: str) -> nx.MultiDiGraph:
    # Safe: only loads graphs this script wrote locally (city_id is validated against
    # cities.json by the caller). Never point this at user-supplied files.
    path = DATA_DIR / f"{city_id}.pkl"
    if not path.exists():
        raise FileNotFoundError(f"Graph for '{city_id}' not built. Run: uv run python -m app.graph_build {city_id}")
    with path.open("rb") as f:
        return pickle.load(f)


def tag_stats(G: nx.MultiDiGraph) -> dict[str, int]:
    crossings = [d for _, d in G.nodes(data=True) if d.get("highway") == "crossing"]
    edges = [d for *_, d in G.edges(data=True)]
    return {
        "nodes": len(G.nodes),
        "edges": len(edges),
        "crossings": len(crossings),
        "crossings_with_kerb": sum(1 for d in crossings if d.get("kerb")),
        "crossings_with_tactile": sum(1 for d in crossings if d.get("tactile_paving")),
        "audible_signals": sum(1 for _, d in G.nodes(data=True) if d.get("traffic_signals:sound") in ("yes", "locate")),
        "edges_with_surface": sum(1 for d in edges if d.get("surface")),
        "covered_or_indoor_edges": sum(1 for d in edges if d.get("covered") or d.get("indoor") or d.get("tunnel")),
        "steps_edges": sum(1 for d in edges if d.get("highway") == "steps"),
    }


if __name__ == "__main__":
    targets = sys.argv[1:] or list(load_cities())
    for cid in targets:
        g = build_city(cid)
        p = save(cid, g)
        print(f"[{cid}] saved {p.name}  stats={tag_stats(g)}")
