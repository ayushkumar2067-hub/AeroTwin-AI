"""AeroTwin engine: regression kriging nowcast + 48 h forecast with backtested uncertainty.

log PM2.5(x,t) = log CAMS(x,t) + b0 + b1*road(x) + delta(hour) + r(x,t)
  * b0, b1   : station-calibrated trend (OLS)
  * delta    : diurnal bias CAMS misses (shrunk hour-of-IST means)
  * r(x,t)   : GP-kriged local residual (spatial.py); in the forecast it decays as exp(-h/tau)
"""
from datetime import datetime, timedelta

import numpy as np

from . import config as C
from .grid import Grid, cams_interpolator
from .spatial import GPModel, wind_unit
from . import stations as ST

HORIZON_BUCKETS = [(1, 6), (7, 12), (13, 24), (25, 48)]


def ist_hour(t):
    return int((int(t[11:13]) + 5.5) % 24)  # floor of IST hour (IST = UTC+5:30)


def to_ist_label(t):
    dt = datetime.strptime(t, "%Y-%m-%dT%H:%M") + timedelta(hours=5, minutes=30)
    return dt.strftime("%a %d %b, %H:%M IST")


class Engine:
    def __init__(self, raw, provenance):
        self.prov = provenance
        g = self.grid = Grid()
        g.add_roads(raw["osm"]["roads"])
        g.add_facilities(raw["osm"]["facilities"])
        self.times, cams_at = cams_interpolator(raw["cams"]["points"], "pm2_5")
        self._regional(raw["cams"]["points"])
        self.cams_grid = cams_at(g.lat, g.lon)                       # (N, T)
        self._align_weather(raw["weather"])
        st = self.st = ST.build(raw, g, cams_at, self.times, (provenance.get("cams") or {}).get("retrieved_at"))
        self.cams_st = cams_at(st["lat"], st["lon"])                 # (S, T)
        self.i0 = st["i0"]
        self.hist = slice(max(0, self.i0 - C.PAST_DAYS * 24 + 1), self.i0 + 1)
        self.ist_hours = np.array([ist_hour(t) for t in self.times])

        self.beta, self.delta = self.fit_trend(self.i0)
        self.resid = self.residuals(self.beta, self.delta)           # (S, T) NaN where missing
        self.gp = GPModel().fit([self._slice(t) for t in range(self.i0 - 23, self.i0 + 1)])
        self.tau = self.fit_tau()
        self.backtest = self.run_backtest()
        self.sd_h = self._sd_by_horizon()
        self.build_frames()
        self.nearest_station_km = g.nearest_km(st["xy"])
        self._places((raw.get("places") or {}).get("places") or [])

    # ------------------------------------------------------------ inputs
    def _align_weather(self, wx):
        idx = {t: i for i, t in enumerate(wx["time"])}
        def col(k):
            v = wx.get(k) or []
            return np.array([v[idx[t]] if t in idx and idx[t] < len(v) and v[idx[t]] is not None else np.nan
                             for t in self.times], dtype=float)
        self.wind_speed = col("wind_speed_10m")
        self.wind_dir = col("wind_direction_10m")
        self.temp = col("temperature_2m")
        self.rh = col("relative_humidity_2m")
        self.rain = col("precipitation")

    def _regional(self, points):
        """City average of each CAMS pollutant at every hour, for India's multi-pollutant AQI.
        Gases are regional (about 45 km): fine for a city AQI, not for street detail."""
        keys = {"pm10": "pm10", "no2": "nitrogen_dioxide", "o3": "ozone", "co": "carbon_monoxide", "so2": "sulphur_dioxide"}
        self.regional = {}
        for pol, k in keys.items():
            if not all(p.get(k) for p in points):
                continue  # the offline snapshot has PM only
            a = np.array([[np.nan if v is None else v for v in p[k]] for p in points], dtype=float)
            s = np.nanmean(a, 0)
            ok = ~np.isnan(s)
            if ok.sum() < 24:
                continue
            s = np.interp(np.arange(len(s)), np.flatnonzero(ok), s[ok])
            self.regional[pol] = s / 1000.0 if pol == "co" else s  # CO: ug/m3 -> mg/m3

    def aqi_at(self, k, pm25_series):
        """India's AQI at map hour k: PM2.5 from this model (24 h average up to k), the other pollutants
        from CAMS (24 h or 8 h averages, as CPCB sets)."""
        from . import alerts as AL
        t = self.frame_t[k]
        subs, conc = {}, {}
        p = float(np.mean(pm25_series[max(0, k - 23):k + 1]))
        subs["pm25"], conc["pm25"] = AL.subindex("pm25", p), round(p, 1)
        for pol, s in self.regional.items():
            h = AL.AVG_H[pol]
            v = float(np.mean(s[max(0, t - h + 1):t + 1]))
            subs[pol], conc[pol] = AL.subindex(pol, v), round(v, 2 if pol == "co" else 1)
        out = AL.aqi(subs)
        out["conc"] = conc
        return out

    # ------------------------------------------------------------ place names
    BIG = {"suburb", "quarter", "town", "village"}

    def _places(self, places):
        """Name every square after the OpenStreetMap places around it."""
        self.places = places
        if places:
            px, py = C.to_km(np.array([p["lat"] for p in places]), np.array([p["lon"] for p in places]))
            self._pxy = np.column_stack([px, py])
            self._pbig = np.array([p["kind"] in self.BIG for p in places])
        named = [f for f in self.grid.fac_list if f.get("name") and not f["name"].startswith("Unnamed")]
        self._named = named
        if named:
            fx, fy = C.to_km(np.array([f["lat"] for f in named]), np.array([f["lon"] for f in named]))
            self._fxy = np.column_stack([fx, fy])
        self.cell_where = [self.where(float(la), float(lo)) for la, lo in zip(self.grid.lat, self.grid.lon)]

    def where(self, lat, lon):
        """A place people know for a point: its neighbourhood and wider area, and the nearest named
        school, hospital or clinic as a landmark."""
        x, y = C.to_km(lat, lon)
        out = {"label": "Bengaluru", "neighbourhood": None, "area": None, "area_km": None, "landmark": None,
               "lat": round(lat, 5), "lon": round(lon, 5)}
        if self.places:
            d = np.hypot(self._pxy[:, 0] - x, self._pxy[:, 1] - y)
            small = np.where(~self._pbig, d, np.inf)
            big = np.where(self._pbig, d, np.inf)
            nb = int(np.argmin(small)) if np.isfinite(small).any() else None
            ar = int(np.argmin(big)) if np.isfinite(big).any() else None
            nbn = self.places[nb]["name"] if nb is not None and small[nb] <= 1.0 else None
            arn = self.places[ar]["name"] if ar is not None and big[ar] <= 3.5 else None
            if nbn and arn and nbn != arn:
                out["label"] = f"{nbn}, {arn}"
            elif nbn or arn:
                out["label"] = nbn or arn
            else:
                j = int(np.argmin(d))
                out["label"] = f"near {self.places[j]['name']}"
            out.update(neighbourhood=nbn, area=arn, area_km=round(float(big[ar]), 1) if ar is not None else None)
        if self._named:
            d = np.hypot(self._fxy[:, 0] - x, self._fxy[:, 1] - y)
            j = int(np.argmin(d))
            if d[j] <= 1.5:
                out["landmark"] = {"name": self._named[j]["name"], "kind": self._named[j]["kind"], "km": round(float(d[j]), 1)}
        return out

    def wind(self, t):
        sp, d = self.wind_speed[t], self.wind_dir[t]
        if np.isnan(sp) or np.isnan(d):
            return None
        return wind_unit(d, sp)

    # ------------------------------------------------------------ trend
    def fit_trend(self, upto, exclude=None):
        st = self.st
        lo = max(0, upto - C.PAST_DAYS * 24 + 1)
        S = np.arange(len(st["names"]))
        if exclude is not None:
            S = S[S != exclude]
        obs = st["obs"][S, lo:upto + 1]
        y = np.log(obs) - np.log(self.cams_st[S, lo:upto + 1])
        road = np.repeat(st["road"][S][:, None], obs.shape[1], 1)
        hrs = np.repeat(self.ist_hours[None, lo:upto + 1], len(S), 0)
        ok = ~np.isnan(y)
        X = np.column_stack([np.ones(ok.sum()), road[ok]])
        beta, *_ = np.linalg.lstsq(X, y[ok], rcond=None)
        e = y[ok] - X @ beta
        delta = np.zeros(24)
        for h in range(24):
            m = hrs[ok] == h
            if m.any():
                delta[h] = e[m].sum() / (m.sum() + 20.0)   # shrink toward 0
        return beta, delta

    def trend_log(self, road, t, beta=None, delta=None):
        beta = self.beta if beta is None else beta
        delta = self.delta if delta is None else delta
        return beta[0] + beta[1] * road + delta[self.ist_hours[t]]

    def residuals(self, beta, delta):
        st = self.st
        tr = beta[0] + beta[1] * st["road"][:, None] + delta[self.ist_hours][None, :]
        return np.log(st["obs"]) - np.log(self.cams_st) - tr

    def _slice(self, t, resid=None, exclude=None):
        r = (self.resid if resid is None else resid)[:, t]
        ok = ~np.isnan(r)
        if exclude is not None:
            ok[exclude] = False
        return self.st["xy"][ok], r[ok], self.wind(t)

    # ------------------------------------------------------------ temporal
    def fit_tau(self):
        R = self.resid[:, self.hist]
        lags = np.arange(1, 25)
        ac = []
        for k in lags:
            a, b = R[:, :-k].ravel(), R[:, k:].ravel()
            ok = ~np.isnan(a) & ~np.isnan(b)
            ac.append(np.corrcoef(a[ok], b[ok])[0, 1] if ok.sum() > 10 else np.nan)
        ac = np.array(ac)
        self.autocorr = [None if np.isnan(v) else round(float(v), 3) for v in ac]
        cands = np.arange(1, 97)
        ok = ~np.isnan(ac)
        sse = [((ac[ok] - np.exp(-lags[ok] / tau)) ** 2).sum() for tau in cands]
        return float(cands[int(np.argmin(sse))])

    def rho(self, h):
        return np.exp(-h / self.tau)

    def run_backtest(self):
        """Issue forecasts at past hours using only data up to issue time; score at stations."""
        st = self.st
        S = len(st["names"])
        start = self.hist.start + 24
        errs = {k: {"aerotwin": [], "persistence": [], "cams": []} for k in range(1, 49)}
        logerr = {k: [] for k in range(1, 49)}
        for tb in range(start, self.i0, 6):
            beta, delta = self.fit_trend(tb)
            res = self.residuals(beta, delta)
            xy, r, wind = self._slice(tb, res)
            if len(r) < 4:
                continue
            m_now, _ = self.gp.predict(xy, r, wind, st["xy"])
            r_now = np.where(np.isnan(res[:, tb]), m_now, res[:, tb])
            for h in range(1, 49):
                t = tb + h
                if t > self.i0:
                    break
                for s in range(S):
                    o = st["obs"][s, t]
                    if np.isnan(o):
                        continue
                    pred = np.exp(np.log(self.cams_st[s, t]) + beta[0] + beta[1] * st["road"][s]
                                  + delta[self.ist_hours[t]] + self.rho(h) * r_now[s])
                    p_obs = st["obs"][s, tb]
                    errs[h]["aerotwin"].append(pred - o)
                    errs[h]["cams"].append(self.cams_st[s, t] - o)
                    if not np.isnan(p_obs):
                        errs[h]["persistence"].append(p_obs - o)
                    logerr[h].append(np.log(pred) - np.log(o))
        self._bt_logerr = logerr
        table = []
        for a, b in HORIZON_BUCKETS:
            row = {"horizon": f"{a}-{b} h"}
            for m in ("aerotwin", "persistence", "cams"):
                e = np.concatenate([np.array(errs[h][m]) for h in range(a, b + 1)] or [np.array([])])
                row[m + "_mae"] = round(float(np.abs(e).mean()), 2) if len(e) else None
                row["n"] = int(len(e)) if m == "aerotwin" else row.get("n")
            table.append(row)
        return table

    def _sd_by_horizon(self):
        """Empirical forecast log-error SD per horizon (smoothed, monotone non-decreasing)."""
        sd = np.full(49, np.nan)
        for h in range(1, 49):
            e = np.array(self._bt_logerr[h])
            if len(e) >= 15:
                sd[h] = np.sqrt((e ** 2).mean())
        known = np.flatnonzero(~np.isnan(sd))
        if len(known) == 0:
            sd[1:] = np.sqrt(self.gp.sigma2 * (1 + self.gp.eta)) * np.sqrt(1 + np.arange(1, 49) / 12)
            self.sd_source = "heuristic (insufficient backtest data)"
        else:
            sd = np.interp(np.arange(49), known, sd[known])
            self.sd_source = "empirical backtest RMSE (log space)"
        sd[0] = 0.0
        return np.maximum.accumulate(sd)

    # ------------------------------------------------------------ frames
    def build_frames(self):
        g, st = self.grid, self.st
        f_idx = list(range(self.i0 - C.NOWCAST_HOURS + 1, min(self.i0 + C.FORECAST_HOURS, len(self.times) - 1) + 1))
        F, N = len(f_idx), g.n
        self.frame_t = f_idx
        self.f_med = np.zeros((F, N))
        self.f_sd = np.zeros((F, N))
        self.f_res = np.zeros((F, N))
        self.f_evid = np.zeros((F, N))   # share of local variance explained by stations (0..1)
        self.frame_kind = []
        xy0, r0, w0 = self._slice(self.i0)
        self.gp_mean0, self.gp_var0 = self.gp.predict(xy0, r0, w0, g.xy)
        for k, t in enumerate(f_idx):
            base = np.log(self.cams_grid[:, t]) + self.trend_log(g.road, t)
            if t <= self.i0:
                xy, r, w = self._slice(t)
                if len(r) >= 3:
                    m, v = self.gp.predict(xy, r, w, g.xy)
                else:
                    m, v = np.zeros(N), np.full(N, self.gp.sigma2)
                ev = 1.0 - v / self.gp.sigma2
                kind = "estimate"
            else:
                h = t - self.i0
                rh = self.rho(h)
                m = rh * self.gp_mean0
                v = self.sd_h[h] ** 2 + rh ** 2 * self.gp_var0
                ev = (1.0 - self.gp_var0 / self.gp.sigma2) * rh ** 2   # local evidence fades with lead time
                kind = "forecast"
            self.f_med[k] = np.exp(base + m)
            self.f_sd[k] = np.sqrt(v)
            self.f_res[k] = m
            self.f_evid[k] = np.clip(ev, 0, 1)
            self.frame_kind.append(kind)
        z = C.INTERVAL_Z
        self.f_lo = self.f_med * np.exp(-z * self.f_sd)
        self.f_hi = self.f_med * np.exp(z * self.f_sd)
        self.k0 = f_idx.index(self.i0)

    @staticmethod
    def confidence(evid):
        """Local-evidence class: how much of the estimate is backed by nearby measurements."""
        return np.where(evid >= 0.6, "high", np.where(evid >= 0.25, "medium", "low"))

    def drivers(self, cell, k):
        """Multiplicative decomposition -> additive ug/m3 contributions (indicators, not sources)."""
        t = self.frame_t[k]
        bg = float(self.cams_grid[cell, t])
        calib = bg * (np.exp(self.beta[0] + self.delta[self.ist_hours[t]]) - 1)
        after_calib = bg + calib
        road = after_calib * (np.exp(self.beta[1] * self.grid.road[cell]) - 1)
        local = float(self.f_med[k, cell]) - after_calib - road
        return {"regional_background": round(bg, 1), "station_calibration": round(float(calib), 1),
                "road_proximity": round(float(road), 1), "local_unexplained": round(float(local), 1)}

    def time_labels(self):
        return [{"utc": self.times[t], "ist": to_ist_label(self.times[t]), "kind": kd,
                 "offset_h": t - self.i0} for t, kd in zip(self.frame_t, self.frame_kind)]
