"""Resistance model: turns OSM tags + live context into per-edge cost, ETA and feature hits.

The rule definitions live in shared/weights.json so the offline TypeScript router in
apps/web evaluates exactly the same model. Keep this file a faithful interpreter of that
JSON; do not hard-code profile knowledge here.
"""
from __future__ import annotations

import json
import math
import re
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path
from typing import Any, Iterable

# The repo-level shared/ is canonical; services/route/shared is a byte-identical copy so the
# service can deploy on its own (tests/test_shared_copy.py fails if they drift).
_ROOT_SHARED = Path(__file__).resolve().parents[3] / "shared"
SHARED_DIR = _ROOT_SHARED if (_ROOT_SHARED / "weights.json").exists() else Path(__file__).resolve().parents[1] / "shared"


@lru_cache(maxsize=1)
def load_weights() -> dict[str, Any]:
    return json.loads((SHARED_DIR / "weights.json").read_text(encoding="utf-8"))


@lru_cache(maxsize=1)
def load_cities() -> dict[str, Any]:
    return json.loads((SHARED_DIR / "cities.json").read_text(encoding="utf-8"))


# --------------------------------------------------------------------------- tag helpers

def tag_values(tags: dict[str, Any], key: str) -> list[str]:
    """Normalise an OSM tag to a list of strings.

    osmnx merges attributes of simplified edges into lists and leaves NaN for missing
    values, and OSM itself uses ';' for multi-values.
    """
    raw = tags.get(key)
    if raw is None:
        return []
    items = raw if isinstance(raw, (list, tuple, set)) else [raw]
    out: list[str] = []
    for item in items:
        if item is None or (isinstance(item, float) and math.isnan(item)):
            continue
        for part in str(item).split(";"):
            part = part.strip()
            if part:
                out.append(part)
    return out


def match_spec(values: list[str], spec: Any) -> bool:
    if spec is None:
        return not values
    if spec == "*":
        return bool(values)
    if isinstance(spec, str):
        return spec in values
    if isinstance(spec, list):
        return any(v in spec for v in values)
    if isinstance(spec, dict) and "not" in spec:
        return not values or not any(v in spec["not"] for v in values)
    raise ValueError(f"Unsupported tag spec: {spec!r}")


def match_when(tags: dict[str, Any], when: dict[str, Any]) -> bool:
    return all(match_spec(tag_values(tags, k), spec) for k, spec in when.items())


# --------------------------------------------------------------------------- context

@dataclass(frozen=True)
class Context:
    temperature_c: float = 20.0
    raining: bool = False
    is_dark: bool = False

    def allows(self, spec: dict[str, Any] | None) -> bool:
        if not spec:
            return True
        if "temperature_c_gte" in spec and self.temperature_c < spec["temperature_c_gte"]:
            return False
        if "raining" in spec and self.raining != spec["raining"]:
            return False
        if "is_dark" in spec and self.is_dark != spec["is_dark"]:
            return False
        return True


# --------------------------------------------------------------------------- evaluation results

@dataclass(frozen=True)
class Hit:
    rule_id: str
    label: str
    kind: str  # bad | good | uncertain
    scope: str  # node | edge
    label_plural: str | None = None
    blocking: bool = False


@dataclass
class Eval:
    blocked: bool = False
    cost_s: float = 0.0
    eta_s: float = 0.0
    hits: list[Hit] = field(default_factory=list)


_INCLINE_RE = re.compile(r"^(-?\d+(?:\.\d+)?)\s*(%|°)?$")


def parse_incline_pct(values: list[str]) -> float | None | str:
    """Return absolute incline in percent, 'unknown' for up/down/yes, None when untagged."""
    if not values:
        return None
    best: float | None = None
    for v in values:
        m = _INCLINE_RE.match(v.strip())
        if not m:
            continue
        num = abs(float(m.group(1)))
        if m.group(2) == "°":
            num = math.tan(math.radians(num)) * 100
        best = num if best is None else max(best, num)
    return best if best is not None else "unknown"


class Profile:
    """A mobility profile bound to a live context (weather, light)."""

    def __init__(self, name: str, ctx: Context | None = None, weights: dict[str, Any] | None = None):
        weights = weights or load_weights()
        if name not in weights["profiles"]:
            raise KeyError(f"Unknown profile '{name}'. Options: {list(weights['profiles'])}")
        self.name = name
        self.ctx = ctx or Context()
        self.cfg = weights["profiles"][name]
        self.speed = float(self.cfg["speed_mps"])
        self.eta_cfg = self.cfg["eta"]
        active = [r for r in weights["common_rules"] + self.cfg["rules"] if self.ctx.allows(r.get("context"))]
        self.edge_rules = [r for r in active if r["scope"] == "edge"]
        self.node_rules = [r for r in active if r["scope"] == "node"]
        self.report_effects = weights["report_effects"]

    # -- edges ---------------------------------------------------------------
    def eval_edge(self, tags: dict[str, Any], length_m: float, reports: Iterable[dict[str, Any]] = ()) -> Eval:
        ev = Eval()
        base = length_m / self.speed

        # Surface: worst surface along a merged edge wins.
        surfaces = tag_values(tags, "surface")
        if surfaces:
            surf_mult = max(self.cfg["surface_multipliers"].get(s, 1.0) for s in surfaces)
            if surf_mult >= 1.5:
                worst = max(surfaces, key=lambda s: self.cfg["surface_multipliers"].get(s, 1.0))
                ev.hits.append(Hit(f"surface_{worst}", f"{worst.replace('_', ' ')} surface", "bad", "edge"))
        else:
            surf_mult = float(self.cfg["unknown_surface_multiplier"])

        # Incline.
        inc_cfg = self.cfg["incline"]
        incline = parse_incline_pct(tag_values(tags, "incline"))
        inc_mult = 1.0
        if incline == "unknown":
            inc_mult = inc_cfg["unknown_value_multiplier"]
        elif isinstance(incline, float):
            if incline >= inc_cfg["block_pct"]:
                ev.blocked = True
                ev.hits.append(Hit("incline_block", f"{incline:.0f}% incline", "bad", "edge", blocking=True))
            elif incline >= inc_cfg["steep_pct"]:
                inc_mult = inc_cfg["steep_multiplier"]
                ev.hits.append(Hit("incline_steep", "steep incline", "bad", "edge"))
            elif incline >= inc_cfg["moderate_pct"]:
                inc_mult = inc_cfg["moderate_multiplier"]

        physical = surf_mult * inc_mult
        mult = physical
        penalty = 0.0
        for rule in self.edge_rules:
            if match_when(tags, rule["when"]):
                mult, penalty = self._apply(rule, ev, mult, penalty, "edge")
        for rep in reports:
            mult, penalty = self._apply_report(rep, ev, mult, penalty, "edge")

        ev.cost_s = base * mult + penalty
        ev.eta_s = base * (1 + (physical - 1) * self.eta_cfg["surface_eta_weight"])
        return ev

    # -- nodes ---------------------------------------------------------------
    def eval_node(self, tags: dict[str, Any], reports: Iterable[dict[str, Any]] = ()) -> Eval:
        ev = Eval()
        penalty = 0.0
        for rule in self.node_rules:
            if match_when(tags, rule["when"]):
                _, penalty = self._apply(rule, ev, 1.0, penalty, "node")
        for rep in reports:
            _, penalty = self._apply_report(rep, ev, 1.0, penalty, "node")
        ev.cost_s = penalty

        if "crossing" in tag_values(tags, "highway"):
            if "traffic_signals" in tag_values(tags, "crossing"):
                ev.eta_s = self.eta_cfg["signal_wait_s"]
            else:
                ev.eta_s = self.eta_cfg["uncontrolled_crossing_s"]
        return ev

    # -- internals -------------------------------------------------------------
    def _apply(self, rule: dict[str, Any], ev: Eval, mult: float, penalty: float, scope: str) -> tuple[float, float]:
        effect = rule["effect"]
        ev.hits.append(Hit(rule["id"], rule["label"], rule.get("kind", "bad"), scope, rule.get("label_plural"), effect == "block"))
        if effect == "block":
            ev.blocked = True
        elif effect == "multiplier":
            mult *= rule["value"]
        elif effect == "penalty_s":
            penalty += rule["value"]
        return mult, penalty

    def _apply_report(self, rep: dict[str, Any], ev: Eval, mult: float, penalty: float, scope: str) -> tuple[float, float]:
        effects = self.report_effects.get(rep["kind"], self.report_effects["other"])
        eff = effects.get(self.name, effects["default"])
        label = f"reported {rep['kind'].replace('_', ' ')}"
        ev.hits.append(Hit(f"report_{rep['kind']}", label, "bad", scope, blocking=eff["effect"] == "block"))
        if eff["effect"] == "block":
            ev.blocked = True
        else:
            penalty += eff["value"]
        return mult, penalty


def relevant_tag_keys(weights: dict[str, Any] | None = None) -> set[str]:
    """Every OSM key the model reads; used to slim offline bundles."""
    weights = weights or load_weights()
    keys = {"highway", "name", "surface", "incline"}
    rules = list(weights["common_rules"])
    for prof in weights["profiles"].values():
        rules += prof["rules"]
        for check in prof["confidence_checks"]:
            keys.update(check["when"])
            keys.update(check["requires"])
    for r in rules:
        keys.update(r["when"])
    return keys
