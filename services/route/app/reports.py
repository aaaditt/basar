"""Crowdsourced obstacle reports with trust-weighted confirmation and TTL decay.

Hackathon storage is a JSON file; the interface is small so it can move to
Postgres/PostGIS (Supabase) without touching the router.
"""
from __future__ import annotations

import json
import math
import threading
import time
import uuid
from pathlib import Path
from typing import Any

from .cost import load_weights

STORE = Path(__file__).resolve().parents[1] / "data" / "reports.json"
MERGE_RADIUS_M = 15.0
_lock = threading.Lock()


def _dist_m(a: dict[str, Any], b: dict[str, Any]) -> float:
    k = math.cos(math.radians(a["lat"])) * 111_320
    return math.hypot((a["lon"] - b["lon"]) * k, (a["lat"] - b["lat"]) * 110_540)


def _read() -> list[dict[str, Any]]:
    if not STORE.exists():
        return []
    return json.loads(STORE.read_text(encoding="utf-8"))


def _write(items: list[dict[str, Any]]) -> None:
    STORE.parent.mkdir(parents=True, exist_ok=True)
    STORE.write_text(json.dumps(items, indent=1), encoding="utf-8")


def is_active(rep: dict[str, Any], now: float | None = None) -> bool:
    now = now or time.time()
    if rep.get("cleared_votes", 0) > rep.get("confirmations", 1):
        return False
    # Each confirmation extends life; one unconfirmed report expires on its base TTL.
    return now < rep["last_confirmed"] + rep["ttl_s"]


def active(city: str | None = None) -> list[dict[str, Any]]:
    with _lock:
        items = _read()
    now = time.time()
    return [r for r in items if is_active(r, now) and (city is None or r["city"] == city)]


def add(city: str, lat: float, lon: float, kind: str, note: str = "", reporter: str = "anon") -> dict[str, Any]:
    ttls = load_weights()["report_ttl_s"]
    kind = kind if kind in ttls else "other"
    now = time.time()
    new = {"city": city, "lat": lat, "lon": lon}
    with _lock:
        items = _read()
        # A nearby report of the same kind is a confirmation, not a duplicate.
        for r in items:
            if r["city"] == city and r["kind"] == kind and is_active(r, now) and _dist_m(r, new) < MERGE_RADIUS_M:
                if reporter not in r["reporters"]:
                    r["reporters"].append(reporter)
                    r["confirmations"] += 1
                r["last_confirmed"] = now
                if note:
                    r["notes"].append(note)
                _write(items)
                return r
        rep = {
            "id": uuid.uuid4().hex[:12], "city": city, "lat": lat, "lon": lon, "kind": kind,
            "notes": [note] if note else [], "reporters": [reporter], "confirmations": 1,
            "cleared_votes": 0, "first_seen": now, "last_confirmed": now, "ttl_s": ttls[kind],
        }
        items.append(rep)
        _write(items)
        return rep


def vote_clear(report_id: str, reporter: str = "anon") -> dict[str, Any] | None:
    """A later visitor says the obstacle is gone. Majority of clear votes retires it."""
    with _lock:
        items = _read()
        for r in items:
            if r["id"] == report_id:
                # One vote per reporter, mirroring confirmations in add(). Without this a
                # single client could spam /clear and retire a real barrier report.
                # NOTE: reporter is still client-supplied; bind it to an authenticated or
                # server-issued device identity (and rate-limit) before a public launch.
                voters = r.setdefault("clear_voters", [])
                if reporter not in voters:
                    voters.append(reporter)
                    r["cleared_votes"] = len(voters)
                    _write(items)
                return r
    return None


def public(rep: dict[str, Any]) -> dict[str, Any]:
    """Report for API responses: no reporter / voter identities."""
    return {k: v for k, v in rep.items() if k not in ("reporters", "clear_voters")}
