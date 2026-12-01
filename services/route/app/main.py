"""Baseera routing API."""
from __future__ import annotations

from functools import lru_cache
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from pydantic import BaseModel, Field

from . import indoor, insights, reports
from .cost import Context, Profile, load_cities, load_weights, relevant_tag_keys
from .graph_build import load as load_graph
from .graph_build import tag_stats
from .router import CityGraph, NoRoute, all_profiles, compare, haversine

app = FastAPI(title="Baseera routing", version="0.1.0")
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
    venues = [indoor.get_venue(v["id"]) for v in indoor.list_venues(city_id)]
    # The signature includes the live obstacle set, so obstacles that expire by TTL
    # (no file write) still refresh the routing graph.
    sig = (indoor.version(), tuple(sorted((v["id"], o["id"], o["confirmations"]) for v in venues if v for o in v["obstacles"])))
    # Standalone venues (e.g. a campus outside the mapped streets) stay out of the city graph.
    cg.set_indoor([indoor.export_graph(v) for v in venues if v and v["nodes"] and not v.get("standalone")], sig)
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


# --------------------------------------------------------------------------- write rate limit

_WRITE_WINDOW_S, _WRITE_MAX = 60.0, 30
_writes: dict[str, list[float]] = {}


def _limit_writes(request: Request) -> None:
    """Per-client cap on crowdsourced writes (reports, traces, votes, venues).

    Keyed on the socket peer, which a client can't forge with headers. Reporter names
    are still self-asserted: a real deployment must bind contributions to authenticated
    devices before votes can be trusted.
    """
    import os as _os
    import time as _t
    host = request.client.host if request.client else "unknown"
    # Behind Vercel's edge every socket peer is the proxy, which would make one shared bucket
    # for all users. Vercel sets x-vercel-forwarded-for itself (clients can't inject it), so
    # trust it only when actually running on Vercel.
    if _os.environ.get("VERCEL"):
        fwd = request.headers.get("x-vercel-forwarded-for") or request.headers.get("x-real-ip")
        if fwd:
            host = fwd.split(",")[0].strip()
    now = _t.time()
    recent = [t for t in _writes.get(host, []) if now - t < _WRITE_WINDOW_S]
    if len(recent) >= _WRITE_MAX:
        raise HTTPException(429, "Too many contributions; try again in a minute")
    recent.append(now)
    _writes[host] = recent
    if len(_writes) > 10_000:
        for k in [k for k, v in _writes.items() if not v or now - v[-1] > _WRITE_WINDOW_S]:
            _writes.pop(k, None)


# --------------------------------------------------------------------------- endpoints

@app.get("/health")
def health() -> dict[str, Any]:
    return {"ok": True}


@app.get("/cities")
def cities() -> dict[str, Any]:
    return load_cities()


_insights_cache: dict[tuple[Any, ...], dict[str, Any]] = {}


@app.get("/cities/{city_id}/insights")
def city_insights(city_id: str, profile: ProfileId = "wheelchair", cell_m: float = Query(150, ge=60, le=500)) -> dict[str, Any]:
    """Accessibility heatmap, ranked fix list and survey targets for one profile."""
    cg = _city(city_id)
    key = (city_id, profile, cell_m, cg._reports_version, cg._indoor_sig)
    if key not in _insights_cache:
        if len(_insights_cache) > 24:
            _insights_cache.clear()
        _insights_cache[key] = insights.compute(cg, Profile(profile, _ctx(city_id, None)), cell_m)
    return _insights_cache[key]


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
@app.post("/api/route/outdoor", include_in_schema=False)  # name used in the product spec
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

    keep |= used_nodes  # every node of every planned route, so the device can always rebuild it
    idx = {n: i for i, n in enumerate(keep)}
    nodes = [{"i": idx[n], "lat": G.nodes[n]["y"], "lon": G.nodes[n]["x"],
              "t": {k: v for k, v in G.nodes[n].items() if k in keep_keys and v is not None and v == v}} for n in keep]
    # Node-level reports (indoor obstacles spliced from venues) travel with their node, so
    # the on-device router scores the mall lobby barrier exactly as the server does.
    for nd, n in zip(nodes, keep):
        if cg.node_reports.get(n):
            nd["r"] = [{"kind": r["kind"], "note": r.get("note", "")} for r in cg.node_reports[n]]
    edges = []
    for u, v, d in G.edges(data=True):
        if u in idx and v in idx:
            e = {"u": idx[u], "v": idx[v], "len": float(d.get("length", 0)),
                 "t": {k: v2 for k, v2 in d.items() if k in keep_keys and v2 is not None and v2 == v2}}
            geom = d.get("geometry")
            if isinstance(geom, list) and len(geom) > 2:
                e["g"] = [[round(x, 6), round(y, 6)] for x, y in geom]
            edges.append(e)
    near = []
    for v in indoor.list_venues(req.city):
        if any(haversine(v["anchor"]["lat"], v["anchor"]["lon"], p.lat, p.lon) <= req.padding_m + 300 for p in req.stops):
            near.append(indoor.public(indoor.get_venue(v["id"])))
    return {
        "city": req.city, "profile": req.profile, "context": ctx.__dict__,
        "legs": legs,
        "venues": near,
        "graph": {"nodes": nodes, "edges": edges},
        "reports": [reports.public(r) for r in reports.active(req.city)],
        "weights": load_weights(),
    }


@app.get("/reports")
def list_reports(city: str | None = None) -> list[dict[str, Any]]:
    return [reports.public(r) for r in reports.active(city)]


@app.post("/reports")
def add_report(req: ReportReq, request: Request) -> dict[str, Any]:
    _limit_writes(request)
    city = load_cities().get(req.city)
    if city is None:
        raise HTTPException(404, "Unknown city")
    if haversine(req.lat, req.lon, city["center"]["lat"], city["center"]["lon"]) > city["radius_m"] * 1.2:
        raise HTTPException(422, "Report is outside the mapped area for this city")
    return reports.public(reports.add(req.city, req.lat, req.lon, req.kind, req.note, req.reporter))


@app.post("/reports/{report_id}/clear")
def clear_report(report_id: str, request: Request, reporter: str = Query("anon", max_length=64, pattern=r"^[A-Za-z0-9_-]+$")) -> dict[str, Any]:
    _limit_writes(request)
    rep = reports.vote_clear(report_id, reporter)
    if rep is None:
        raise HTTPException(404, "No such report")
    return reports.public(rep)


# --------------------------------------------------------------------------- indoor memory

Label = Field(default=None, max_length=60)
Reporter = Field(default="anon", max_length=64, pattern=r"^[A-Za-z0-9_-]+$")


class WalkEv(BaseModel):
    model_config = {"allow_inf_nan": False}
    type: Literal["walk"]
    steps: int = Field(ge=1, le=500)
    heading_deg: float = Field(ge=0, le=360)


class LandmarkEv(BaseModel):
    type: Literal["landmark"]
    kind: indoor.LandmarkKind
    label: str | None = Label
    room_number: str | None = Field(default=None, max_length=12, pattern=r"^[A-Za-z0-9.\- ]+$")
    block: str | None = Field(default=None, max_length=30)
    side: Literal["left", "right", "ahead"] | None = None


class LevelEv(BaseModel):
    type: Literal["level"]
    delta: int = Field(ge=-5, le=5)
    via: indoor.ConnectorKind
    label: str | None = Label


class ObstacleEv(BaseModel):
    type: Literal["obstacle"]
    kind: ReportKind
    note: str = Field(default="", max_length=140)


class ClearEv(BaseModel):
    type: Literal["clear"]
    obstacle_id: str = Field(max_length=20)


class TraceStart(BaseModel):
    model_config = {"allow_inf_nan": False}
    node_id: str | None = Field(default=None, max_length=40)
    lat: float | None = Field(default=None, ge=-90, le=90)
    lon: float | None = Field(default=None, ge=-180, le=180)
    level: int = Field(default=0, ge=-5, le=50)


class TraceReq(BaseModel):
    model_config = {"allow_inf_nan": False}
    start: TraceStart
    events: list[WalkEv | LandmarkEv | LevelEv | ObstacleEv | ClearEv] = Field(min_length=1, max_length=2000)
    step_length_m: float = Field(default=0.7, ge=0.3, le=1.2)
    reporter: str = Reporter


class VenueReq(BaseModel):
    model_config = {"allow_inf_nan": False}
    city: str = Field(max_length=64)
    name: str = Field(min_length=1, max_length=80)
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)


@app.get("/venues")
def venues(city: str | None = None) -> list[dict[str, Any]]:
    return indoor.list_venues(city)


@app.post("/venues")
def create_venue(req: VenueReq, request: Request) -> dict[str, Any]:
    _limit_writes(request)
    city = load_cities().get(req.city)
    if city is None:
        raise HTTPException(404, "Unknown city")
    if haversine(req.lat, req.lon, city["center"]["lat"], city["center"]["lon"]) > city["radius_m"] * 1.2:
        raise HTTPException(422, "Venue is outside the mapped area for this city")
    return indoor.create_venue(req.city, req.name, req.lat, req.lon)


@app.get("/venues/{venue_id}")
def venue(venue_id: str) -> dict[str, Any]:
    v = indoor.get_venue(venue_id)
    if v is None:
        raise HTTPException(404, "No such venue")
    return indoor.public(v)


@app.post("/venues/{venue_id}/traces")
def add_trace(venue_id: str, req: TraceReq, request: Request) -> dict[str, Any]:
    _limit_writes(request)
    v = indoor.get_venue(venue_id)
    if v is None:
        raise HTTPException(404, "No such venue")
    start = req.start
    if start.node_id is None and (start.lat is None or start.lon is None):
        raise HTTPException(422, "Trace must start at a known node or a lat/lon")
    if start.node_id is not None and start.node_id not in v["nodes"]:
        raise HTTPException(422, "Unknown start node")
    if start.lat is not None and haversine(start.lat, start.lon, v["anchor"]["lat"], v["anchor"]["lon"]) > 300:
        raise HTTPException(422, "Trace starts too far from the venue")
    try:
        return indoor.ingest_trace(venue_id, req.model_dump())
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc


@app.get("/venues/{venue_id}/guide")
def guide(venue_id: str, profile: ProfileId, to: str = Query(max_length=40),
          from_node: str = Query(alias="from", max_length=40)) -> dict[str, Any]:
    v = indoor.get_venue(venue_id)
    if v is None:
        raise HTTPException(404, "No such venue")
    try:
        return indoor.guide(indoor.public(v), profile, from_node, to)
    except KeyError as exc:
        raise HTTPException(422, f"Unknown {exc.args[0]} point") from exc


@app.get("/venues/{venue_id}/route")
@app.get("/api/indoor/{venue_id}/route", include_in_schema=False)  # name used in the product spec
def room_route(venue_id: str, profile: ProfileId, to_room: str = Query(min_length=1, max_length=40),
               from_node: str | None = Query(default=None, alias="from", max_length=40)) -> dict[str, Any]:
    """Room finder: 'Room 204, Block B' -> step-free / tactile guidance from the entrance."""
    v = indoor.get_venue(venue_id)
    if v is None:
        raise HTTPException(404, "No such venue")
    room = indoor.find_room(v, to_room)
    if room is None:
        known = sorted({f"{n.get('block') or ''} {n['room_number']}".strip() for n in v["nodes"].values() if n.get("room_number")})
        raise HTTPException(404, f"No room matching '{to_room}' has been mapped here yet. Known rooms: {', '.join(known) or 'none'}")
    start = from_node or indoor.entrance_of(v)
    if start is None:
        raise HTTPException(422, "This venue has no recorded entrance; pass ?from=<node id>")
    try:
        out = indoor.guide(indoor.public(v), profile, start, room)
    except KeyError as exc:
        raise HTTPException(422, f"Unknown {exc.args[0]} point") from exc
    n = v["nodes"][room]
    return {**out, "room": {k: n.get(k) for k in ("id", "label", "room_number", "block", "level", "side")}, "from": start,
            "arrival": indoor.arrival_phrase(n)}


@app.post("/venues/{venue_id}/obstacles/{obstacle_id}/clear")
def clear_obstacle(venue_id: str, obstacle_id: str, request: Request, reporter: str = Query("anon", max_length=64, pattern=r"^[A-Za-z0-9_-]+$")) -> dict[str, Any]:
    _limit_writes(request)
    o = indoor.clear_obstacle(venue_id, obstacle_id, reporter)
    if o is None:
        raise HTTPException(404, "No such obstacle")
    return {k: val for k, val in o.items() if k not in ("reporters", "clear_voters")}
