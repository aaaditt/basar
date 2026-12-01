import pytest
from fastapi.testclient import TestClient

from app import indoor

from .test_routing import LAT, LON


@pytest.fixture(autouse=True)
def tmp_store(tmp_path, monkeypatch):
    monkeypatch.setattr(indoor, "STORE", tmp_path / "venues.json")


def room(number, side, block="Block B"):
    return {"type": "landmark", "kind": "room", "label": f"Room {number}", "room_number": number, "block": block, "side": side}


def corridor_trace(reporter="a"):
    # entrance -> lift -> up 2 -> corridor with rooms 203 and 204 only 3 m apart
    return {"reporter": reporter, "start": {"lat": LAT, "lon": LON}, "events": [
        {"type": "landmark", "kind": "entrance", "label": "Entrance"},
        {"type": "walk", "steps": 20, "heading_deg": 90},
        {"type": "landmark", "kind": "elevator", "label": "Lift"},
        {"type": "level", "delta": 2, "via": "elevator"},
        {"type": "walk", "steps": 10, "heading_deg": 0},
        room("203", "left"),
        {"type": "walk", "steps": 4, "heading_deg": 0},
        room("204", "right"),
    ]}


@pytest.mark.parametrize("q,expected", [
    ("Room 204, Block B", ("204", "b")), ("B-204", ("204", "b")), ("204 block b", ("204", "b")),
    ("b204", ("204", "b")), ("floor 2 room 204", ("204", None)), ("Block Academic room G12", ("g12", "academic")),
    ("the lift", (None, None)),
])
def test_parse_room_query(q, expected):
    assert indoor.parse_room_query(q) == expected


def test_neighbouring_numbered_rooms_do_not_merge_but_same_room_does():
    v = indoor.create_venue("test", "Campus", LAT, LON)
    indoor.ingest_trace(v["id"], corridor_trace())
    s = indoor.ingest_trace(v["id"], corridor_trace("b"))
    v = indoor.get_venue(v["id"])
    rooms = sorted(n["room_number"] for n in v["nodes"].values() if n["kind"] == "room")
    assert rooms == ["203", "204"]
    assert s["new_nodes"] == 0
    r204 = v["nodes"][indoor.find_room(v, "Room 204, Block B")]
    assert r204["seen"] == 2 and r204["block"] == "Block B" and r204["side"] == "right"


def test_find_room_respects_block():
    v = indoor.create_venue("test", "Campus", LAT, LON)
    indoor.ingest_trace(v["id"], corridor_trace())
    v = indoor.get_venue(v["id"])
    assert indoor.find_room(v, "204") is not None
    assert indoor.find_room(v, "Room 204 Block C") is None
    assert indoor.find_room(v, "room 999") is None


def test_room_route_api_guides_step_free_and_announces_side():
    from app.main import app
    client = TestClient(app)
    v = indoor.create_venue("test", "Campus", LAT, LON)
    indoor.ingest_trace(v["id"], corridor_trace())
    r = client.get(f"/venues/{v['id']}/route", params={"to_room": "Room 204, Block B", "profile": "wheelchair"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["found"] and body["room"]["room_number"] == "204"
    assert any(s["kind"] == "elevator" for s in body["steps"])
    assert body["arrival"] == "Room 204 (Block B) is on your right."
    # spec-named alias
    assert client.get(f"/api/indoor/{v['id']}/route", params={"to_room": "B204", "profile": "blind"}).status_code == 200
    miss = client.get(f"/venues/{v['id']}/route", params={"to_room": "room 999", "profile": "blind"})
    assert miss.status_code == 404 and "Block B 203" in miss.json()["detail"]


def test_room_fields_are_validated():
    from app.main import app
    client = TestClient(app)
    v = indoor.create_venue("berlin-mitte", "x", 52.5186, 13.4083)
    bad = {"start": {"lat": 52.5186, "lon": 13.4083}, "events": [{"type": "landmark", "kind": "room", "room_number": "<script>"}]}
    assert client.post(f"/venues/{v['id']}/traces", json=bad).status_code == 422
