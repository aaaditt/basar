import networkx as nx
import pytest

from app.cost import Context, Profile, match_spec, parse_incline_pct, tag_values
from app.router import CityGraph, compare, haversine

LAT, LON = 52.52, 13.40
D = 0.001  # ~111 m lat / ~68 m lon


def make_graph(nodes: dict, edges: list) -> CityGraph:
    G = nx.MultiDiGraph()
    for n, (dy, dx, tags) in nodes.items():
        G.add_node(n, y=LAT + dy * D, x=LON + dx * D, **tags)
    for u, v, tags in edges:
        a, b = G.nodes[u], G.nodes[v]
        length = haversine(a["y"], a["x"], b["y"], b["x"])
        G.add_edge(u, v, length=length, **tags)
        G.add_edge(v, u, length=length, **tags)
    return CityGraph("test", G)


def pt(cg, n):
    return (cg.G.nodes[n]["y"], cg.G.nodes[n]["x"])


# ---------------------------------------------------------------- tag helpers

def test_tag_values_handles_osmnx_shapes():
    assert tag_values({"surface": ["asphalt", float("nan")]}, "surface") == ["asphalt"]
    assert tag_values({"surface": "sett;asphalt"}, "surface") == ["sett", "asphalt"]
    assert tag_values({}, "surface") == []


def test_match_spec():
    assert match_spec([], None)
    assert match_spec(["yes"], "*")
    assert match_spec([], {"not": ["yes"]})
    assert not match_spec(["yes"], {"not": ["yes"]})
    assert match_spec(["zebra"], ["marked", "zebra"])


def test_incline_parse():
    assert parse_incline_pct(["-8%"]) == 8.0
    assert parse_incline_pct(["up"]) == "unknown"
    assert parse_incline_pct([]) is None


# ---------------------------------------------------------------- wheelchair

@pytest.fixture
def curb_city():
    # Short way S-A-T crosses at A with a raised curb; long way S-B-C-T has curb cuts.
    nodes = {
        "S": (0, 0, {}),
        "A": (0, 2, {"highway": "crossing", "crossing": "traffic_signals", "kerb": "raised"}),
        "T": (0, 4, {}),
        "B": (2, 1, {"highway": "crossing", "crossing": "traffic_signals", "kerb": "lowered"}),
        "C": (2, 3, {}),
    }
    pave = {"highway": "footway", "surface": "asphalt"}
    edges = [("S", "A", pave), ("A", "T", pave), ("S", "B", pave), ("B", "C", pave), ("C", "T", pave)]
    return make_graph(nodes, edges)


def test_raised_curb_is_impassable_for_wheelchair(curb_city):
    prof = Profile("wheelchair", Context())
    best = curb_city.route(pt(curb_city, "S"), pt(curb_city, "T"), prof)
    shortest = curb_city.route(pt(curb_city, "S"), pt(curb_city, "T"), prof, shortest=True)
    assert best.nodes == ["S", "B", "C", "T"]
    assert shortest.nodes == ["S", "A", "T"]
    assert "raised curb" in shortest.blocked_by
    assert shortest.ease_score == 0
    cmp = compare(best, shortest)
    assert "impassable" in cmp["summary"] and "raised curb" in cmp["summary"]
    assert any(g["id"] == "kerb_ok" for g in cmp["gained"])


def test_blind_profile_ignores_curbs(curb_city):
    best = curb_city.route(pt(curb_city, "S"), pt(curb_city, "T"), Profile("blind"))
    assert best.nodes == ["S", "A", "T"]


def test_steps_blocked_for_wheelchair_only():
    nodes = {"S": (0, 0, {}), "T": (0, 2, {}), "M": (1.5, 1, {})}
    edges = [("S", "T", {"highway": "steps"}), ("S", "M", {"highway": "footway"}), ("M", "T", {"highway": "footway"})]
    cg = make_graph(nodes, edges)
    assert cg.route(pt(cg, "S"), pt(cg, "T"), Profile("wheelchair")).nodes == ["S", "M", "T"]
    assert cg.route(pt(cg, "S"), pt(cg, "T"), Profile("blind")).nodes == ["S", "T"]


def test_cobblestones_detour_and_eta_slower():
    nodes = {"S": (0, 0, {}), "T": (0, 3, {}), "M": (1, 1.5, {})}
    edges = [("S", "T", {"highway": "footway", "surface": "cobblestone"}),
             ("S", "M", {"highway": "footway", "surface": "asphalt"}), ("M", "T", {"highway": "footway", "surface": "asphalt"})]
    cg = make_graph(nodes, edges)
    prof = Profile("wheelchair")
    best = cg.route(pt(cg, "S"), pt(cg, "T"), prof)
    shortest = cg.route(pt(cg, "S"), pt(cg, "T"), prof, shortest=True)
    assert best.nodes == ["S", "M", "T"]
    # ETA on cobbles is slower than flat distance/speed
    assert shortest.eta_s > shortest.length_m / prof.speed
    cmp = compare(best, shortest)
    assert any(a["id"] == "surface_cobblestone" and a["unit"] == "m" for a in cmp["avoided"])


# ---------------------------------------------------------------- blind

def test_blind_prefers_audible_signal_over_unmarked():
    nodes = {
        "S": (0, 0, {}), "T": (0, 2, {}),
        "U": (0, 1, {"highway": "crossing", "crossing": "unmarked"}),
        "P": (1, 1, {"highway": "crossing", "crossing": "traffic_signals", "traffic_signals:sound": "yes", "tactile_paving": "yes"}),
    }
    fw = {"highway": "footway"}
    cg = make_graph(nodes, [("S", "U", fw), ("U", "T", fw), ("S", "P", fw), ("P", "T", fw)])
    prof = Profile("blind")
    best = cg.route(pt(cg, "S"), pt(cg, "T"), prof)
    shortest = cg.route(pt(cg, "S"), pt(cg, "T"), prof, shortest=True)
    assert best.nodes == ["S", "P", "T"]
    cmp = compare(best, shortest)
    assert "unmarked crossing" in cmp["summary"]
    assert best.ease_score > shortest.ease_score
    # every crossing on the best route is fully tagged -> full confidence
    assert best.confidence == 1.0
    assert any(s["instruction"] == "Cross the street" and "audible pedestrian signal" in s["notes"] for s in best.steps)


# ---------------------------------------------------------------- context (Dubai heat)

def test_heat_prefers_covered_route_only_when_hot():
    nodes = {"S": (0, 0, {}), "T": (0, 3, {}), "M": (1, 1.5, {})}
    edges = [("S", "T", {"highway": "footway"}),
             ("S", "M", {"highway": "footway", "covered": "yes"}), ("M", "T", {"highway": "footway", "covered": "yes"})]
    cg = make_graph(nodes, edges)
    hot = Profile("wheelchair", Context(temperature_c=41))
    mild = Profile("wheelchair", Context(temperature_c=22))
    assert cg.route(pt(cg, "S"), pt(cg, "T"), hot).nodes == ["S", "M", "T"]
    assert cg.route(pt(cg, "S"), pt(cg, "T"), mild).nodes == ["S", "T"]


# ---------------------------------------------------------------- reports

def test_reported_barrier_reroutes_wheelchair():
    nodes = {"S": (0, 0, {}), "T": (0, 2, {}), "M": (1.5, 1, {})}
    fw = {"highway": "footway", "surface": "asphalt"}
    cg = make_graph(nodes, [("S", "T", fw), ("S", "M", fw), ("M", "T", fw)])
    prof = Profile("wheelchair")
    assert cg.route(pt(cg, "S"), pt(cg, "T"), prof).nodes == ["S", "T"]
    cg.set_reports([{"city": "test", "lat": LAT, "lon": LON + 1 * D, "kind": "barrier"}])
    assert cg.route(pt(cg, "S"), pt(cg, "T"), prof).nodes == ["S", "M", "T"]


# ---------------------------------------------------------------- regressions

def test_snapping_skips_stairs_only_island():
    # Pin sits on a platform "P" reachable only by steps; snapping must move to the street.
    nodes = {"P": (0, 0, {}), "Q": (0.2, 0, {}), "S": (1, 0, {}), "T": (1, 3, {}), "M": (1, 1.5, {})}
    fw = {"highway": "footway", "surface": "asphalt"}
    cg = make_graph(nodes, [("P", "Q", fw), ("Q", "S", {"highway": "steps"}), ("S", "M", fw), ("M", "T", fw)])
    r = cg.route(pt(cg, "P"), pt(cg, "T"), Profile("wheelchair"))
    assert r.nodes[0] == "S" and r.nodes[-1] == "T"
    assert r.origin_snap_m > 100


def test_blocked_by_lists_only_blockers():
    nodes = {"S": (0, 0, {}), "T": (0, 2, {})}
    cg = make_graph(nodes, [("S", "T", {"highway": "steps", "surface": "cobblestone"})])
    r = cg.evaluate(["S", "T"], Profile("wheelchair", Context(temperature_c=40)))
    assert r.blocked_by == ["steps"]
