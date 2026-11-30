from fastapi.testclient import TestClient

from app import reports
from app.main import app

client = TestClient(app)


def test_report_validation(tmp_path, monkeypatch):
    monkeypatch.setattr(reports, "STORE", tmp_path / "r.json")
    ok = {"city": "berlin-mitte", "lat": 52.522, "lon": 13.411, "kind": "barrier"}
    assert client.post("/reports", json=ok).status_code == 200
    assert client.post("/reports", json={**ok, "lat": 48.85, "lon": 2.35}).status_code == 422  # Paris, outside area
    assert client.post("/reports", json={**ok, "kind": "dragon"}).status_code == 422
    assert client.post("/reports", json={**ok, "note": "x" * 5000}).status_code == 422
    assert client.post("/reports", json={**ok, "reporter": "<script>"}).status_code == 422
    assert client.post("/reports", content='{"city":"berlin-mitte","lat":NaN,"lon":13.4,"kind":"barrier"}',
                       headers={"content-type": "application/json"}).status_code == 422


def test_clear_votes_count_each_reporter_once(tmp_path, monkeypatch):
    monkeypatch.setattr(reports, "STORE", tmp_path / "r.json")
    rep = reports.add("berlin-mitte", 52.522, 13.411, "barrier", reporter="alice")
    for _ in range(5):
        reports.vote_clear(rep["id"], "mallory")
    assert len(reports.active("berlin-mitte")) == 1  # one spammer can't retire it
    reports.vote_clear(rep["id"], "bob")
    assert len(reports.active("berlin-mitte")) == 0  # two distinct voters > one confirmation
