"""Ground-station observations: REAL (OpenAQ v3) when an API key is configured, otherwise a
clearly labelled SIMULATION built on the real CAMS field and real OSM road density.

The simulation uses known 'true' parameters so the model card can show whether the model
recovers them. That is a test of the pipeline, not evidence of real-world accuracy.
"""
from datetime import datetime, timezone

import numpy as np

from . import config as C
from .spatial import GPModel

SIM_TRUTH = {"calibration_b0": 0.15, "road_effect_b1": 0.55, "local_field_sd": 0.18,
             "local_field_length_km": 6.0, "ar1_phi": 0.92, "ar1_innovation_sd": 0.08,
             "sensor_noise_sd": 0.05, "missing_rate": 0.03, "seed": 2026}


def now_index(times, ref_iso=None):
    """Index of the issue hour. Anchored to when the data was retrieved (not the wall clock), so an
    offline snapshot replayed days later still has its full 48 h forecast."""
    now = datetime.now(timezone.utc)
    if ref_iso:
        now = min(now, datetime.fromisoformat(ref_iso))
    now = now.strftime("%Y-%m-%dT%H:00")
    idx = [i for i, t in enumerate(times) if t <= now]
    return idx[-1] if idx else len(times) // 2


def build(raw, grid, cams_at, times, ref_iso=None):
    i0 = now_index(times, ref_iso)
    real = (raw.get("openaq") or {}).get("stations") or []
    real = [s for s in real if s.get("lat") and grid.cell_of(s["lat"], s["lon"]) is not None]
    if len(real) >= 5:
        names = [s["name"] for s in real]
        lat = np.array([s["lat"] for s in real])
        lon = np.array([s["lon"] for s in real])
        obs = np.full((len(real), len(times)), np.nan)
        tindex = {t: i for i, t in enumerate(times)}
        for k, s in enumerate(real):
            for t, v in s["series"].items():
                if t in tindex and tindex[t] <= i0:
                    obs[k, tindex[t]] = v
        # issue time = last hour where at least half of stations reported
        have = (~np.isnan(obs)).sum(0)
        good = np.flatnonzero(have >= max(3, len(real) // 2))
        i0 = int(good[-1]) if len(good) else i0
        obs[:, i0 + 1:] = np.nan  # readings after the issue hour would let the model see the future
        sim, mode, providers = None, "measured", sorted({s["provider"] for s in real})
    else:
        names = [s[0] for s in C.CPCB_STATIONS]
        lat = np.array([s[1] for s in C.CPCB_STATIONS])
        lon = np.array([s[2] for s in C.CPCB_STATIONS])
        obs, sim = _simulate(grid, lat, lon, cams_at, times, i0)
        mode, providers = "simulated", ["Simulation on real CAMS + OSM inputs (approx. CPCB station locations)"]
    x, y = C.to_km(lat, lon)
    cells = [grid.cell_of(a, b) for a, b in zip(lat, lon)]
    return {"sim": sim, "names": names, "lat": lat, "lon": lon, "xy": np.column_stack([x, y]),
            "cell": np.array(cells), "road": grid.road[cells], "obs": obs, "i0": i0,
            "mode": mode, "providers": providers}


def _simulate(grid, lat, lon, cams_at, times, i0):
    T = SIM_TRUTH
    rng = np.random.default_rng(T["seed"])
    n = len(lat)
    x, y = C.to_km(lat, lon)
    xy = np.column_stack([x, y])
    cams = cams_at(lat, lon)  # (n, T)
    cells = [grid.cell_of(a, b) for a, b in zip(lat, lon)]
    road = grid.road[cells]
    g = GPModel(ell=T["local_field_length_km"], aniso=1.0)
    K = g.corr(xy, xy) * T["local_field_sd"] ** 2 + 1e-8 * np.eye(n)
    local = np.linalg.cholesky(K) @ rng.standard_normal(n)
    hours_ist = np.array([(int(t[11:13]) + 5.5) % 24 for t in times])
    diurnal = 0.10 * np.cos(2 * np.pi * (hours_ist - 8.5) / 24) + 0.06 * np.cos(4 * np.pi * (hours_ist - 9) / 24)
    ar = np.zeros((n, len(times)))
    for t in range(1, len(times)):
        ar[:, t] = T["ar1_phi"] * ar[:, t - 1] + rng.normal(0, T["ar1_innovation_sd"], n)
    noise = rng.normal(0, T["sensor_noise_sd"], (n, len(times)))
    logc = (np.log(cams) + T["calibration_b0"] + T["road_effect_b1"] * road[:, None] + local[:, None]
            + diurnal[None, :] + ar + noise)
    obs = np.exp(logc)
    obs[rng.random(obs.shape) < T["missing_rate"]] = np.nan
    obs[:, i0 + 1:] = np.nan  # no observations from the future
    # every ingredient of the recipe, kept so the app can show how each reading was made
    parts = {"cams": cams, "road": road, "local": local, "diurnal": diurnal, "drift": ar, "noise": noise}
    return np.round(obs, 1), parts


def recipe(sim, s, t):
    """How simulated reading (station s, hour t) was built, one ingredient at a time, in ug/m3.
    The steps add up to the reading before it was rounded."""
    T = SIM_TRUTH
    steps = [("regional", float(sim["cams"][s, t]))]
    mult = [("calibration", T["calibration_b0"]), ("road", T["road_effect_b1"] * float(sim["road"][s])),
            ("local", float(sim["local"][s])), ("time_of_day", float(sim["diurnal"][t])),
            ("drift", float(sim["drift"][s, t])), ("noise", float(sim["noise"][s, t]))]
    v = steps[0][1]
    for name, logm in mult:
        nv = v * float(np.exp(logm))
        steps.append((name, nv - v))
        v = nv
    return [{"step": k, "ug": round(x, 2)} for k, x in steps], round(v, 2)
