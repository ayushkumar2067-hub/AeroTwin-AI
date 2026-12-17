"""FastAPI service. Run:  python -m uvicorn backend.api:app --port 8000"""
import os
import threading
import time
from contextlib import asynccontextmanager
from datetime import datetime, timezone

import numpy as np
from fastapi import FastAPI, HTTPException
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import alerts as AL
from . import config as C
from . import optimizer, sources, validation
from .engine import Engine, to_ist_label
from .stations import SIM_TRUTH, recipe

_lock = threading.Lock()
STATE = {}
# The hourly sources: the forecast and the weather move on every hour; roads and place names do not.
HOURLY = {"cams", "weather", "openaq"}
LIVE = os.environ.get("AEROTWIN_LIVE", "1") != "0"  # set AEROTWIN_LIVE=0 to stay on the cached data


def _r(a, d=1):
    return np.round(np.asarray(a, dtype=float), d).tolist()


def rebuild(refresh=False, only=None):
    raw, prov = sources.load_all(refresh=refresh, only=only)
    missing = [k for k in ("cams", "weather", "osm") if k not in raw]
    if missing:
        raise RuntimeError(f"Missing data sources with no cache: {missing}")
    E = Engine(raw, prov)
    built = dict(E=E, alerts=AL.build_alerts(E), hotspots=AL.hotspots(E), loso=validation.loso(E),
                 built_at=datetime.now(timezone.utc).replace(microsecond=0).isoformat())
    with _lock:
        STATE.update(built)  # swap in whole: requests keep reading the old model until this line
    return E


def _hour_now():
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:00")


_fresh_lock = threading.Lock()
_last_try = [0.0]


def keep_fresh():
    """Keep the map on the real clock. When the hour the model is issued for has passed, fetch the
    forecast and the weather again (a few seconds) and rebuild the model on them. It runs on the
    first request after the hour turns, so it works the same on a laptop and on a serverless host
    that cannot keep a background thread. A failed fetch keeps the last data; it tries again after
    10 minutes, and only one request at a time tries."""
    if not LIVE or E().times[E().i0] >= _hour_now() or time.time() - _last_try[0] < 600:
        return
    if not _fresh_lock.acquire(blocking=False):
        return
    try:
        _last_try[0] = time.time()
        rebuild(refresh=True, only=HOURLY)
    except Exception as ex:  # a bad hour never takes the map down
        print(f"[live] update failed ({ex}); keeping the last data")
    finally:
        _fresh_lock.release()


@asynccontextmanager
async def _lifespan(_app):
    rebuild(refresh=False)  # build the model from the cache or the offline snapshot before serving
    keep_fresh()  # a snapshot from an earlier hour moves on to this hour before the first page loads
    yield


app = FastAPI(title="AeroTwin AI", version="0.2", lifespan=_lifespan)
app.add_middleware(GZipMiddleware, minimum_size=1024)  # the hourly frames are 1.3 MB of JSON; gzip makes them a fraction


def E():
    return STATE["E"]


@app.get("/api/meta")
def meta():
    keep_fresh()
    e = E()
    st = e.st
    return {
        "data_mode": st["mode"], "providers": st["providers"], "provenance": e.prov,
        "bbox": C.BBOX, "dlat": e.grid.dlat, "dlon": e.grid.dlon,
        "threshold": C.PM25_THRESHOLD, "k0": e.k0,
        "times": e.time_labels(), "n_stations": len(st["names"]),
        "n_facilities": len(e.grid.fac_list), "sensor_unit_cost_inr": C.SENSOR_UNIT_COST_INR,
        "model": {"road_effect_b1": round(float(e.beta[1]), 3), "forecast_sd_source": e.sd_source},
        # India's AQI at every map hour, city-wide: PM2.5 from the model, other pollutants from CAMS
        "aqi": [e.aqi_at(k, e.f_med.mean(1)) for k in range(len(e.frame_t))],
        # wind at every map hour: [speed m/s, direction it blows FROM in degrees]
        "wind": [[round(float(np.nan_to_num(e.wind_speed[t])), 1), round(float(np.nan_to_num(e.wind_dir[t])))]
                 for t in e.frame_t],
    }


@app.get("/api/status")
def status():
    """What the page polls: the hour the map is issued for, so it can move on when a new hour lands."""
    keep_fresh()
    e = E()
    return {"issue_utc": e.times[e.i0], "built_at": STATE["built_at"], "live": LIVE,
            "provenance": e.prov}


@app.get("/api/grid")
def grid():
    g = E().grid
    return {"lat": _r(g.lat, 5), "lon": _r(g.lon, 5), "road": _r(g.road, 2),
            "facilities": g.fac_count.astype(int).tolist(), "nearest_station_km": _r(E().nearest_station_km),
            "names": [w["label"] for w in E().cell_where]}


@app.get("/api/frames")
def frames():
    e = E()
    return {"med": _r(e.f_med), "lo": _r(e.f_lo), "hi": _r(e.f_hi), "sd": _r(e.f_sd, 3),
            "evid": _r(e.f_evid, 3)}


@app.get("/api/stations")
def stations():
    e = E()
    st = e.st
    out = []
    for s, name in enumerate(st["names"]):
        ser = st["obs"][s, e.i0 - 23:e.i0 + 1]
        last = next((float(v) for v in ser[::-1] if not np.isnan(v)), None)
        out.append({"name": name, "lat": float(st["lat"][s]), "lon": float(st["lon"][s]), "cell": int(st["cell"][s]),
                    "latest": last, "data_type": st["mode"]})
    return out


@app.get("/api/cell/{cell}")
def cell(cell: int, k: int | None = None):
    e = E()
    g = e.grid
    if not 0 <= cell < g.n:
        raise HTTPException(404, "cell outside study area")
    k = e.k0 if k is None else max(0, min(k, len(e.frame_t) - 1))
    med = float(e.f_med[k, cell])
    roll24 = float(e.f_med[max(0, k - 23):k + 1, cell].mean())  # the 24 hours up to and including this hour
    facs = [g.fac_list[i] for i in g.facilities[cell]]
    return {
        "cell": cell, "k": k, "where": e.cell_where[cell],
        "kind": e.frame_kind[k], "pm25": round(med, 1), "lo": round(float(e.f_lo[k, cell]), 1),
        "hi": round(float(e.f_hi[k, cell]), 1),
        "confidence": str(e.confidence(np.array([e.f_evid[k, cell]]))[0]),
        "local_evidence_pct": round(float(e.f_evid[k, cell]) * 100),
        "pm25_24h": round(roll24, 1), "aqi": e.aqi_at(k, e.f_med[:, cell]), "subindex_rolling24_end": AL.pm25_subindex(roll24),
        "drivers": e.drivers(cell, k),
        "nearest_station_km": round(float(e.nearest_station_km[cell]), 1),
        "facilities": [{"name": f["name"], "kind": f["kind"]} for f in facs[:12]], "facility_count": len(facs),
        "series": {"med": _r(e.f_med[:, cell]), "lo": _r(e.f_lo[:, cell]), "hi": _r(e.f_hi[:, cell])},
    }


@app.get("/api/search")
def search(q: str = "", limit: int = 8):
    """Find an area, school, hospital, clinic or station by name; returns the square it sits in."""
    e, q = E(), q.strip().lower()
    if len(q) < 2:
        return []
    hits = []
    for s, name in enumerate(e.st["names"]):
        if q in name.lower():
            hits.append((0 if name.lower().startswith(q) else 1, name, "station", int(e.st["cell"][s])))
    for p in e.places:
        n = p["name"]
        if q in n.lower():
            c = e.grid.cell_of(p["lat"], p["lon"])
            if c is not None:
                hits.append((0 if n.lower().startswith(q) else 1, n, "area", int(c)))
    for f in e.grid.fac_list:
        n = f.get("name") or ""
        if n and not n.startswith("Unnamed") and q in n.lower():
            hits.append((2 if n.lower().startswith(q) else 3, n, f["kind"], int(f["cell"])))
    hits.sort(key=lambda h: (h[0], len(h[1])))
    seen, out = set(), []
    for _, name, kind, cell in hits:
        if (name, cell) in seen:
            continue
        seen.add((name, cell))
        out.append({"name": name, "kind": kind, "cell": cell})
        if len(out) >= max(1, min(limit, 20)):
            break
    return out


@app.get("/api/simulation")
def simulation():
    """Everything the app needs to explain the station simulation: the hidden answer key, what the
    model recovered, each station's readings and the recipe behind them, and the hide-a-station test."""
    e = E()
    st, i0 = e.st, e.i0
    lo = max(0, i0 - 119)
    sim = st.get("sim")
    loso = {p["station"]: p for p in STATE["loso"]["per_station"]}
    stations_out = []
    for s, name in enumerate(st["names"]):
        obs = st["obs"][s, lo:i0 + 1]
        last = next((t for t in range(i0, lo - 1, -1) if not np.isnan(st["obs"][s, t])), i0)
        item = {"name": name, "lat": float(st["lat"][s]), "lon": float(st["lon"][s]), "cell": int(st["cell"][s]),
                "road": round(float(st["road"][s]), 2),
                "obs": [None if np.isnan(v) else float(v) for v in obs],
                "cams": _r(e.cams_st[s, lo:i0 + 1]),
                "latest": None if np.isnan(st["obs"][s, last]) else float(st["obs"][s, last]),
                "latest_time": to_ist_label(e.times[last]),
                "gaps": int(np.isnan(obs).sum()), "loso": loso.get(name, {}).get("trace", [])}
        if sim is not None:
            item["recipe"], item["recipe_total"] = recipe(sim, s, last)
        stations_out.append(item)
    out = {"mode": st["mode"], "times": [to_ist_label(t) for t in e.times[lo:i0 + 1]],
           "estimated": {"calibration_b0": round(float(e.beta[0]), 3), "road_effect_b1": round(float(e.beta[1]), 3)},
           "cams_now": _r(e.cams_grid[:, i0]), "stations": stations_out,
           "loso": {k: v for k, v in STATE["loso"].items() if k != "per_station"}}
    if sim is not None:
        out["truth"] = {k: v for k, v in SIM_TRUTH.items() if k != "seed"}
    return out


@app.get("/api/alerts")
def alerts(limit: int = 60, tier: str | None = None):
    a = STATE["alerts"]
    rows = [x for x in a["alerts"] if tier is None or x["tier"] == tier.upper()]
    return {"episode": a["episode"], "counts": a["counts"], "alerts": rows[:limit]}


@app.get("/api/hotspots")
def hotspots():
    return STATE["hotspots"]


class PlanReq(BaseModel):
    k: int = Field(3, ge=1, le=15)
    vuln_emphasis: float = Field(1.0, ge=0, le=5)
    pollution_emphasis: float = Field(1.0, ge=0, le=3)


@app.post("/api/plan")
def plan(req: PlanReq):
    return optimizer.plan(E(), req.k, req.vuln_emphasis, req.pollution_emphasis)


@app.get("/api/validation")
def get_validation():
    e = E()
    out = {"loso": STATE["loso"], "backtest": e.backtest, "tau_h": e.tau, "gp": e.gp.params()}
    if e.st["mode"] == "simulated":
        out["simulation_recovery"] = {
            "road_effect_true": SIM_TRUTH["road_effect_b1"], "road_effect_estimated": round(float(e.beta[1]), 3),
            "calibration_true": SIM_TRUTH["calibration_b0"], "calibration_estimated": round(float(e.beta[0]), 3)}
    return out


@app.post("/api/refresh")
def refresh(full: bool = False):
    """Fetch the hourly sources again now (seconds). With ?full=true also the road network and the
    place names from Overpass, which takes about 2 minutes: too long for a serverless host."""
    e = rebuild(refresh=True, only=None if full and not C.ON_VERCEL else HOURLY)
    return {"ok": True, "provenance": e.prov, "issue_time": e.times[e.i0]}


# The landing page (index.html), the live map (app.html) and their assets. Mounted last, so /api/* wins.
app.mount("/", StaticFiles(directory=C.FRONTEND_DIR, html=True), name="site")
