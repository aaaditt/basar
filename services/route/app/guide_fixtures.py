"""Dump server-side indoor guidance for every venue × profile × start × target, so the
on-device TS port can be checked for exact parity (apps/web/scripts/indoor.test.ts).

    uv run python -m app.guide_fixtures ../../apps/web/scripts/fixtures/indoor.json
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

from . import indoor
from .cost import load_weights

PROFILES = ("wheelchair", "blind", "low_vision")


def build() -> dict:
    venues = [indoor.public(v) for v in indoor._read().values() if v["nodes"]]
    cases = []
    for v in venues:
        last = max((o["last_confirmed"] for o in v["obstacles"]), default=1_800_000_000.0)
        # One instant with every obstacle live, and one two days later when the short-lived ones expired.
        for now in (last + 600, last + 2 * 86400):
            kinds = sorted({n["kind"] for n in v["nodes"].values()})
            for profile in PROFILES:
                for start in v["nodes"]:
                    for to in kinds:
                        cases.append({"venue": v["id"], "profile": profile, "from": start, "to": to, "now": now,
                                      "expected": indoor.guide(v, profile, start, to, now=now)})
    room_queries = ["Room 204, Block B", "B-204", "204 block b", "b204", "room 204", "floor 2 room 203", "Room 204 Block C",
                    "room 999", "205", "Block B 201", "the lift", "Rm. 202"]
    room_cases = [{"venue": v["id"], "query": q, "parsed": list(indoor.parse_room_query(q)), "node": indoor.find_room(v, q),
                   "arrival": indoor.arrival_phrase(v["nodes"][r]) if (r := indoor.find_room(v, q)) else None}
                  for v in venues if any(n.get("room_number") for n in v["nodes"].values()) for q in room_queries]
    return {"weights": load_weights(), "venues": venues, "cases": cases, "room_cases": room_cases}


if __name__ == "__main__":
    out = Path(sys.argv[1] if len(sys.argv) > 1 else "indoor_fixtures.json")
    out.parent.mkdir(parents=True, exist_ok=True)
    data = build()
    out.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    print(f"{len(data['cases'])} cases from {len(data['venues'])} venues -> {out}")
