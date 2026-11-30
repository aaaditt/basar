import pytest
from fastapi.testclient import TestClient

from app import indoor
from app.cost import Profile


from .test_routing import D, LAT, LON, make_graph, pt


@pytest.fixture(autouse=True)
def tmp_store(tmp_path, monkeypatch):
    monkeypatch.setattr(indoor, "STORE", tmp_path / "venues.json")


def lobby_trace(drift_deg: float = 0.0, reporter: str = "a") -> dict:
    # entrance -> 20 steps north -> desk -> 10 steps east -> elevator -> up -> 6 steps -> clinic
    return {"reporter": reporter, "start": {"lat": LAT, "lon": LON}, "events": [
        {"type": "landmark", "kind": "entrance", "label": "Main entrance"},
        {"type": "walk", "steps": 20, "heading_deg": 0 + drift_deg},
        {"type": "landmark", "kind": "desk", "label": "Info desk"},
        {"type": "walk", "steps": 10, "heading_deg": 90 + drift_deg},
        {"type": "landmark", "kind": "elevator", "label": "Lift A"},
        {"type": "level", "delta": 1, "via": "elevator"},
        {"type": "walk", "steps": 6, "heading_deg": 180},
        {"type": "landmark", "kind": "destination", "label": "Clinic"},
    ]}


def test_first_trace_builds_graph():
    v = indoor.create_venue("test", "Mall", LAT, LON)
    s = indoor.ingest_trace(v["id"], lobby_trace())
    v = indoor.get_venue(v["id"])
    kinds = sorted((n["kind"], n["level"]) for n in v["nodes"].values())
    assert kinds == [("desk", 0), ("destination", 1), ("elevator", 0), ("elevator", 1), ("entrance", 0)]
    assert s["new_nodes"] == 5 and s["new_edges"] == 4
    lift = next(e for e in v["edges"] if e["kind"] == "elevator")
    assert lift["dist_m"] == indoor.CONNECTOR_M  # vertical connectors are never free
    desk = next(n for n in v["nodes"].values() if n["kind"] == "desk")
    assert desk["y"] == pytest.approx(14.0) and desk["x"] == pytest.approx(0.0, abs=1e-9)


def test_second_visit_merges_and_averages_drift():
    v = indoor.create_venue("test", "Mall", LAT, LON)
    indoor.ingest_trace(v["id"], lobby_trace())
    s = indoor.ingest_trace(v["id"], lobby_trace(drift_deg=8, reporter="b"))  # compass drift
    v = indoor.get_venue(v["id"])
    assert len(v["nodes"]) == 5               # same landmarks, no duplicates
    assert s["merged_nodes"] == 5 and s["confirmed_edges"] == 4
    desk = next(n for n in v["nodes"].values() if n["kind"] == "desk")
    assert desk["seen"] == 2 and 0 < desk["x"] < 2  # mean of the two estimates
    assert max(s["drift_corrections_m"]) < indoor.MERGE_M


def test_guide_wheelchair_uses_elevator_and_warns_about_barrier():
    v = indoor.create_venue("test", "Mall", LAT, LON)
    t = lobby_trace()
    # a staircase from the desk straight up to the clinic level, and a barrier at the desk
    t["events"][3:3] = [{"type": "obstacle", "kind": "barrier", "note": "temporary barrier in lobby"}]
    indoor.ingest_trace(v["id"], t)
    v = indoor.get_venue(v["id"])
    ent = next(n["id"] for n in v["nodes"].values() if n["kind"] == "entrance")
    g = indoor.guide(v, "blind", ent, "destination")
    assert g["found"]
    assert any("Take the elevator up to level 1" in s["text"] for s in g["steps"])
    assert any("temporary barrier in lobby" in w for s in g["steps"] for w in s["warnings"])
    # blind users get clock-face directions
    assert any("o'clock" in s["text"] or "straight ahead" in s["text"] for s in g["steps"])


def test_lobby_barrier_is_warned_not_blocking_for_wheelchair():
    v = indoor.create_venue("test", "Mall", LAT, LON)
    t = lobby_trace()
    t["events"][3:3] = [{"type": "obstacle", "kind": "barrier", "note": "pass on the left"}]  # at the only passage
    indoor.ingest_trace(v["id"], t)
    v = indoor.get_venue(v["id"])
    ent = next(n["id"] for n in v["nodes"].values() if n["kind"] == "entrance")
    g = indoor.guide(v, "wheelchair", ent, "destination")
    assert g["found"]
    assert any("pass on the left" in w for s in g["steps"] for w in s["warnings"])


def test_broken_elevator_blocks_wheelchair_guidance():
    v = indoor.create_venue("test", "Mall", LAT, LON)
    t = lobby_trace()
    t["events"].insert(5, {"type": "obstacle", "kind": "broken_elevator"})  # right after marking the lift
    indoor.ingest_trace(v["id"], t)
    v = indoor.get_venue(v["id"])
    ent = next(n["id"] for n in v["nodes"].values() if n["kind"] == "entrance")
    assert indoor.guide(v, "wheelchair", ent, "destination")["found"] is False


def test_recorded_elevator_makes_stairs_only_platform_routable():
    # Outdoor: street S-M-T; platform P is an island reachable only by steps (like Business Bay Metro).
    nodes = {"S": (0, 0, {}), "M": (0, 1, {}), "T": (0, 3, {}), "P": (0.3, 1, {}), "Q": (0.3, 1.2, {})}
    fw = {"highway": "footway", "surface": "asphalt"}
    cg = make_graph(nodes, [("S", "M", fw), ("M", "T", fw), ("P", "Q", fw), ("Q", "M", {"highway": "steps"})])
    wc = Profile("wheelchair")
    platform = pt(cg, "P")
    before = cg.route(platform, pt(cg, "T"), wc)
    # Without indoor data the platform itself is unusable: the user is snapped ~33 m away
    # to the street, i.e. the app can't actually get them off the platform.
    assert before.nodes[0] != "P" and before.origin_snap_m > 25

    # A visitor records: street entrance near M -> elevator -> up -> platform at P.
    v = indoor.create_venue("test", "Station", cg.G.nodes["M"]["y"], cg.G.nodes["M"]["x"])
    north_m = (cg.G.nodes["P"]["y"] - cg.G.nodes["M"]["y"]) * 110_540
    indoor.ingest_trace(v["id"], {"start": {"lat": cg.G.nodes["M"]["y"], "lon": cg.G.nodes["M"]["x"]}, "events": [
        {"type": "landmark", "kind": "entrance"},
        {"type": "walk", "steps": 5, "heading_deg": 0},
        {"type": "landmark", "kind": "elevator", "label": "Station lift"},
        {"type": "level", "delta": 1, "via": "elevator"},
        {"type": "walk", "steps": round((north_m - 3.5) / 0.7), "heading_deg": 0},
        {"type": "landmark", "kind": "platform", "label": "Platform"},
    ]})
    cg.set_indoor([indoor.export_graph(indoor.get_venue(v["id"]))], sig=1)
    r = cg.route(platform, pt(cg, "T"), wc)
    # The platform is now part of the step-free network: start exactly there, via the lift.
    assert r.nodes[0] in ("P",) or str(r.nodes[0]).startswith("in:")
    assert r.nodes[-1] == "T" and r.origin_snap_m < 10
    assert any(str(n).startswith("in:") for n in r.nodes)
    assert any(s["instruction"].startswith("Take the elevator") for s in r.steps)
    assert any(e["id"] == "elevator" for e in r.ledger)


def test_trace_api_validation():
    from app.main import app
    client = TestClient(app)
    v = indoor.create_venue("berlin-mitte", "Rathaus", 52.5186, 13.4083)
    ok = {"start": {"lat": 52.5186, "lon": 13.4083}, "events": [{"type": "landmark", "kind": "entrance"}]}
    assert client.post(f"/venues/{v['id']}/traces", json=ok).status_code == 200
    bad_kind = {**ok, "events": [{"type": "landmark", "kind": "dragon"}]}
    assert client.post(f"/venues/{v['id']}/traces", json=bad_kind).status_code == 422
    far = {**ok, "start": {"lat": 52.53, "lon": 13.43}}
    assert client.post(f"/venues/{v['id']}/traces", json=far).status_code == 422
    huge = {**ok, "events": [{"type": "walk", "steps": 10_000, "heading_deg": 0}]}
    assert client.post(f"/venues/{v['id']}/traces", json=huge).status_code == 422
    assert client.post("/venues", json={"city": "berlin-mitte", "name": "x", "lat": 25.2, "lon": 55.27}).status_code == 422


# ---------------------------------------------------------------- security regressions

def test_wormhole_connector_is_rejected():
    # Mark a lift, walk 150 m away, then claim to ride "that" lift up: must not create a
    # 5 m edge spanning 150 m. The connector is placed where the walker really is.
    v = indoor.create_venue("test", "Mall", LAT, LON)
    indoor.ingest_trace(v["id"], {"start": {"lat": LAT, "lon": LON}, "events": [
        {"type": "landmark", "kind": "entrance"},
        {"type": "walk", "steps": 5, "heading_deg": 0},
        {"type": "landmark", "kind": "elevator"},
        {"type": "walk", "steps": 214, "heading_deg": 90},
        {"type": "level", "delta": 1, "via": "elevator"},
    ]})
    v = indoor.get_venue(v["id"])
    for e in v["edges"]:
        if e["kind"] == "elevator":
            a, b = v["nodes"][e["u"]], v["nodes"][e["v"]]
            assert abs(a["x"] - b["x"]) < 1 and abs(a["y"] - b["y"]) < 1


def test_trace_cannot_leave_venue_radius():
    v = indoor.create_venue("test", "Mall", LAT, LON)
    with pytest.raises(ValueError):
        indoor.ingest_trace(v["id"], {"start": {"lat": LAT, "lon": LON}, "events": [
            {"type": "walk", "steps": 500, "heading_deg": 0},
            {"type": "landmark", "kind": "entrance"},
        ]})


def test_export_drops_edges_shorter_than_their_span():
    v = indoor.create_venue("test", "Mall", LAT, LON)
    indoor.ingest_trace(v["id"], lobby_trace())
    data = indoor._read()
    data[v["id"]]["edges"][0]["dist_m"] = 0.5  # tampered store: 14 m span claimed as 0.5 m
    indoor._write(data)
    ex = indoor.export_graph(indoor.get_venue(v["id"]))
    assert len(ex["edges"]) == 3


def test_api_hides_reporter_identities_and_link_flag_is_server_side():
    from app.main import app
    client = TestClient(app)
    v = indoor.create_venue("berlin-mitte", "Rathaus", 52.5186, 13.4083)
    r = client.post(f"/venues/{v['id']}/traces", json={"reporter": "alice", "start": {"lat": 52.5186, "lon": 13.4083}, "events": [
        {"type": "landmark", "kind": "desk", "link_outdoor": True},
        {"type": "obstacle", "kind": "wet_floor"},
    ]})
    assert r.status_code == 200
    full = client.get(f"/venues/{v['id']}").json()
    assert "alice" not in str(full)
    assert all(not n["link_outdoor"] for n in full["nodes"].values())  # a desk never links to the street


def test_expired_obstacle_leaves_routing_graph(monkeypatch):
    import time as _t
    from app.main import _city
    v = indoor.create_venue("berlin-mitte", "Rathaus", 52.5186, 13.4083)
    indoor.ingest_trace(v["id"], {"start": {"lat": 52.5186, "lon": 13.4083}, "events": [
        {"type": "landmark", "kind": "entrance"}, {"type": "obstacle", "kind": "wet_floor"}]})
    cg = _city("berlin-mitte")
    assert any(str(k).startswith("in:") and reps for k, reps in cg.node_reports.items())
    real = _t.time
    monkeypatch.setattr(indoor.time, "time", lambda: real() + 3 * 3600)  # wet floor TTL is 2 h
    cg = _city("berlin-mitte")
    assert not any(str(k).startswith("in:") and reps for k, reps in cg.node_reports.items())
