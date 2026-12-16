"""Sensor planner: where should the next K monitors go?

Objective (exposure-weighted uncertainty, EWU):  sum_j  w_j * Var_j
    w_j = (1 + vuln_emphasis * vulnerable_weight_j) * (forecast_PM25_j / threshold) ** pollution_emphasis
Adding a sensor at k reduces every cell's posterior variance by Cov_jk^2 / (Var_k + noise).
Greedy selection is the standard near-optimal strategy for this kind of
(submodular-like) variance-reduction objective. Compared against a naive 'put it where
pollution is highest' rule.
"""
import numpy as np

from . import config as C


def _greedy(cov, w, noise, K, min_sep_km, xy, fixed=None):
    """Add K sensors one at a time; returns (sites, share of the starting risk each removed, final cov)."""
    cov = cov.copy()
    chosen, gains = [], []
    total0 = float((w * np.diag(cov)).sum())
    for _ in range(K):
        if fixed is not None:
            k = fixed[len(chosen)]
        else:
            gain = (w[:, None] * cov ** 2).sum(0) / (np.diag(cov) + noise)
            if chosen:
                sep = np.min(np.hypot(xy[:, None, 0] - xy[None, chosen, 0],
                                      xy[:, None, 1] - xy[None, chosen, 1]), axis=1)
                gain[sep < min_sep_km] = -1
            k = int(np.argmax(gain))
        before = float((w * np.diag(cov)).sum())
        ck = cov[:, k].copy()
        cov -= np.outer(ck, ck) / (cov[k, k] + noise)
        after = float((w * np.diag(cov)).sum())
        chosen.append(k)
        gains.append((before - after) / total0)
    return chosen, gains, cov


def plan(E, K=3, vuln_emphasis=1.0, pollution_emphasis=1.0, min_sep_km=2.0):
    g, gp = E.grid, E.gp
    K = int(max(1, min(K, 15)))
    xy0, r0, w0 = E._slice(E.i0)
    _, var, cov = gp.predict(xy0, r0, w0, g.xy, full_cov=True)
    fut = [k for k, kd in enumerate(E.frame_kind) if kd == "forecast"][:24]
    c24 = E.f_med[fut].mean(0)
    w = (1.0 + vuln_emphasis * g.vuln) * (c24 / C.PM25_THRESHOLD) ** pollution_emphasis
    noise = gp.sigma2 * gp.eta

    chosen, gains, cov_after = _greedy(cov, w, noise, K, min_sep_km, g.xy)
    # naive baseline: highest forecast concentration cells, same separation rule
    KMAX = 15  # the curve always runs to the most sensors the planner offers
    naive = []
    for c in np.argsort(-c24):
        if all(np.hypot(*(g.xy[c] - g.xy[o])) >= min_sep_km for o in naive):
            naive.append(int(c))
        if len(naive) == KMAX:
            break
    _, naive_all, _ = _greedy(cov, w, noise, KMAX, min_sep_km, g.xy, fixed=naive)
    naive, naive_gains = naive[:K], naive_all[:K]
    # greedy is sequential, so the first K of a 15-sensor run are this plan: one run gives the whole curve
    _, gains_all, _ = _greedy(cov, w, noise, KMAX, min_sep_km, g.xy) if KMAX > K else (None, gains, None)

    sites = []
    for rank, (c, gn) in enumerate(zip(chosen, gains), 1):
        near = [f for f in g.fac_list
                if np.hypot(*(np.array(C.to_km(f["lat"], f["lon"])) - g.xy[c])) <= 1.5]
        n_sch = sum(f["kind"] in ("school", "kindergarten") for f in near)
        n_hos = len(near) - n_sch
        sites.append({"rank": rank, "cell": c, "lat": float(g.lat[c]), "lon": float(g.lon[c]),
                      "gain_pct": round(gn * 100, 1), "schools_1_5km": n_sch, "health_1_5km": n_hos,
                      "nearest_station_km": round(float(E.nearest_station_km[c]), 1),
                      "pm25_24h": round(float(c24[c]), 1), "where": E.cell_where[c]})
    sd_before = np.sqrt(np.maximum(var, 1e-9))
    sd_after = np.sqrt(np.maximum(np.diag(cov_after), 1e-9))
    # the same "little station evidence" line the map uses (local evidence under 25 %)
    low_before = (1.0 - var / gp.sigma2) < 0.25
    low_after = (1.0 - np.diag(cov_after) / gp.sigma2) < 0.25
    gained = low_before & ~low_after
    return {
        "K": K, "sites": sites,
        "ewu_reduction_pct": round(sum(gains) * 100, 1),
        "naive_reduction_pct": round(sum(naive_gains) * 100, 1),
        "naive_sites": [{"lat": float(g.lat[c]), "lon": float(g.lon[c]), "pm25_24h": round(float(c24[c]), 1),
                         "nearest_station_km": round(float(E.nearest_station_km[c]), 1),
                         "where": E.cell_where[c], "cell": int(c)} for c in naive],
        # risk removed (%) with 1, 2, ... sensors, for this plan and for the most-polluted rule
        "curve": {"plan": np.round(np.cumsum(gains_all) * 100, 1).tolist(),
                  "naive": np.round(np.cumsum(naive_all) * 100, 1).tolist()},
        "summary": {"low_evidence_before": int(low_before.sum()), "low_evidence_after": int(low_after.sum()),
                    "facilities_gaining_evidence": int(g.fac_count[gained].sum()),
                    "mean_station_km_sites": round(float(np.mean([E.nearest_station_km[c] for c in chosen])), 1),
                    "mean_station_km_naive": round(float(np.mean([E.nearest_station_km[c] for c in naive])), 1)},
        "cost_inr": K * C.SENSOR_UNIT_COST_INR, "unit_cost_assumption_inr": C.SENSOR_UNIT_COST_INR,
        "sd_ratio_after": np.round(sd_after / sd_before, 3).tolist(),
        "method": "Greedy exposure-weighted posterior-variance reduction (GP kriging covariance)",
    }
