"""Leave-one-station-out (LOSO) spatial validation against honest baselines.

For each station s and each of the last 24 hours: refit the trend without s, krige the
residual from the remaining stations, and predict s. GP hyperparameters are kept from the
full fit (stated limitation). Predictive intervals include the nugget (sensor noise).
"""
import numpy as np

from . import config as C
from .spatial import idw


def loso(E):
    st, gp = E.st, E.gp
    S = len(st["names"])
    hours = range(E.i0 - 23, E.i0 + 1)
    rec = {"aerotwin": [], "cams": [], "idw": []}
    covered, per_station = [], []
    z = C.INTERVAL_Z
    for s in range(S):
        beta, delta = E.fit_trend(E.i0, exclude=s)
        res = E.residuals(beta, delta)
        errs, trace = [], []
        for t in hours:
            o = st["obs"][s, t]
            if np.isnan(o):
                continue
            xy, r, wind = E._slice(t, res, exclude=s)
            if len(r) < 3:
                continue
            m, v = gp.predict(xy, r, wind, st["xy"][s:s + 1])
            mu = np.log(E.cams_st[s, t]) + beta[0] + beta[1] * st["road"][s] + delta[E.ist_hours[t]] + m[0]
            sd = np.sqrt(v[0] + gp.sigma2 * gp.eta)
            pred = np.exp(mu)
            others = [k for k in range(S) if k != s and not np.isnan(st["obs"][k, t])]
            p_idw = idw(st["xy"][others], st["obs"][others, t], st["xy"][s:s + 1])[0]
            rec["aerotwin"].append(pred - o)
            rec["cams"].append(E.cams_st[s, t] - o)
            rec["idw"].append(p_idw - o)
            covered.append(mu - z * sd <= np.log(o) <= mu + z * sd)
            errs.append(abs(pred - o))
            trace.append([int(t - E.i0), round(float(o), 1), round(float(pred), 1),
                          round(float(np.exp(mu - z * sd)), 1), round(float(np.exp(mu + z * sd)), 1),
                          round(float(p_idw), 1), round(float(E.cams_st[s, t]), 1)])
        per_station.append({"station": st["names"][s], "mae": round(float(np.mean(errs)), 2) if errs else None,
                            "n": len(errs),
                            # [hour offset, true reading, AeroTwin, 90% low, 90% high, distance-weighting, raw CAMS]
                            "trace": trace})

    def stats(e):
        e = np.array(e)
        return {"mae": round(float(np.abs(e).mean()), 2), "rmse": round(float(np.sqrt((e ** 2).mean())), 2),
                "bias": round(float(e.mean()), 2)}

    return {
        "method": "Leave-one-station-out, last 24 hours",
        "n_predictions": len(rec["aerotwin"]),
        "models": {"AeroTwin (trend + wind-aware GP)": stats(rec["aerotwin"]),
                   "Inverse distance weighting": stats(rec["idw"]),
                   "Raw CAMS regional": stats(rec["cams"])},
        "interval_coverage_90": round(float(np.mean(covered)) * 100, 1),
        "per_station": per_station,
    }
