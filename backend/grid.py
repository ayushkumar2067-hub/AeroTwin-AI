"""1 km analysis grid, geographic features and regional-background interpolation."""
import numpy as np

from . import config as C

ROAD_WEIGHT = {"motorway": 1.0, "trunk": 1.0, "primary": 0.8, "secondary": 0.5,
               "motorway_link": 0.6, "trunk_link": 0.6, "primary_link": 0.5}


class Grid:
    def __init__(self):
        s, w, n, e = C.BBOX
        self.dlat = C.CELL_KM / C.KM_PER_DEG_LAT
        self.dlon = C.CELL_KM / C.KM_PER_DEG_LON
        self.lats = np.arange(s + self.dlat / 2, n, self.dlat)
        self.lons = np.arange(w + self.dlon / 2, e, self.dlon)
        self.ny, self.nx = len(self.lats), len(self.lons)
        LA, LO = np.meshgrid(self.lats, self.lons, indexing="ij")
        self.lat = LA.ravel()
        self.lon = LO.ravel()
        x, y = C.to_km(self.lat, self.lon)
        self.xy = np.column_stack([x, y])
        self.n = len(self.lat)
        self.road_km = np.zeros(self.n)
        self.facilities = [[] for _ in range(self.n)]

    def cell_of(self, lat, lon):
        s, w, _, _ = C.BBOX
        i = int((lat - s) / self.dlat)
        j = int((lon - w) / self.dlon)
        if 0 <= i < self.ny and 0 <= j < self.nx:
            return i * self.nx + j
        return None

    # ------------------------------------------------------------ features
    def add_roads(self, roads):
        for r in roads:
            wgt = ROAD_WEIGHT.get(r["cls"], 0.4)
            pts = np.array(r["coords"])
            for (la1, lo1), (la2, lo2) in zip(pts[:-1], pts[1:]):
                x1, y1 = C.to_km(la1, lo1)
                x2, y2 = C.to_km(la2, lo2)
                seg = float(np.hypot(x2 - x1, y2 - y1))
                k = self.cell_of((la1 + la2) / 2, (lo1 + lo2) / 2)
                if k is not None:
                    self.road_km[k] += wgt * seg
        # Normalised road-density index in [0,1] (log-compressed so one flyover doesn't dominate)
        self.road = np.log1p(self.road_km) / max(np.log1p(self.road_km).max(), 1e-9)

    def add_facilities(self, facs):
        self.fac_list = []
        for f in facs:
            k = self.cell_of(f["lat"], f["lon"])
            if k is not None:
                f = dict(f, cell=k)
                self.fac_list.append(f)
                self.facilities[k].append(len(self.fac_list) - 1)
        self.fac_count = np.array([len(v) for v in self.facilities], dtype=float)
        # Vulnerability weight: hospitals count double (patients are more sensitive)
        self.vuln = np.zeros(self.n)
        for f in self.fac_list:
            self.vuln[f["cell"]] += 2.0 if f["kind"] in ("hospital", "clinic") else 1.0

    def nearest_km(self, xy_pts):
        d = np.hypot(self.xy[:, None, 0] - xy_pts[None, :, 0], self.xy[:, None, 1] - xy_pts[None, :, 1])
        return d.min(axis=1)


def cams_interpolator(cams_points, key="pm2_5"):
    """Return (times[list[str]], fn(lat, lon) -> array[T]) using bilinear interpolation on the
    3x3 CAMS lattice. CAMS is ~45 km, so this mostly yields a smooth regional background."""
    times = cams_points[0]["time"]
    lats = sorted({p["lat"] for p in cams_points})
    lons = sorted({p["lon"] for p in cams_points})
    cube = np.full((len(lats), len(lons), len(times)), np.nan)
    for p in cams_points:
        v = np.array([np.nan if x is None else x for x in p[key]], dtype=float)
        cube[lats.index(p["lat"]), lons.index(p["lon"])] = v
    # fill gaps along time (forward / backward)
    for i in range(len(lats)):
        for j in range(len(lons)):
            s = cube[i, j]
            ok = ~np.isnan(s)
            if ok.any():
                cube[i, j] = np.interp(np.arange(len(s)), np.flatnonzero(ok), s[ok])
    lats, lons = np.array(lats), np.array(lons)

    def at(lat, lon):
        lat = np.atleast_1d(lat)
        lon = np.atleast_1d(lon)
        i = np.clip(np.searchsorted(lats, lat) - 1, 0, len(lats) - 2)
        j = np.clip(np.searchsorted(lons, lon) - 1, 0, len(lons) - 2)
        ty = np.clip((lat - lats[i]) / (lats[i + 1] - lats[i]), 0, 1)[:, None]
        tx = np.clip((lon - lons[j]) / (lons[j + 1] - lons[j]), 0, 1)[:, None]
        v = (cube[i, j] * (1 - ty) * (1 - tx) + cube[i + 1, j] * ty * (1 - tx)
             + cube[i, j + 1] * (1 - ty) * tx + cube[i + 1, j + 1] * ty * tx)
        return np.maximum(v, 1.0)  # (N, T); floor avoids log(0)

    return times, at
