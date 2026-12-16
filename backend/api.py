"""FastAPI service. Run:  python -m uvicorn backend.api:app --port 8000"""
import threading

import numpy as np
from fastapi import FastAPI, HTTPException
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import alerts as AL
from . import config as C
from . import optimizer, sources, validation
from .engine import Engine
from .stations import SIM_TRUTH

app = FastAPI(title="AeroTwin AI", version="0.2")
_lock = threading.Lock()
STATE = {}


def _r(a, d=1):
    return np.round(np.asarray(a, dtype=float), d).tolist()


def rebuild(refresh=False):
    raw, prov = sources.load_all(refresh=refresh)
    missing = [k for k in ("cams", "weather", "osm") if k not in raw]
    if missing:
        raise RuntimeError(f"Missing data sources with no cache: {missing}")
    E = Engine(raw, prov)
    with _lock:
        STATE.clear()
        STATE.update(E=E, alerts=AL.build_alerts(E), hotspots=AL.hotspots(E), loso=validation.loso(E))
    return E


@app.on_event("startup")
def _startup():
    rebuild(refresh=False)


def E():
    return STATE["E"]


@app.get("/api/meta")
def meta():
    e = E()
    st = e.st
    return {
        "data_mode": st["mode"], "providers": st["providers"], "provenance": e.prov,
        "bbox": C.BBOX, "cell_km": C.CELL_KM, "dlat": e.grid.dlat, "dlon": e.grid.dlon,
        "threshold": C.PM25_THRESHOLD, "issue_time": e.times[e.i0], "k0": e.k0,
        "times": e.time_labels(), "n_cells": e.grid.n, "n_stations": len(st["names"]),
        "n_facilities": len(e.grid.fac_list),
        "model": {"trend_b0": round(float(e.beta[0]), 3), "road_effect_b1": round(float(e.beta[1]), 3),
                  "residual_decay_tau_h": e.tau, "gp": e.gp.params(), "forecast_sd_source": e.sd_source},
        "weather_now": {"wind_ms": float(np.nan_to_num(e.wind_speed[e.i0])),
                        "wind_from_deg": float(np.nan_to_num(e.wind_dir[e.i0])),
                        "temp_c": float(np.nan_to_num(e.temp[e.i0])), "rh": float(np.nan_to_num(e.rh[e.i0]))},
    }


@app.get("/api/grid")
def grid():
    g = E().grid
    return {"lat": _r(g.lat, 5), "lon": _r(g.lon, 5), "road": _r(g.road, 2),
            "facilities": g.fac_count.astype(int).tolist(), "nearest_station_km": _r(E().nearest_station_km)}


@app.get("/api/frames")
def frames():
    e = E()
    return {"med": _r(e.f_med), "lo": _r(e.f_lo), "hi": _r(e.f_hi), "sd": _r(e.f_sd, 3),
            "evid": _r(e.f_evid, 2)}


@app.get("/api/stations")
def stations():
    e = E()
    st = e.st
    out = []
    for s, name in enumerate(st["names"]):
        ser = st["obs"][s, e.i0 - 23:e.i0 + 1]
        last = next((float(v) for v in ser[::-1] if not np.isnan(v)), None)
        out.append({"name": name, "lat": float(st["lat"][s]), "lon": float(st["lon"][s]),
                    "latest": last, "data_type": st["mode"],
                    "series24": [None if np.isnan(v) else float(v) for v in ser]})
    return out


@app.get("/api/cell/{cell}")
def cell(cell: int, k: int | None = None):
    e = E()
    g = e.grid
    if not 0 <= cell < g.n:
        raise HTTPException(404, "cell outside study area")
    k = e.k0 if k is None else max(0, min(k, len(e.frame_t) - 1))
    med = float(e.f_med[k, cell])
    roll = np.convolve(e.f_med[:, cell], np.ones(24) / 24, mode="valid")
    facs = [g.fac_list[i] for i in g.facilities[cell]]
    return {
        "cell": cell, "lat": float(g.lat[cell]), "lon": float(g.lon[cell]), "k": k,
        "kind": e.frame_kind[k], "pm25": round(med, 1), "lo": round(float(e.f_lo[k, cell]), 1),
        "hi": round(float(e.f_hi[k, cell]), 1), "sd_log": round(float(e.f_sd[k, cell]), 3),
        "confidence": str(e.confidence(np.array([e.f_evid[k, cell]]))[0]),
        "local_evidence_pct": round(float(e.f_evid[k, cell]) * 100),
        "subindex_hourly_indicative": AL.pm25_subindex(med), "category": AL.category(AL.pm25_subindex(med)),
        "subindex_rolling24_end": AL.pm25_subindex(roll[-1]),
        "drivers": e.drivers(cell, k), "road_index": round(float(g.road[cell]), 2),
        "nearest_station_km": round(float(e.nearest_station_km[cell]), 1),
        "facilities": [{"name": f["name"], "kind": f["kind"]} for f in facs[:12]], "facility_count": len(facs),
        "series": {"med": _r(e.f_med[:, cell]), "lo": _r(e.f_lo[:, cell]), "hi": _r(e.f_hi[:, cell])},
    }


@app.get("/api/alerts")
def alerts(limit: int = 60, tier: str | None = None):
    a = STATE["alerts"]
    rows = [x for x in a["alerts"] if tier is None or x["tier"] == tier.upper()]
    return {"episode": a["episode"], "counts": a["counts"], "alerts": rows[:limit]}


@app.get("/api/hotspots")
def hotspots():
    return STATE["hotspots"]


class PlanReq(BaseModel):
    k: int = Field(3, ge=1, le=10)
    vuln_emphasis: float = Field(1.0, ge=0, le=5)
    pollution_emphasis: float = Field(1.0, ge=0, le=3)


@app.post("/api/plan")
def plan(req: PlanReq):
    return optimizer.plan(E(), req.k, req.vuln_emphasis, req.pollution_emphasis)


@app.get("/api/validation")
def get_validation():
    e = E()
    out = {"loso": STATE["loso"], "backtest": e.backtest, "residual_autocorr": e.autocorr,
           "tau_h": e.tau, "forecast_sd_by_horizon": _r(e.sd_h, 3), "gp": e.gp.params(),
           "data_mode": e.st["mode"]}
    if e.st["mode"] == "simulated":
        out["simulation_recovery"] = {
            "road_effect_true": SIM_TRUTH["road_effect_b1"], "road_effect_estimated": round(float(e.beta[1]), 3),
            "calibration_true": SIM_TRUTH["calibration_b0"], "calibration_estimated": round(float(e.beta[0]), 3)}
    return out


@app.post("/api/refresh")
def refresh():
    e = rebuild(refresh=True)
    return {"ok": True, "provenance": e.prov, "issue_time": e.times[e.i0]}


# The landing page (index.html), the live map (app.html) and their assets. Mounted last, so /api/* wins.
app.mount("/", StaticFiles(directory=C.FRONTEND_DIR, html=True), name="site")
