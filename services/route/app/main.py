"""Pathwise routing API."""
from __future__ import annotations

from functools import lru_cache
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from pydantic import BaseModel, Field

from . import reports
from .cost import Context, Profile, load_cities, load_weights, relevant_tag_keys
from .graph_build import load as load_graph
from .graph_build import tag_stats
from .router import CityGraph, NoRoute, all_profiles, compare, haversine

app = FastAPI(title="Pathwise routing", version="0.1.0")
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])
app.add_middleware(GZipMiddleware, minimum_size=2000)


@app.exception_handler(RequestValidationError)
async def _validation_error(_: Request, exc: RequestValidationError) -> JSONResponse:
    # Don't echo the raw input back: NaN/inf would make the 422 body itself invalid JSON (500).
    return JSONResponse(status_code=422, content={"detail": [{k: e[k] for k in ("loc", "msg", "type") if k in e} for e in exc.errors()]})

ProfileId = Literal["wheelchair", "blind", "low_vision"]


class Point(BaseModel):
    model_config = {"allow_inf_nan": False}
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)


class ContextIn(BaseModel):
    temperature_c: float | None = None
    raining: bool | None = None
    is_dark: bool | None = None


class RouteReq(BaseModel):
    city: str
    profile: ProfileId
    origin: Point
    destination: Point
    context: ContextIn | None = None


class BundleReq(BaseModel):
    city: str
    profile: ProfileId
    stops: list[Point] = Field(min_length=1, max_length=12)
    padding_m: float = Field(default=400, ge=50, le=2000)
    context: ContextIn | None = None


ReportKind = Literal["barrier", "construction", "broken_elevator", "wet_floor", "crowd", "parked_vehicle", "other"]


class ReportReq(BaseModel):
    model_config = {"allow_inf_nan": False}
    city: str = Field(max_length=64)
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    kind: ReportKind
    note: str = Field(default="", max_length=280)
    reporter: str = Field(default="anon", max_length=64, pattern=r"^[A-Za-z0-9_-]+$")


# --------------------------------------------------------------------------- helpers

def _city(city_id: str) -> CityGraph:
    if city_id not in load_cities():
        raise HTTPException(404, f"Unknown city '{city_id}'. Options: {list(load_cities())}")
    try:
        cg = _load_city(city_id)
    except FileNotFoundError as exc:
        raise HTTPException(503, str(exc)) from exc
    cg.set_reports(reports.active(city_id))
    return cg


@lru_cache(maxsize=4)
def _load_city(city_id: str) -> CityGraph:
    return CityGraph(city_id, load_graph(city_id))


def _ctx(city_id: str, c: ContextIn | None) -> Context:
    d = dict(load_cities()[city_id]["default_context"])
    if c:
        d.update({k: v for k, v in c.model_dump().items() if v is not None})
    return Context(**d)


def _route_pair(cg: CityGraph, prof: Profile, o: Point, d: Point) -> dict[str, Any]:
    try:
        best = cg.route((o.lat, o.lon), (d.lat, d.lon), prof)
    except NoRoute as exc:
        raise HTTPException(422, str(exc)) from exc
    shortest = cg.route((o.lat, o.lon), (d.lat, d.lon), prof, shortest=True)
    return {"best": best.to_json(), "shortest": shortest.to_json(), "comparison": compare(best, shortest), "_nodes": best.nodes}


# --------------------------------------------------------------------------- endpoints

@app.get("/health")
def health() -> dict[str, Any]:
    return {"ok": True}


@app.get("/cities")
def cities() -> dict[str, Any]:
    return load_cities()


@app.get("/cities/{city_id}/stats")
def city_stats(city_id: str) -> dict[str, Any]:
    return tag_stats(_city(city_id).G)


@app.get("/profiles")
def profiles() -> list[dict[str, str]]:
    return all_profiles()


@app.get("/weights")
def weights() -> dict[str, Any]:
    return load_weights()


@app.post("/route")
def route(req: RouteReq) -> dict[str, Any]:
    cg = _city(req.city)
    ctx = _ctx(req.city, req.context)
    out = _route_pair(cg, Profile(req.profile, ctx), req.origin, req.destination)
    out.pop("_nodes")
    out["context"] = ctx.__dict__
    return out


@app.post("/bundle")
def bundle(req: BundleReq) -> dict[str, Any]:
    """Everything the device needs for the day, offline: subgraph + routes + reports + model."""
    cg = _city(req.city)
    ctx = _ctx(req.city, req.context)
    prof = Profile(req.profile, ctx)

    legs = []
    used_nodes: set[Any] = set()
    for a, b in zip(req.stops, req.stops[1:]):
        leg = _route_pair(cg, prof, a, b)
        used_nodes.update(leg.pop("_nodes"))
        legs.append(leg)

    # Corridor = nodes within padding of the stops or of any planned route node, so the
    # offline router can detour around a newly reported obstacle.
    anchors = [(p.lat, p.lon) for p in req.stops] + [(cg.G.nodes[n]["y"], cg.G.nodes[n]["x"]) for n in list(used_nodes)[::5]]
    keep_keys = relevant_tag_keys()
    G = cg.G
    keep = set()
    for n, d in G.nodes(data=True):
        for lat, lon in anchors:
            if abs(d["y"] - lat) < 0.01 and haversine(d["y"], d["x"], lat, lon) <= req.padding_m:
                keep.add(n)
                break

    idx = {n: i for i, n in enumerate(keep)}
    nodes = [{"i": idx[n], "lat": G.nodes[n]["y"], "lon": G.nodes[n]["x"],
              "t": {k: v for k, v in G.nodes[n].items() if k in keep_keys and v is not None and v == v}} for n in keep]
    edges = []
    for u, v, d in G.edges(data=True):
        if u in idx and v in idx:
            e = {"u": idx[u], "v": idx[v], "len": round(float(d.get("length", 0)), 1),
                 "t": {k: v2 for k, v2 in d.items() if k in keep_keys and v2 is not None and v2 == v2}}
            geom = d.get("geometry")
            if isinstance(geom, list) and len(geom) > 2:
                e["g"] = [[round(x, 6), round(y, 6)] for x, y in geom]
            edges.append(e)
    return {
        "city": req.city, "profile": req.profile, "context": ctx.__dict__,
        "legs": legs,
        "graph": {"nodes": nodes, "edges": edges},
        "reports": reports.active(req.city),
        "weights": load_weights(),
    }


@app.get("/reports")
def list_reports(city: str | None = None) -> list[dict[str, Any]]:
    return reports.active(city)


@app.post("/reports")
def add_report(req: ReportReq) -> dict[str, Any]:
    city = load_cities().get(req.city)
    if city is None:
        raise HTTPException(404, "Unknown city")
    if haversine(req.lat, req.lon, city["center"]["lat"], city["center"]["lon"]) > city["radius_m"] * 1.2:
        raise HTTPException(422, "Report is outside the mapped area for this city")
    return reports.add(req.city, req.lat, req.lon, req.kind, req.note, req.reporter)


@app.post("/reports/{report_id}/clear")
def clear_report(report_id: str, reporter: str = Query("anon", max_length=64, pattern=r"^[A-Za-z0-9_-]+$")) -> dict[str, Any]:
    rep = reports.vote_clear(report_id, reporter)
    if rep is None:
        raise HTTPException(404, "No such report")
    return rep
