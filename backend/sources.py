"""Data ingestion with caching and provenance.

Order of preference for each source: live API (when refreshing) -> data/raw cache -> data/demo snapshot.
Nothing is fabricated here; simulated station readings live in stations.py and are labelled.
"""
import json
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

from . import config as C

OPEN_METEO_AQ = "https://air-quality-api.open-meteo.com/v1/air-quality"
OPEN_METEO_WX = "https://api.open-meteo.com/v1/forecast"
OVERPASS_MIRRORS = ["https://overpass-api.de/api/interpreter",
                    "https://maps.mail.ru/osm/tools/overpass/api/interpreter"]
OPENAQ = "https://api.openaq.org/v3"


def _get(url, params=None, headers=None, data=None, timeout=90):
    if params:
        url = url + "?" + urllib.parse.urlencode(params)
    h = {"User-Agent": C.USER_AGENT, "Accept": "application/json"}
    h.update(headers or {})
    body = urllib.parse.urlencode(data).encode() if data else None
    req = urllib.request.Request(url, data=body, headers=h)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def _now_iso():
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


# ---------------------------------------------------------------- fetchers
GASES = ("nitrogen_dioxide", "ozone", "carbon_monoxide", "sulphur_dioxide")


def fetch_cams():
    """CAMS regional pollutants (Open-Meteo) on a 3x3 lattice over the study area, UTC hourly: PM2.5 and PM10,
    and the gases India's AQI also uses (NO2, O3, CO, SO2; all in ug/m3)."""
    s, w, n, e = C.BBOX
    lats = [s, (s + n) / 2, n]
    lons = [w, (w + e) / 2, e]
    pts = [(la, lo) for la in lats for lo in lons]
    res = _get(OPEN_METEO_AQ, {
        "latitude": ",".join(f"{p[0]:.4f}" for p in pts),
        "longitude": ",".join(f"{p[1]:.4f}" for p in pts),
        "hourly": "pm2_5,pm10," + ",".join(GASES),
        "past_days": C.PAST_DAYS, "forecast_days": 3, "timezone": "GMT",
    })
    if isinstance(res, dict):
        res = [res]
    return {"points": [{"lat": p[0], "lon": p[1], "time": r["hourly"]["time"],
                        "pm2_5": r["hourly"]["pm2_5"], "pm10": r["hourly"]["pm10"],
                        **{g: r["hourly"].get(g) for g in GASES}}
                       for p, r in zip(pts, res)]}


def fetch_weather():
    res = _get(OPEN_METEO_WX, {
        "latitude": f"{C.LAT0:.4f}", "longitude": f"{C.LON0:.4f}",
        "hourly": "wind_speed_10m,wind_direction_10m",  # wind steers the kriging; the rest went unused
        "wind_speed_unit": "ms", "past_days": C.PAST_DAYS, "forecast_days": 3, "timezone": "GMT",
    })
    return res["hourly"]


def _overpass(query):
    """Public Overpass servers are often busy (502/504/429): retry with backoff, then try a mirror."""
    import time
    last = None
    for attempt in range(3):
        for url in OVERPASS_MIRRORS:
            try:
                return _get(url, data={"data": query}, timeout=200)
            except Exception as ex:
                last = ex
        time.sleep(10 * (attempt + 1))
    raise last


def fetch_osm():
    s, w, n, e = C.BBOX
    bb = f"({s},{w},{n},{e})"
    roads_q = f"""[out:json][timeout:120];
way["highway"~"^(motorway|trunk|primary|secondary|motorway_link|trunk_link|primary_link)$"]{bb};
out geom;"""
    fac_q = f"""[out:json][timeout:120];
(node["amenity"~"^(school|kindergarten|hospital|clinic)$"]{bb};
 way["amenity"~"^(school|kindergarten|hospital|clinic)$"]{bb};);
out center tags;"""
    roads = _overpass(roads_q)
    fac = _overpass(fac_q)
    road_list = []
    for el in roads.get("elements", []):
        g = el.get("geometry")
        if g and len(g) > 1:
            road_list.append({"cls": el.get("tags", {}).get("highway", ""),
                              "coords": [[round(p["lat"], 5), round(p["lon"], 5)] for p in g]})
    fac_list = []
    for el in fac.get("elements", []):
        lat = el.get("lat") or (el.get("center") or {}).get("lat")
        lon = el.get("lon") or (el.get("center") or {}).get("lon")
        if lat is None:
            continue
        t = el.get("tags", {})
        kind = t.get("amenity")
        fac_list.append({"id": f"osm-{el['type'][0]}{el['id']}", "kind": kind,
                         "name": t.get("name") or t.get("name:en") or f"Unnamed {kind}",
                         "lat": round(lat, 5), "lon": round(lon, 5)})
    return {"roads": road_list, "facilities": fac_list}


def fetch_places():
    """Named places (suburbs, neighbourhoods, localities, villages) from OpenStreetMap, so every square can
    be called by the area people know. A little wider than the grid, so edge squares get a name too."""
    s, w, n, e = C.BBOX
    bb = f"({s - 0.03},{w - 0.03},{n + 0.03},{e + 0.03})"
    q = f"""[out:json][timeout:120];
node["place"~"^(suburb|quarter|neighbourhood|locality|village|town|hamlet)$"]["name"]{bb};
out body;"""  # body, not tags: tags alone drops the coordinates
    out = []
    for el in _overpass(q).get("elements", []):
        t = el.get("tags", {})
        name = t.get("name:en") or t.get("name")
        if name and el.get("lat") is not None:
            out.append({"name": name, "kind": t.get("place"), "lat": round(el["lat"], 5), "lon": round(el["lon"], 5)})
    return {"places": out}


def fetch_openaq(key):
    """Real PM2.5 station histories from OpenAQ v3 (needs a free API key)."""
    s, w, n, e = C.BBOX
    hdr = {"X-API-Key": key}
    locs = _get(f"{OPENAQ}/locations", {"bbox": f"{w},{s},{e},{n}", "parameters_id": 2, "limit": 200},
                headers=hdr)
    end = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    start = end - timedelta(days=C.PAST_DAYS)
    stations = []
    for loc in locs.get("results", []):
        coords = loc.get("coordinates") or {}
        for sen in loc.get("sensors", []):
            if (sen.get("parameter") or {}).get("name", "").lower() not in ("pm25", "pm2.5"):
                continue
            hours = _get(f"{OPENAQ}/sensors/{sen['id']}/hours",
                         {"datetime_from": start.strftime("%Y-%m-%dT%H:%M:%SZ"),
                          "datetime_to": end.strftime("%Y-%m-%dT%H:%M:%SZ"), "limit": 1000}, headers=hdr)
            series = {}
            for h in hours.get("results", []):
                t = ((h.get("period") or {}).get("datetimeFrom") or {}).get("utc")
                v = h.get("value")
                if t and v is not None and 0 <= v < 1500:
                    series[t[:13] + ":00"] = float(v)
            if len(series) >= 24:
                stations.append({"name": loc.get("name", f"OpenAQ {loc.get('id')}"),
                                 "lat": coords.get("latitude"), "lon": coords.get("longitude"),
                                 "provider": (loc.get("provider") or {}).get("name", "OpenAQ"),
                                 "series": series})
    return {"stations": stations}


# ---------------------------------------------------------------- cache layer
SOURCES = {
    "cams": (fetch_cams, "Open-Meteo Air Quality API (CAMS global, ~45 km)"),
    "weather": (fetch_weather, "Open-Meteo Forecast API"),
    "osm": (fetch_osm, "OpenStreetMap via Overpass API (ODbL)"),
    "places": (fetch_places, "OpenStreetMap place names via Overpass API (ODbL)"),
}


def _read(path):
    with open(path, encoding="utf-8") as f:
        return json.load(f)


def _write(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, separators=(",", ":"))


def load_all(refresh=False, log=print, only=None):
    """Return ({name: payload}, {name: provenance}). With refresh, fetch live the sources named in
    `only` (every source when it is None) and read the rest from the cache."""
    out, prov = {}, {}
    jobs = dict(SOURCES)
    if C.OPENAQ_API_KEY:
        jobs["openaq"] = (lambda: fetch_openaq(C.OPENAQ_API_KEY), "OpenAQ v3 (CPCB and other providers)")
    for name, (fn, label) in jobs.items():
        raw_p, demo_p = C.RAW_DIR / f"{name}.json", C.DEMO_DIR / f"{name}.json"
        payload = None
        if (refresh and (only is None or name in only)) or not (raw_p.exists() or demo_p.exists()):
            try:
                payload = {"retrieved_at": _now_iso(), "data": fn()}
                _write(raw_p, payload)
                prov[name] = {"source": label, "status": "live", "retrieved_at": payload["retrieved_at"]}
                log(f"[sources] {name}: fetched live")
            except Exception as ex:  # network or API failure -> fall back to cache
                log(f"[sources] {name}: live fetch failed ({ex}); using cache")
        if payload is None:
            for p, status in ((raw_p, "cached"), (demo_p, "offline demo snapshot")):
                if p.exists():
                    payload = _read(p)
                    prov[name] = {"source": label, "status": status, "retrieved_at": payload["retrieved_at"]}
                    break
        if payload is not None:
            out[name] = payload["data"]
    return out, prov
