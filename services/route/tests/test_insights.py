from app import insights
from app.cost import Profile

from tests.test_routing import make_graph

FW = {"highway": "footway", "surface": "asphalt"}


def island_city():
    """A main street (a-b-c), a plaza reachable only by steps (d-e-f), and a raised-kerb
    crossing that cuts off a side street (g-h)."""
    nodes = {
        "m": (-6, 0, {}), "a": (0, 0, {}), "b": (0, 1, {}), "c": (0, 2, {}),
        "d": (1, 1, {}), "e": (2, 1, {}), "f": (2, 2, {}),
        "k": (0, 3, {"highway": "crossing", "kerb": "raised"}),
        "g": (0, 4, {}), "h": (0, 5, {}),
    }
    edges = [("m", "a", FW), ("a", "b", FW), ("b", "c", FW),
             ("b", "d", {"highway": "steps"}), ("d", "e", FW), ("e", "f", FW),
             ("c", "k", FW), ("k", "g", FW), ("g", "h", FW)]
    return make_graph(nodes, edges)


def test_fix_list_ranks_barriers_by_street_they_unlock():
    out = insights.compute(island_city(), Profile("wheelchair"), cell_m=500)
    fixes = out["fixes"]
    assert sorted(f["why"][0] for f in fixes) == ["raised curb", "steps"]
    gains = {f["why"][0]: f["gain_m"] for f in fixes}
    assert gains["steps"] > gains["raised curb"] > 0  # plaza d-e-f (~180 m) beats side street g-h (~68 m)
    assert fixes[0]["gain_m"] >= fixes[1]["gain_m"]
    assert 50 < out["summary"]["reachable_pct"] < 80
    assert out["summary"]["blocking_elements"] == 2


def test_blind_profile_has_no_blockers_and_full_reach():
    out = insights.compute(island_city(), Profile("blind"), cell_m=500)
    assert out["fixes"] == []
    assert out["summary"]["reachable_pct"] == 100
    assert out["cells"]["features"], "heatmap cells are produced"
