"""Print every number the README quotes, computed from the committed offline snapshot (data/demo).

    python -m backend.report

It ignores the local cache and the internet, so anyone gets the same figures from the same files.
The live site moves on every hour, so its numbers differ from these; this run is the reference.
"""
import os
import tempfile

# Read data/demo only: point the cache at an empty folder before the config is imported.
os.environ["AEROTWIN_CACHE_DIR"] = tempfile.mkdtemp(prefix="aerotwin-report-")
os.environ["AEROTWIN_LIVE"] = "0"

import numpy as np  # noqa: E402

from . import alerts as AL  # noqa: E402
from . import config as C  # noqa: E402
from . import optimizer, sources, validation  # noqa: E402
from .engine import Engine, to_ist_label  # noqa: E402
from .stations import SIM_TRUTH  # noqa: E402


def pct(x):
    return f"{x * 100:.1f}%"


def main():
    raw, prov = sources.load_all(refresh=False, log=lambda *_: None)
    E = Engine(raw, prov)
    g, st, k0 = E.grid, E.st, E.k0
    out = []
    p = out.append

    p("## Snapshot")
    for name, v in prov.items():
        p(f"- {name}: {v['source']}, retrieved {v['retrieved_at']} ({v['status']})")
    p(f"- Issue hour: {E.times[E.i0]} UTC = {to_ist_label(E.times[E.i0])}")
    p(f"- Map hours: {len(E.frame_t)} ({C.NOWCAST_HOURS} estimated up to now, {len(E.frame_t) - C.NOWCAST_HOURS} forecast)")

    p("\n## Grid and coverage")
    s, w, n, e = C.BBOX
    p(f"- Study area: lat {s}–{n}, lon {w}–{e}; {g.n} squares of {C.CELL_KM} km, so {g.n * C.CELL_KM ** 2:.0f} km²")
    p(f"- Stations: {len(st['names'])} ({st['mode']})")
    p(f"- Schools, hospitals and clinics mapped (OSM): {len(g.fac_list)}")
    ev = E.f_evid[k0]
    p(f"- Squares with little station evidence (< 25% of local variance explained): {(ev < 0.25).sum()} of {g.n} = {pct((ev < 0.25).mean())}")
    d = E.nearest_station_km
    p(f"- Distance to the nearest station: median {np.median(d):.1f} km; {pct((d > 2).mean())} of squares are over 2 km away")
    cams_km = 0.4 * C.KM_PER_DEG_LAT
    p(f"- CAMS global grid 0.4° = {cams_km:.0f} km north–south, {0.4 * C.KM_PER_DEG_LON:.0f} km east–west here; "
      f"one CAMS cell spans about {cams_km * 0.4 * C.KM_PER_DEG_LON:.0f} of our 1 km squares")

    p("\n## Fitted model")
    b0, b1 = float(E.beta[0]), float(E.beta[1])
    p(f"- b0 = {b0:.3f}: stations read {pct(np.exp(b0) - 1)} above CAMS (true {SIM_TRUTH['calibration_b0']}: {pct(np.exp(SIM_TRUTH['calibration_b0']) - 1)})")
    p(f"- b1 = {b1:.3f}: the busiest square adds {pct(np.exp(b1) - 1)} (true {SIM_TRUTH['road_effect_b1']}: {pct(np.exp(SIM_TRUTH['road_effect_b1']) - 1)})")
    if st["sim"] is not None:  # why the road effect comes out lower than the answer key
        loc = st["sim"]["local"]
        slope = float(np.polyfit(st["road"], loc, 1)[0])
        p(f"- Simulated neighbourhood pattern vs road index at the {len(loc)} stations: correlation "
          f"{np.corrcoef(loc, st['road'])[0, 1]:.2f}, slope {slope:.3f}; so the data itself shows a road effect "
          f"of {SIM_TRUTH['road_effect_b1']} {slope:+.3f} = {SIM_TRUTH['road_effect_b1'] + slope:.3f}")
    p(f"- Residual decay tau = {E.tau:.1f} h")
    gp = E.gp.params()
    p(f"- GP: {gp['kernel']}, length scale {gp['length_scale_km']} km (candidates {min(E.gp.ELLS)}–{max(E.gp.ELLS)} km), "
      f"along-wind stretch {gp['along_wind_stretch']} (candidates {', '.join(map(str, E.gp.ANISO))}), "
      f"nugget ratio {gp['nugget_ratio']}, {gp['selected_by']}")
    p(f"- Forecast spread source: {E.sd_source}")

    p("\n## Hide-a-station test (leave-one-station-out, last 24 h)")
    lo = validation.loso(E)
    p(f"- Predictions: {lo['n_predictions']}")
    for m, v in lo["models"].items():
        p(f"- {m}: MAE {v['mae']}, RMSE {v['rmse']}, bias {v['bias']} µg/m³")
    p(f"- 90% interval coverage: {lo['interval_coverage_90']}%")

    p("\n## Forecast backtest (MAE, µg/m³)")
    p("| Lead time | AeroTwin | Persistence | CAMS alone | n |")
    p("|---|---|---|---|---|")
    for r in E.backtest:
        p(f"| {r['horizon']} | {r['aerotwin_mae']} | {r['persistence_mae']} | {r['cams_mae']} | {r['n']} |")

    p("\n## Sensor planner (3 sensors, default weights)")
    pl = optimizer.plan(E, 3)
    p(f"- Exposure-weighted uncertainty removed: plan {pl['ewu_reduction_pct']}%, most-polluted rule {pl['naive_reduction_pct']}% "
      f"(ratio {pl['ewu_reduction_pct'] / max(pl['naive_reduction_pct'], 1e-9):.1f}×)")
    p(f"- With 15 sensors: plan {pl['curve']['plan'][-1]}%, most-polluted rule {pl['curve']['naive'][-1]}%")
    sm = pl["summary"]
    p(f"- Low-evidence squares: {sm['low_evidence_before']} before, {sm['low_evidence_after']} after")
    p(f"- Cost at the assumed ₹{C.SENSOR_UNIT_COST_INR:,} a sensor: ₹{pl['cost_inr']:,}")

    p("\n## Warnings and AQI at the issue hour")
    a = AL.build_alerts(E)
    p(f"- Alerts: {a['counts']}")
    ep = a["episode"]
    p(f"- City episode: {ep['start'] + ' to ' + ep['end'] if ep else 'none in the next 48 h'}")
    q = E.aqi_at(k0, E.f_med.mean(1))
    p(f"- City AQI: {q['aqi']} ({q['category']}), set by {q['main']}; complete = {q['complete']}")
    p(f"- Sub-indices: {q['sub']}")
    p(f"- Concentrations: {q['conc']}")
    cm = E.f_med.mean(1)
    kp = int(np.argmax(cm[k0 + 1:])) + k0 + 1
    p(f"- City mean PM2.5 now {cm[k0]:.1f}; forecast peak {cm[kp]:.1f} at {to_ist_label(E.times[E.frame_t[kp]])}")

    import sys
    sys.stdout.reconfigure(encoding="utf-8")  # µg/m³ and ₹ on a Windows console
    print("\n".join(out))


if __name__ == "__main__":
    main()
