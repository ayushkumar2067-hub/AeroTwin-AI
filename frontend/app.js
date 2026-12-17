/* AeroTwin AI live map: vanilla JS + MapLibre GL (3D) + GSAP + Chart.js */
const S = { layer: "pm", view: "3d", base: "sat", k: 0, cell: null, planRatio: null, planMarkers: [], chart: null, playing: null, speed: 1,
            grow: 0, v3: 1, lift: 0, H: null, T: null, mapReady: false, demo: false, scene: null, sim: null, guide: null };
const $ = (id) => document.getElementById(id);
const api = (p, opt) => fetch(p, opt).then((r) => { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); });
const fmt = (v, d = 0) => (v == null || Number.isNaN(+v) ? "–" : Number(v).toFixed(d));
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const INK = "#1d1f1e", GREEN = "#0b6b43", RED = "#b42318", MUTED = "#6b6e6b";
const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;
const PHONE = () => innerWidth <= 760;
const HAS_GSAP = typeof gsap !== "undefined";
if (HAS_GSAP) gsap.ticker.lagSmoothing(0); // keep to real time even when frames are throttled
const STYLE = "https://tiles.openfreemap.org/styles/positron";
const SAT_TILES = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
const M_PER_UG = 46;             // column height in metres per µg/m³ at city zoom (exaggerated so the city reads in 3D)
// metres per unit of column height, by zoom: columns shrink as you zoom in so the street map stays readable
const ZH = [[10, M_PER_UG], [12, M_PER_UG * 0.45], [14, 4], [16, 1.5]];
function metresPerUnit(z) {
  if (z <= ZH[0][0]) return ZH[0][1];
  for (let j = 1; j < ZH.length; j++) if (z <= ZH[j][0]) { const [a, va] = ZH[j - 1], [b, vb] = ZH[j]; return va + ((vb - va) * (z - a)) / (b - a); }
  return ZH[ZH.length - 1][1];
}
// the square a point falls in, or null outside the grid
function cellAt(la, lo) {
  const [s0, w0, n0, e0] = S.meta.bbox;
  if (la < s0 || la > n0 || lo < w0 || lo > e0) return null;
  const i = Math.floor((la - s0) / S.meta.dlat), j = Math.floor((lo - w0) / S.meta.dlon), c = i * S.ncols + j;
  return c >= 0 && c < S.grid.lat.length ? c : null;
}
const PITCH_3D = 52, BEARING_3D = -17;
const UNIT = "µg/m³";
const SKEL = '<div class="skel" aria-hidden="true"><i class="lg"></i><i></i><i style="width:70%"></i><i class="box"></i><i style="width:85%"></i></div>';

// CPCB National AQI bands for 24-h PM2.5 (µg/m³). Colours are the official ones, deepened a little to read on white.
const AQI_BANDS = [[30, "Good", "#1e9e57"], [60, "Satisfactory", "#7fb93a"], [90, "Moderate", "#e2b100"],
                   [120, "Poor", "#f08a00"], [250, "Very poor", "#d9361c"], [Infinity, "Severe", "#8e1014"]];
const aqiBand = (v) => AQI_BANDS.find((b) => v <= b[0]);
const COMPASS = ["north", "north-east", "east", "south-east", "south", "south-west", "west", "north-west"];
// India's AQI categories by index, coloured like the PM2.5 bands they match
const AQI_IDX = [50, 100, 200, 300, 400, Infinity];
const aqiColour = (a) => AQI_BANDS[AQI_IDX.findIndex((x) => a <= x)][2];
const POL = { pm25: "PM2.5", pm10: "PM10", no2: "NO₂", o3: "Ozone (O₃)", co: "CO", so2: "SO₂" };
const POL_AVG = { pm25: "24 h", pm10: "24 h", no2: "24 h", so2: "24 h", o3: "8 h", co: "8 h" };
// where a point is, in words and numbers
const coordText = (la, lo) => `${Math.abs(la).toFixed(4)}° ${la >= 0 ? "N" : "S"}, ${Math.abs(lo).toFixed(4)}° ${lo >= 0 ? "E" : "W"}`;
const gmaps = (la, lo) => `https://www.google.com/maps/search/?api=1&query=${la.toFixed(5)},${lo.toFixed(5)}`;
const KIND_WORD = { school: "school", kindergarten: "kindergarten", hospital: "hospital", clinic: "clinic" };
const landmarkText = (w) => (w?.landmark ? `${w.landmark.km < 0.15 ? "Next to" : "Near"} ${esc(w.landmark.name)} (${KIND_WORD[w.landmark.kind] || w.landmark.kind}, ${w.landmark.km < 0.1 ? "under 0.1" : w.landmark.km} km)` : "");
const COMPASS_S = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const compass = (deg) => COMPASS[Math.round(((deg % 360) + 360) % 360 / 45) % 8];
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const BAND_RGB = AQI_BANDS.map((b) => hex(b[2]));
// stepped by band, with a slight lift toward the bottom of each band so neighbours in one band still differ
function pmRGB(v) {
  const i = AQI_BANDS.findIndex((b) => v <= b[0]);
  const lo = i ? AQI_BANDS[i - 1][0] : 0, hi = Number.isFinite(AQI_BANDS[i][0]) ? AQI_BANDS[i][0] : 400;
  const t = Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
  return mix(BAND_RGB[i], [255, 255, 255], 0.22 * (1 - t));
}
// Uncertainty: white to deep teal (log SD); light = sure, dark = unsure
const UNC_STOPS = [[0, [241, 247, 246]], [0.1, [196, 228, 223]], [0.18, [110, 180, 174]], [0.225, [40, 124, 124]], [0.26, [10, 72, 79]]];
const DRIVER = { regional: "#b9bfba", station: "#2c8a88", road: "#e0893a", local: "#5b6ea8" };
const KIND = {
  school: ["Schools", '<path d="M1.5 6 8 2.8 14.5 6 8 9.2z M4 7.4v3.8c1.2 1.2 2.6 1.8 4 1.8s2.8-.6 4-1.8V7.4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>'],
  hospital: ["Hospitals", '<rect x="2" y="2" width="12" height="12" rx="3" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M8 5v6M5 8h6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>'],
  clinic: ["Clinics", '<path d="M8 13.6S2.4 10 2.4 6.2A2.9 2.9 0 0 1 8 4.6a2.9 2.9 0 0 1 5.6 1.6C13.6 10 8 13.6 8 13.6z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>'],
  other: ["Other sites", '<circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" stroke-width="1.4"/>'],
};
const ICON = {
  map: '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 14.5s4.8-4.4 4.8-8.1a4.8 4.8 0 0 0-9.6 0c0 3.7 4.8 8.1 4.8 8.1z" fill="none" stroke="currentColor" stroke-width="1.5"/><circle cx="8" cy="6.4" r="1.6" fill="currentColor"/></svg>',
  copy: '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5" y="5" width="9" height="9" rx="2" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M11 5V3.5A1.5 1.5 0 0 0 9.5 2h-6A1.5 1.5 0 0 0 2 3.5v6A1.5 1.5 0 0 0 3.5 11H5" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>',
};

// the uncertainty (log SD) a square shows: with a plan, the nowcast before or after the new sensors
function uncSd(i, k) {
  if (!S.planRatio) return S.frames.sd[k][i];
  return S.frames.sd[S.meta.k0][i] * (S.planAfter ? S.planRatio[i] : 1);
}
function rampRGB(stops, v) {
  if (v <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    if (v <= stops[i][0]) {
      const [a, ca] = stops[i - 1], [b, cb] = stops[i], t = (v - a) / (b - a);
      return ca.map((c, j) => c + t * (cb[j] - c));
    }
  }
  return stops[stops.length - 1][1];
}
function mix(c, to, t) { return c.map((v, j) => v + (to[j] - v) * t); }
const rgb = (c) => `rgb(${c.map(Math.round).join(",")})`;

/* ---------- time words ---------- */
const hm = (ist) => (ist.match(/\d\d:\d\d/) || [""])[0];
const dayOf = (ist) => ist.split(" ")[0];
function timeText(t) {
  return t.kind === "forecast" ? `Forecast +${t.offset_h} h` : t.offset_h === 0 ? "Now" : `${-t.offset_h} h ago`;
}
function humanDate(iso) {
  const d = new Date(iso);
  if (Number.isNaN(+d)) return iso;
  return d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false }) + " IST";
}
const plural = (n, one, many) => `${n.toLocaleString("en-IN")} ${n === 1 ? one : many}`;
function countTo(el, to, d = 0) {
  if (!el) return;
  const from = el.dataset.v != null ? +el.dataset.v : to;
  el.dataset.v = to;
  if (!HAS_GSAP || REDUCED || from === to) { el.textContent = fmt(to, d); return; }
  const o = { v: from };
  gsap.to(o, { v: to, duration: 0.5, ease: "power2.out", overwrite: true, onUpdate: () => (el.textContent = fmt(o.v, d)) });
}
function toast(msg) {
  const t = $("toast");
  t.textContent = msg; t.hidden = false;
  clearTimeout(S.toastT); S.toastT = setTimeout(() => (t.hidden = true), 1800);
}

/* ---------- URL state: ?cell=…&k=…&base=map and #tab (satellite is the default) ---------- */
const TABS = ["cell", "alerts", "plan", "hot", "model"];
const PANES = [...TABS, "sim"]; // "sim" is the simulation guide: a pane with no tab of its own
function readUrl() {
  const q = new URLSearchParams(location.search);
  const tab = location.hash.slice(1);
  return { cell: q.has("cell") ? +q.get("cell") : null, k: q.has("k") ? +q.get("k") : null,
           base: q.get("base") === "map" ? "map" : "sat", tab: PANES.includes(tab) ? tab : null };
}
function writeUrl() {
  const q = new URLSearchParams();
  if (S.cell != null) q.set("cell", S.cell);
  if (S.k !== S.meta.k0) q.set("k", S.k);
  if (S.base === "map") q.set("base", "map");
  const tab = S.guide ? "sim" : document.querySelector('.tab[aria-selected="true"]')?.dataset.tab || "cell";
  const url = (q.toString() ? "?" + q : location.pathname) + (tab !== "cell" ? "#" + tab : "");
  history.replaceState(null, "", url);
}

async function init() {
  ["tab-alerts", "tab-hot", "tab-model"].forEach((id) => ($(id).innerHTML = SKEL));
  const [meta, grid, frames, stations] = await Promise.all([
    api("/api/meta"), api("/api/grid"), api("/api/frames"), api("/api/stations")]);
  const ncols = new Set(grid.lon).size, n = grid.lat.length;
  Object.assign(S, { meta, grid, frames, stations, ncols, k: meta.k0, H: new Float32Array(n), T: new Float32Array(n), hNow: new Float32Array(n) });
  // distance of each square from the centre, 0–1: the intro grows the city outwards in a wave
  const cla = (meta.bbox[0] + meta.bbox[2]) / 2, clo = (meta.bbox[1] + meta.bbox[3]) / 2;
  const dist = grid.lat.map((la, i) => Math.hypot(la - cla, grid.lon[i] - clo));
  const dmax = Math.max(...dist);
  S.dist = dist.map((d) => d / dmax);
  S.cityMean = frames.med.map((r) => r.reduce((a, b) => a + b, 0) / r.length);
  S.cityOver = frames.med.map((r) => r.filter((v) => v > meta.threshold).length / r.length);
  S.stationCells = new Set(stations.map((s) => s.cell));
  const sim = meta.data_mode === "simulated";
  const badge = $("modeBadge");
  badge.innerHTML = `${sim ? "Simulated stations" : "Measured stations"}<span class="chip__more">How it works</span>`;
  badge.classList.toggle("sim", sim);
  badge.title = "How the station data and the model work";
  if (!sim) $("guideCardSub").textContent = "A short guide to the data and the model, on the map";
  S.issueUtc = meta.times[meta.k0].utc;
  stamp();
  planCost();
  $("slider").max = meta.times.length - 1;

  const u = readUrl();
  if (u.k != null && u.k >= 0 && u.k < meta.times.length) S.k = u.k;
  S.base = u.base;
  $("slider").value = S.k;
  S.pendingCell = u.cell != null && u.cell >= 0 && u.cell < n ? u.cell : null;
  drawTrack();
  planIntro();
  buildMap();
  render();
  cityStats();
  if (u.tab === "sim") { showTab("cell", false); openGuide(0); } else showTab(u.tab || "cell", false);
  if (S.pendingCell != null) selectCell(S.pendingCell, true);
  loadAlerts().then(() => { drawTrack(); cityCard(); });
  loadHotspots(); loadModel();
  clock(); setInterval(clock, 20000);
  setInterval(poll, 60000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) { clock(); poll(); } });
}

/* ---------- The real clock ----------
   The server fetches the forecast and the weather again as each hour turns and rebuilds the model.
   The page asks every minute which hour the map is issued for, and moves on to the new hour in place. */
const IST_FMT = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
function istNow() { // "Thu 17 Dec, 14:07 IST", the same form as the hour labels
  const p = Object.fromEntries(IST_FMT.formatToParts(new Date()).map((x) => [x.type, x.value]));
  return `${p.weekday} ${p.day} ${p.month}, ${p.hour}:${p.minute} IST`;
}
const issueAge = () => (Date.now() - Date.parse(S.issueUtc + ":00Z")) / 3.6e6; // hours since the issue hour began
function stamp() {
  const t = S.meta.times[S.meta.k0], fresh = issueAge() < 1.5, el = $("issueTime");
  el.textContent = fresh ? `Live · ${hm(t.ist)} IST` : `Issued ${t.ist}`;
  el.classList.toggle("is-live", fresh);
  el.title = fresh ? "Forecast issued for this hour. The map moves on to the next hour by itself, a few minutes after it starts."
    : "This forecast is older than an hour: the server could not fetch new data. It keeps trying every hour.";
}
function clock() {
  const n = S.meta.times.length, k0 = S.meta.k0;
  const pos = Math.min(n - 1, k0 + Math.max(0, issueAge())), pct = (pos / (n - 1)) * 100; // the real time on the strip
  const line = $("nowLine"), tick = document.querySelector(".track__ticks .now");
  if (line) { const x = (pos / (n - 1)) * 1000; line.setAttribute("x1", x); line.setAttribute("x2", x); }
  if (tick) tick.style.left = pct + "%";
  if (S.k === k0 && issueAge() < 1.5) $("timeLabel").innerHTML = `<b>Now</b><span class="mono">${istNow()}</span>`;
  stamp();
}
async function poll() {
  if (document.hidden || S.refreshing) return;
  try {
    const st = await api("/api/status");
    if (st.issue_utc !== S.issueUtc && !S.playing && !S.guide) await refreshData();
  } catch (e) { /* the server is restarting or offline: try again next minute */ }
}
async function refreshData() {
  S.refreshing = true;
  try {
    const [meta, frames, stations] = await Promise.all([api("/api/meta"), api("/api/frames"), api("/api/stations")]);
    const was = S.meta.times[S.k].utc, atNow = S.k === S.meta.k0;
    Object.assign(S, { meta, frames, stations, issueUtc: meta.times[meta.k0].utc });
    S.cityMean = frames.med.map((r) => r.reduce((a, b) => a + b, 0) / r.length);
    S.cityOver = frames.med.map((r) => r.filter((v) => v > meta.threshold).length / r.length);
    const same = meta.times.findIndex((t) => t.utc === was); // stay on the hour being looked at, unless it was "now"
    S.k = atNow || same < 0 ? meta.k0 : same;
    $("slider").max = meta.times.length - 1; $("slider").value = S.k;
    drawTrack(); render(); cityStats(); clock(); writeUrl();
    loadAlerts().then(() => { drawTrack(); clock(); cityCard(); });
    loadHotspots(); loadModel();
    $("timeLive").textContent = "The forecast moved on to " + meta.times[meta.k0].ist;
  } finally { S.refreshing = false; }
}

/* ---------- The 3D map ---------- */
function cellFeature(i) {
  const la = S.grid.lat[i], lo = S.grid.lon[i];
  const a = (S.meta.dlat / 2) * 0.92, b = (S.meta.dlon / 2) * 0.92; // a thin street between columns
  return { type: "Feature", properties: { i }, geometry: { type: "Polygon",
    coordinates: [[[lo - b, la - a], [lo + b, la - a], [lo + b, la + a], [lo - b, la + a], [lo - b, la - a]]] } };
}

function mapFailed(msg) {
  $("mapLoad").hidden = true;
  $("map").innerHTML = `<p class="mapfail">${msg} The side panel still works.</p>`;
}

// keep the city clear of the floating cards, the dock and the panel
function camPad() {
  const dock = document.querySelector(".dock").offsetHeight || 96;
  if (PHONE()) { // the search and the city card cover the top of a phone's map
    const tl = document.querySelector(".float--tl").getBoundingClientRect().bottom - $("map").getBoundingClientRect().top;
    return { top: Math.max(110, Math.round(tl) + 8), bottom: dock + 172, left: 16, right: 16 };
  }
  const left = document.querySelector(".float--tl").offsetWidth + 24;
  return { top: 56, bottom: dock + 28, left: Math.min(left, innerWidth * 0.22), right: $("panel").offsetWidth + 28 };
}

// Point moves (flyTo, easeTo) shift their target with an offset, never with padding: MapLibre keeps
// a move's padding on the map, and the next fitBounds adds its own on top. Past the screen width
// that fit is refused without a word, and the camera stays where it was.
function camOffset() { const p = camPad(); return [(p.left - p.right) / 2, (p.top - p.bottom) / 2]; }

function buildMap() {
  if (typeof maplibregl === "undefined") return mapFailed("The map library could not load (are you offline?).");
  const { bbox } = S.meta;
  let map;
  try {
    map = S.map = new maplibregl.Map({
      container: "map", style: STYLE, bounds: [[bbox[1], bbox[0]], [bbox[3], bbox[2]]],
      fitBoundsOptions: { padding: camPad() },
      maxPitch: 72, keyboard: false, attributionControl: { compact: true }, fadeDuration: 150 });
  } catch (e) {
    return mapFailed("This browser can’t draw the 3D map (WebGL is off).");
  }
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "top-right");
  map.on("load", onMapLoad);
  map.on("move", liftMarkers); // zoom changes column height, pitch and bearing change where its top lands
  ["mousedown", "touchstart", "wheel"].forEach((ev) => map.on(ev, () => S.demo && setDemo(false)));
}

const LABELS = ["label_town", "label_city", "label_city_capital", "water_name_point_label", "water_name_line_label"];
// a quieter Positron: warm land, blue-grey water, faint roads, only the main place names
function styleBase(map) {
  const paint = (id, p, v) => { if (map.getLayer(id)) try { map.setPaintProperty(id, p, v); } catch { /* not in this style */ } };
  paint("background", "background-color", "#f2f3ef");
  paint("water", "fill-color", "#cbd8de");
  paint("park", "fill-color", "#e3e9e1");
  paint("landcover_wood", "fill-color", "#dfe6dd");
  paint("landuse_residential", "fill-color", "#eeeee9");
  paint("building", "fill-color", "#e7e7e2");
  paint("highway_minor", "line-color", "#e9e9e4");
  paint("highway_major_casing", "line-color", "#dedcd5");
  paint("highway_motorway_casing", "line-color", "#d8d5cc");
  paint("waterway", "line-color", "#c3d2d9");
  map.getStyle().layers.forEach((l) => {
    if (l.type !== "symbol") return;
    if (!LABELS.includes(l.id)) { map.setLayoutProperty(l.id, "visibility", "none"); return; } // road names, shields, POIs, suburbs, villages
    paint(l.id, "text-halo-width", 1.4);
    if (/water/.test(l.id)) map.setLayoutProperty(l.id, "text-font", ["Noto Sans Regular"]);
  });
}

function onMapLoad() {
  const map = S.map;
  styleBase(map);
  const firstSymbol = map.getStyle().layers.find((l) => l.type === "symbol")?.id;
  try {
    map.setSky({ "sky-color": "#e9f0ee", "horizon-color": "#ffffff", "fog-color": "#ffffff",
                 "sky-horizon-blend": 0.6, "horizon-fog-blend": 0.7, "fog-ground-blend": 0.85, "atmosphere-blend": 0 });
  } catch { /* older style spec: no sky */ }
  map.setLight({ anchor: "viewport", color: "#ffffff", intensity: 0.38, position: [1.3, 210, 35] });

  // satellite imagery sits above the base map's fills and roads, under the place names and the columns
  map.addSource("sat", { type: "raster", tiles: [SAT_TILES], tileSize: 256, maxzoom: 19,
    attribution: 'Imagery © <a href="https://www.esri.com/">Esri</a>, Maxar, Earthstar Geographics' });
  map.addLayer({ id: "sat", type: "raster", source: "sat", layout: { visibility: "none" },
    paint: { "raster-fade-duration": 200, "raster-saturation": -0.15, "raster-contrast": 0.05 } }, firstSymbol);

  map.addSource("cells", { type: "geojson", data: { type: "FeatureCollection", features: S.grid.lat.map((_, i) => cellFeature(i)) }, promoteId: "i",
    maxzoom: 9, tolerance: 0 }); // one z9 tile holds the whole city: no column is cut at a tile edge
  const fsH = ["coalesce", ["feature-state", "h"], 0];
  map.addLayer({ id: "buildings-3d", type: "fill-extrusion", source: "openmaptiles", "source-layer": "building", minzoom: 13,
    paint: { "fill-extrusion-color": "#e3e6e3", "fill-extrusion-height": ["coalesce", ["get", "render_height"], 8],
             "fill-extrusion-base": ["coalesce", ["get", "render_min_height"], 0],
             "fill-extrusion-opacity": ["interpolate", ["linear"], ["zoom"], 13, 0, 14, 0.92] } }, firstSymbol);
  map.addLayer({ id: "cells-3d", type: "fill-extrusion", source: "cells",
    paint: {
      "fill-extrusion-color": ["case",
        ["boolean", ["feature-state", "sel"], false], INK,
        ["boolean", ["feature-state", "hover"], false], ["to-color", ["coalesce", ["feature-state", "ch"], "#dddddd"]],
        ["to-color", ["coalesce", ["feature-state", "c"], "#dddddd"]]],
      "fill-extrusion-height": ["interpolate", ["linear"], ["zoom"],
        ...ZH.flatMap(([z, m]) => [z, ["*", fsH, m]])],
      "fill-extrusion-opacity": ["interpolate", ["linear"], ["zoom"], 12, 0.92, 14.5, 0.5],
      "fill-extrusion-vertical-gradient": true } }, firstSymbol);

  // masts: a thin pillar from each planned site's own square up past every column, with its pin on top,
  // so a site sunk among taller neighbours still reads as that square
  map.addSource("masts", { type: "geojson", data: { type: "FeatureCollection", features: [] }, promoteId: "id" });
  map.addLayer({ id: "masts-3d", type: "fill-extrusion", source: "masts",
    paint: { "fill-extrusion-color": ["match", ["get", "kind"], "site", INK, "#8f948f"],
             "fill-extrusion-height": ["interpolate", ["linear"], ["zoom"], ...ZH.flatMap(([z, m]) => [z, ["*", ["coalesce", ["feature-state", "h"], 0], m]])],
             "fill-extrusion-opacity": 0.95 } }, firstSymbol);

  // hover: one popup
  const pop = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 14, className: "mpop", maxWidth: "260px" });
  // stations: white rings that breathe, out of step with each other
  S.stnMarkers = S.stations.map((s, j) => {
    const el = document.createElement("button");
    el.type = "button"; el.className = "stn"; el.style.setProperty("--d", ((j * 0.37) % 3.2).toFixed(2) + "s");
    el.setAttribute("aria-label", `${s.name} station, ${fmt(s.latest)} ${UNIT}`);
    el.innerHTML = `<span class="stn__v">${fmt(s.latest)}</span>`;
    el.addEventListener("click", (ev) => {
      ev.stopPropagation();
      if (S.guide && ["recipe", "grade"].includes(S.guide.id)) return guideStation(j);
      selectCell(s.cell, false, { fly: true, zoom: 12.8 });
    });
    const show = () => { // above the ring, which sits on top of its column
      const o = S.stnMarkers[j].getOffset();
      pop.setLngLat([s.lon, s.lat]).setOffset([o.x, o.y - 14])
        .setHTML(`<b>${fmt(s.latest)} <small>${UNIT}</small></b><span>${esc(s.name)} · ${s.data_type === "simulated" ? "simulated station" : "measured station"}</span>`).addTo(map);
    };
    el.addEventListener("mouseenter", show); el.addEventListener("focus", show);
    el.addEventListener("mouseleave", () => pop.remove()); el.addEventListener("blur", () => pop.remove());
    const mk = new maplibregl.Marker({ element: el }).setLngLat([s.lon, s.lat]).addTo(map);
    mk._at = { ll: [s.lon, s.lat], cell: s.cell };
    return mk;
  });

  let hov = null;
  const clearHover = () => { if (hov != null) map.setFeatureState({ source: "cells", id: hov }, { hover: false }); hov = null; };
  map.on("mousemove", (e) => {
    const f = map.queryRenderedFeatures(e.point, { layers: ["cells-3d"] })[0];
    if (!f) { clearHover(); pop.remove(); map.getCanvas().style.cursor = ""; return; }
    map.getCanvas().style.cursor = "pointer";
    const i = f.id;
    if (hov !== i) { clearHover(); hov = i; map.setFeatureState({ source: "cells", id: i }, { hover: true }); }
    pop.setOffset(14).setLngLat(e.lngLat).setHTML(hoverHtml(i)).addTo(map);
  });
  map.getCanvas().addEventListener("mouseleave", () => { clearHover(); pop.remove(); });
  map.on("click", (e) => {
    const f = map.queryRenderedFeatures(e.point, { layers: ["cells-3d"] })[0];
    if (f) selectCell(f.id, false, { fly: true });
  });

  S.mapReady = true;
  setBase(S.base, true);
  applyHeights();
  if (S.cell != null) markSelected(S.cell, null);
  intro();
}

function setBase(b, quiet) {
  S.base = b;
  document.querySelectorAll("[data-base]").forEach((x) => {
    const on = x.dataset.base === b; x.classList.toggle("is-on", on); x.setAttribute("aria-checked", on);
  });
  document.body.classList.toggle("is-sat", b === "sat");
  if (S.meta && !quiet) writeUrl();
  if (!S.mapReady) return;
  const map = S.map, sat = b === "sat";
  map.setLayoutProperty("sat", "visibility", sat ? "visible" : "none");
  map.setLayoutProperty("buildings-3d", "visibility", sat ? "none" : "visible");
  LABELS.forEach((id) => {
    if (!map.getLayer(id)) return;
    map.setPaintProperty(id, "text-color", sat ? "#ffffff" : /water/.test(id) ? "#5f7b8a" : "#6b6e6b");
    map.setPaintProperty(id, "text-halo-color", sat ? "rgba(0,0,0,0.7)" : "#ffffff");
  });
  map.setPaintProperty("cells-3d", "fill-extrusion-opacity", ["interpolate", ["linear"], ["zoom"], 12, sat ? 0.82 : 0.92, 14.5, sat ? 0.55 : 0.5]);
  try { map.setSky({ "sky-color": sat ? "#cfdbe0" : "#e9f0ee", "horizon-color": sat ? "#eef2f3" : "#ffffff", "fog-color": sat ? "#e8eef0" : "#ffffff" }); } catch { /* no sky */ }
  paintColors();
}

function hoverHtml(i) {
  const k = S.k, t = S.meta.times[k];
  if (S.scene === "cams") return `<b>${fmt(S.sim.cams_now[i])} <small>${UNIT}</small></b><span>Regional forecast only (CAMS)</span>`;
  if (S.scene === "road") return `<b>${fmt(S.grid.road[i] * 100)} <small>of 100</small></b><span>Busy-road index (OpenStreetMap)</span>`;
  if (S.scene === "evidence") return `<b>${fmt(S.frames.evid[S.meta.k0][i] * 100)}<small>%</small></b><span>From station readings · ${fmt(S.grid.nearest_station_km[i], 1)} km to a station</span>`;
  if (S.scene === "stations") return S.stationCells.has(i) ? `<b>Station square</b><span>Has a reading</span>` : `<b>No reading here</b><span>The model must estimate it</span>`;
  if (S.layer === "unc") {
    const sd = uncSd(i, k);
    return `<em class="where">${esc(S.grid.names?.[i] || "")}</em><b>±${fmt((Math.exp(1.645 * sd) - 1) * 100)}% <small>90% range</small></b><span>${S.planRatio ? (S.planAfter ? "After the new sensors" : "Before the new sensors") : timeText(t)}</span>`;
  }
  const v = S.frames.med[k][i], b = aqiBand(v);
  return `<em class="where">${esc(S.grid.names?.[i] || "")}</em><b>${fmt(v)} <small>${UNIT}</small></b><span><i style="background:${b[2]}"></i>${b[1]} · ${timeText(t)}</span>`;
}

// the city rises out of the map in a wave from the centre, while the camera tilts
function intro() {
  const map = S.map;
  const done = () => { $("mapLoad").classList.add("is-done"); setTimeout(() => { $("mapLoad").hidden = true; $("mapLoad").querySelector("[data-hl-host]")?.hl?.stop(); }, 500); };
  if (REDUCED || !HAS_GSAP) { S.grow = 1; applyHeights(); map.jumpTo({ pitch: PITCH_3D, bearing: BEARING_3D }); done(); return; }
  S.grow = 0; applyHeights();
  done();
  map.easeTo({ pitch: PITCH_3D, bearing: BEARING_3D, duration: 2600, easing: (t) => 1 - (1 - t) ** 3 });
  gsap.to(S, { grow: 1, duration: 2.1, delay: 0.2, ease: "power2.out", onUpdate: applyHeights });
}

// the guide's map scenes: each shows one input on its own
const ROAD_STOPS = [[0, [238, 238, 233]], [0.35, [244, 214, 178]], [0.7, [232, 150, 72]], [1, [176, 84, 20]]];
const EVID_STOPS = [[0, [240, 241, 237]], [0.25, [204, 232, 214]], [0.6, [83, 172, 125]], [1, [11, 107, 67]]];
function sceneLook(i) {
  const sc = S.scene, k0 = S.meta.k0;
  if (sc === "cams") { const v = S.sim.cams_now[i]; return [v, pmRGB(v)]; }
  if (sc === "road") { const v = S.grid.road[i]; return [6 + v * 70, rampRGB(ROAD_STOPS, v)]; }
  if (sc === "evidence") return [S.frames.med[k0][i], rampRGB(EVID_STOPS, S.frames.evid[k0][i])];
  // "stations": only the 13 measured squares stand up
  const st = S.sim?.stations.findIndex((x) => x.cell === i);
  if (st == null || st < 0) return [1.5, [226, 228, 223]];
  if (S.guide?.id === "grade" && st === S.guide.st) return [1.5, [226, 228, 223]]; // the hidden station
  const v = S.sim.stations[st].latest || 0;
  return [v, S.guide && st === S.guide.st ? [29, 31, 30] : pmRGB(v)];
}

function targetHeight(i) {
  const k = S.k;
  if (S.scene) return sceneLook(i)[0];
  if (S.layer === "pm") return S.frames.med[k][i];
  const v = uncSd(i, k);
  return (v / 0.25) * 90;
}

function paintColors() {
  if (!S.mapReady) return;
  const k = S.k, f = S.frames, map = S.map, white = [255, 255, 255];
  const fadeTo = S.base === "sat" ? [235, 238, 236] : [246, 246, 243];
  for (let i = 0; i < S.grid.lat.length; i++) {
    let c;
    if (S.scene) c = sceneLook(i)[1];
    else if (S.layer === "pm") {
      const ev = f.evid[k][i];
      c = mix(pmRGB(f.med[k][i]), fadeTo, ev >= 0.6 ? 0 : ev >= 0.25 ? 0.14 : 0.28); // faded = little evidence
    } else {
      c = rampRGB(UNC_STOPS, uncSd(i, k));
    }
    map.setFeatureState({ source: "cells", id: i }, { c: rgb(c), ch: rgb(mix(c, white, 0.45)) });
  }
}

function applyHeights() {
  if (!S.mapReady) return;
  const map = S.map, g = S.grow * 1.45;
  for (let i = 0; i < S.H.length; i++) {
    const wave = Math.min(1, Math.max(0, g - S.dist[i] * 0.45));
    const e = 1 - (1 - wave) ** 3;
    const lift = i === S.cell && !S.guide ? 1 + 0.22 * S.lift : 1; // the picked column stands a little taller
    const h = S.H[i] * e * S.v3 * lift;
    S.hNow[i] = h;
    map.setFeatureState({ source: "cells", id: i }, { h });
  }
  let top = 0;
  for (let i = 0; i < S.hNow.length; i++) if (S.hNow[i] > top) top = S.hNow[i];
  S.mastH = top * 1.12 + 4 * S.v3; // clear of the tallest column
  (S.masts || []).forEach((id) => map.setFeatureState({ source: "masts", id }, { h: S.mastH }));
  liftMarkers();
}

// HTML markers sit on the ground, but in 3D their square is a tall column, so a ground marker shows up
// over the columns in front of it. Each marker is moved up to the top of its own column instead, using
// the map's own projection (the matrix MapLibre gives custom layers), on every frame the camera moves.
function liftMarkers() {
  if (!S.mapReady) return;
  let M;
  try { M = S.map.transform.getProjectionDataForCustomLayer().mainMatrix; } catch { return; }
  const cv = S.map.getCanvas(), W = cv.clientWidth, H = cv.clientHeight, k = metresPerUnit(S.map.getZoom());
  const pr = (c) => {
    const o = [0, 1, 2, 3].map((r) => M[r] * c.x + M[4 + r] * c.y + M[8 + r] * c.z + M[12 + r]);
    return [((o[0] / o[3] + 1) / 2) * W, ((1 - o[1] / o[3]) / 2) * H];
  };
  const all = [...(S.stnMarkers || []), ...S.planMarkers, S.pulse].filter((m) => m && m._at);
  for (const m of all) {
    const { ll, cell, mast } = m._at, h = (mast ? S.mastH || 0 : cell == null ? 0 : S.hNow[cell]) * k;
    if (!(h > 0.5)) { m.setOffset([0, 0]); continue; }
    const a = pr(maplibregl.MercatorCoordinate.fromLngLat(ll, 0)), b = pr(maplibregl.MercatorCoordinate.fromLngLat(ll, h));
    m.setOffset([b[0] - a[0], b[1] - a[1]]);
  }
  const sp = S.sitePop;
  if (sp?.pop.isOpen()) { const o = sp.mk.getOffset(); sp.pop.setOffset([o.x, o.y - 38]); }
  tuckTags();
}

// the guide shows each station's reading in a tag above its ring; where two tags would lie on each
// other, the one nearer the camera stays (the picked station always does) and the other is tucked away
function tuckTags() {
  if (!S.stnMarkers || !document.body.classList.contains("show-stn")) return;
  const tags = S.stnMarkers.map((m) => {
    const el = m.getElement(), p = S.map.project(m.getLngLat()), o = m.getOffset(), pick = el.classList.contains("is-pick");
    const w = el.firstChild.textContent.length * 6.7 + 14 + (el.classList.contains("is-hidden") ? 48 : 0), r = pick ? 10 : 7;
    const x = p.x + o.x, y = p.y + o.y - r - 6;
    return { el, pick, box: [x - w / 2, y - 18, x + w / 2, y] };
  }).sort((a, b) => (b.pick - a.pick) || (b.box[3] - a.box[3]));
  const kept = [];
  for (const t of tags) {
    const hit = kept.some((k) => t.box[0] < k[2] + 2 && t.box[2] > k[0] - 2 && t.box[1] < k[3] + 2 && t.box[3] > k[1] - 2);
    if (!hit) kept.push(t.box);
    if (t.el.classList.contains("is-tuck") !== hit) t.el.classList.toggle("is-tuck", hit);
  }
}

// heights glide from the last hour to the next; colours switch at once
function updateCells(animate) {
  const n = S.H.length;
  for (let i = 0; i < n; i++) S.T[i] = targetHeight(i);
  paintColors();
  if (S.tween) S.tween.kill();
  if (!animate || REDUCED || !HAS_GSAP || !S.mapReady) { S.H.set(S.T); applyHeights(); return; }
  const from = Float32Array.from(S.H), st = { t: 0 };
  S.tween = gsap.to(st, { t: 1, duration: S.playing ? 0.3 : 0.45, ease: "power2.out",
    onUpdate: () => { for (let i = 0; i < n; i++) S.H[i] = from[i] + (S.T[i] - from[i]) * st.t; applyHeights(); } });
}

function setView(v) {
  S.view = v;
  document.querySelectorAll("[data-view]").forEach((b) => {
    const on = b.dataset.view === v; b.classList.toggle("is-on", on); b.setAttribute("aria-checked", on);
  });
  if (!S.mapReady) return;
  const to = v === "3d" ? 1 : 0;
  if (REDUCED || !HAS_GSAP) S.v3 = to, applyHeights();
  else gsap.to(S, { v3: to, duration: 0.9, ease: "power2.inOut", onUpdate: applyHeights });
  S.map.easeTo({ pitch: v === "3d" ? PITCH_3D : 0, bearing: v === "3d" ? BEARING_3D : 0, duration: REDUCED ? 0 : 1000 });
}

function markSelected(i, prev) {
  const map = S.map;
  if (prev != null && prev !== i) map.setFeatureState({ source: "cells", id: prev }, { sel: false });
  map.setFeatureState({ source: "cells", id: i }, { sel: true });
  if (prev !== i) {
    S.lift = 0;
    if (HAS_GSAP && !REDUCED) gsap.to(S, { lift: 1, duration: 0.6, ease: "back.out(2)", onUpdate: applyHeights, overwrite: "auto" });
    else { S.lift = 1; applyHeights(); }
  }
  const ll = [S.grid.lon[i], S.grid.lat[i]];
  if (!S.pulse) {
    const el = document.createElement("div");
    el.className = "pulse"; el.innerHTML = "<i></i>"; el.setAttribute("aria-hidden", "true");
    S.pulse = new maplibregl.Marker({ element: el }).setLngLat(ll).addTo(map);
    S.pulse._at = { ll, cell: i };
  } else {
    S.pulse.setLngLat(ll); S.pulse._at = { ll, cell: i };
    const el = S.pulse.getElement(); el.classList.remove("is-new"); void el.offsetWidth; el.classList.add("is-new");
  }
}

function flyToCell(i, zoom) {
  if (!S.mapReady) return;
  const o = { center: [S.grid.lon[i], S.grid.lat[i]], zoom: Math.max(S.map.getZoom(), zoom || 12.3), offset: camOffset(),
    pitch: S.view === "3d" ? 58 : 0, bearing: S.map.getBearing(), speed: 0.9, curve: 1.3, essential: true };
  if (REDUCED) o.duration = 0; // a duration key set to undefined becomes NaN inside flyTo
  S.map.flyTo(o);
}

function flyCity() {
  if (!S.mapReady) return;
  const { bbox } = S.meta;
  S.map.fitBounds([[bbox[1], bbox[0]], [bbox[3], bbox[2]]], { padding: camPad(), pitch: S.view === "3d" ? PITCH_3D : 0,
    bearing: S.view === "3d" ? BEARING_3D : 0, duration: REDUCED ? 0 : 1600 });
}

/* ---------- The time dock ---------- */
function drawTrack() {
  const t = S.meta.times, n = t.length, k0 = S.meta.k0, W = 1000, H = 30;
  const max = Math.max(...S.cityMean, S.meta.threshold) * 1.08;
  const x = (k) => (k / (n - 1)) * W, y = (v) => H - (v / max) * (H - 3);
  const line = S.cityMean.map((v, k) => `${k ? "L" : "M"}${x(k).toFixed(1)},${y(v).toFixed(1)}`).join("");
  const ep = episodeRange();
  $("trackArt").setAttribute("viewBox", `0 0 ${W} ${H}`);
  $("trackArt").innerHTML = `
    <defs><linearGradient id="tg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${INK}" stop-opacity=".16"/><stop offset="1" stop-color="${INK}" stop-opacity=".02"/></linearGradient></defs>
    <rect x="0" y="0" width="${x(k0)}" height="${H}" fill="#f1f1ed"/>
    ${ep ? `<rect x="${x(ep[0])}" y="0" width="${Math.max(6, x(ep[1]) - x(ep[0]))}" height="${H}" fill="${RED}" fill-opacity=".12"/>
           <line x1="${x(ep[0])}" x2="${Math.max(x(ep[0]) + 6, x(ep[1]))}" y1="1" y2="1" stroke="${RED}" stroke-width="2" vector-effect="non-scaling-stroke"/>` : ""}
    <line x1="0" x2="${W}" y1="${y(S.meta.threshold)}" y2="${y(S.meta.threshold)}" stroke="${RED}" stroke-opacity=".5" stroke-dasharray="4 4" vector-effect="non-scaling-stroke"/>
    <path d="${line}L${W},${H}L0,${H}Z" fill="url(#tg)"/>
    <path d="${line}" fill="none" stroke="${INK}" stroke-width="1.4" vector-effect="non-scaling-stroke" stroke-linejoin="round"/>
    <line id="nowLine" x1="${x(k0)}" x2="${x(k0)}" y1="0" y2="${H}" stroke="${INK}" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"/>`;
  let prevH = 99, ticks = "";
  t.forEach((ti, k) => {
    const h = +hm(ti.ist).slice(0, 2), pct = (k / (n - 1)) * 100;
    if (h < prevH && k > 0) ticks += `<span class="day" style="left:${pct}%">${dayOf(ti.ist)}</span>`;
    else if (h % 6 === 0 && Math.abs(k - k0) > 3) ticks += `<span class="h" style="left:${pct}%">${String(h).padStart(2, "0")}</span>`;
    prevH = h;
  });
  ticks += `<span class="now" style="left:${(k0 / (n - 1)) * 100}%">now</span>`;
  $("trackTicks").innerHTML = ticks;
}

function render(animate) {
  const t = S.meta.times[S.k];
  $("timeLabel").innerHTML = S.k === S.meta.k0 && S.issueUtc && issueAge() < 1.5 ? `<b>Now</b><span class="mono">${istNow()}</span>`
    : `<b>${timeText(t)}</b><span class="mono">${esc(t.ist)}</span>`;
  updateCells(animate);
  legend();
  cityCard();
  if (S.cell == null || S.guide) return;
  if (!S.playing) return selectCell(S.cell, true, { refresh: true });
  // while playing, the big number follows every frame; the full panel catches up about once a second
  const el = $("bigNum"); if (el) el.textContent = fmt(S.frames.med[S.k][S.cell]);
  const now = performance.now();
  if (now - (S.lastCellFetch || 0) > 1100) { S.lastCellFetch = now; selectCell(S.cell, true, { refresh: true }); }
}

function legend() {
  const pm = S.layer === "pm";
  if (S.scene) {
    const L = {
      cams: ["Regional forecast only", UNIT, `<div class="steps">${AQI_BANDS.map((b) => `<i style="background:${b[2]}"></i>`).join("")}</div><div class="steps__l"><span>0</span><span>30</span><span>60</span><span>90</span><span>120</span><span>250</span></div>`, "CAMS alone, before any station or road detail."],
      road: ["Busy-road index", "0–100", `<div class="ramp" style="background:linear-gradient(90deg,${ROAD_STOPS.map(([v, c]) => `rgb(${c}) ${v * 100}%`).join(",")})"></div><div class="ticks"><span>quiet</span><span>busiest</span></div>`, "Main-road length in each square, from OpenStreetMap."],
      stations: ["Station readings", UNIT, `<div class="steps">${AQI_BANDS.map((b) => `<i style="background:${b[2]}"></i>`).join("")}</div><div class="steps__l"><span>0</span><span>30</span><span>60</span><span>90</span><span>120</span><span>250</span></div>`, "Only these squares have a reading. Every other square is flat: unknown."],
      evidence: ["How much comes from stations", "share", `<div class="ramp" style="background:linear-gradient(90deg,${EVID_STOPS.map(([v, c]) => `rgb(${c}) ${v * 100}%`).join(",")})"></div><div class="ticks"><span>0%</span><span>25%</span><span>60%</span><span>100%</span></div>`, "Green squares lean on a nearby station. Pale ones rely on CAMS and roads."],
    }[S.scene];
    $("legend").innerHTML = `<div class="legend__h"><b>${L[0]}</b><span>${L[1]}</span></div>${L[2]}<p>${L[3]}</p>`;
    return;
  }
  const h = S.view === "3d" ? "Height and colour both show it. " : "";
  if (pm) {
    $("legend").innerHTML = `<div class="legend__h"><b>PM2.5 · AQI band</b><span>${UNIT}</span></div>
      <div class="steps">${AQI_BANDS.map((b) => `<i style="background:${b[2]}" title="${b[1]}"></i>`).join("")}</div>
      <div class="steps__l"><span>0</span><span>30</span><span>60</span><span>90</span><span>120</span><span>250</span></div>
      <p>${h}Faded squares have little station evidence. Rings are stations. 60 is India’s 24-hour standard.</p>`;
  } else {
    const max = UNC_STOPS[UNC_STOPS.length - 1][0];
    const grad = UNC_STOPS.map(([v, c]) => `rgb(${c}) ${(v / max) * 100}%`).join(",");
    $("legend").innerHTML = `<div class="legend__h"><b>Uncertainty</b><span>90% range</span></div>
      <div class="ramp" style="background:linear-gradient(90deg,${grad})"></div>
      <div class="ticks"><span>sure</span><span>±15%</span><span>±30%</span><span>±50%</span></div>
      <p>${S.planRatio ? `<b>${S.planAfter ? "After" : "Before"} the new sensors.</b> Numbered pins: suggested sites. ×: the most polluted squares, the simple choice.` : h + "Tall, dark squares are where the model knows least."}</p>`;
  }
}

/* ---------- City now ---------- */
function episodeRange() {
  const ep = S.alertsData?.episode;
  if (!ep) return null;
  const t = S.meta.times, a = t.findIndex((x) => x.ist === ep.start), b = t.findIndex((x) => x.ist === ep.end);
  return a >= 0 ? [a, b >= 0 ? b : a] : null;
}
function cityCard() {
  if (!S.meta) return;
  const k = S.k, v = S.cityMean[k], b = aqiBand(v), el = $("cityCard");
  if (!el.firstChild) {
    el.innerHTML = `<div class="cc__top"><p class="eyebrow" style="margin:0">City mean</p><span class="band" id="ccBand"></span></div>
      <div class="cc__v"><b id="ccNum">0</b><span>${UNIT} PM2.5</span></div>
      <p class="sub" id="ccSub"></p>
      <div class="cc__row"><span class="cc__aqi">AQI <b id="ccAqi">–</b><small id="ccAqiCat"></small></span>
        <span class="cc__wind" id="ccWindBox"><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path id="ccArrow" d="M8 2 12 13 8 10.4 4 13z" fill="currentColor"/></svg><span id="ccWind"></span></span></div>
      <div id="ccEp"></div>`;
  }
  const A = S.meta.aqi[k];
  $("ccAqi").textContent = A.aqi;
  $("ccAqiCat").textContent = `${A.category} · ${POL[A.main]}`;
  $("ccAqi").parentElement.style.setProperty("--b", aqiColour(A.aqi));
  $("ccAqi").parentElement.title = `India’s AQI: the worst of ${Object.entries(A.sub).map(([p, v]) => `${POL[p]} ${v}`).join(", ")}`;
  const w = S.meta.wind[k];
  {
    $("ccArrow").setAttribute("transform", `rotate(${w[1] + 180} 8 8)`); // the arrow points where the air goes
    $("ccWind").textContent = `Wind ${fmt(w[0], 1)} m/s from ${COMPASS_S[Math.round((((w[1] % 360) + 360) % 360) / 45) % 8]}`;
    $("ccWindBox").title = w[0] < 1.5 ? "Light wind: smoke and dust stay where they are made" : "Wind carries pollution away and spreads it out";
    $("ccWindBox").classList.toggle("calm", w[0] < 1.5);
  }
  const band = $("ccBand");
  band.style.setProperty("--b", b[2]); band.textContent = b[1];
  countTo($("ccNum"), v);
  $("ccSub").innerHTML = `<b>${Math.round(S.cityOver[k] * 100)}%</b> of squares above ${S.meta.threshold} · ${esc(timeText(S.meta.times[k]))}`;
  const r = episodeRange(), ep = S.alertsData?.episode;
  let msg = "";
  if (r && ep) {
    const win = `<span style="white-space:nowrap">${dayOf(ep.start)} ${hm(ep.start)}–${hm(ep.end)}</span>`;
    if (k < r[0]) msg = `Episode in <b>${r[0] - k}</b> h · ${win}`;
    else if (k <= r[1]) msg = `Episode under way, until <b>${hm(ep.end)}</b>`;
    else msg = `Episode cleared at <b>${hm(ep.end)}</b>`;
    msg = `<div class="cc__ep"><i></i><span>${msg}</span></div>`;
  } else if (S.alertsData) msg = `<div class="cc__ep" style="--warn:${GREEN};--warn-soft:var(--accent-soft)"><i></i><span>No city-wide episode in the next 48 h</span></div>`;
  $("ccEp").innerHTML = msg;
}

/* ---------- Location ---------- */
function facGroups(c) {
  const g = {};
  c.facilities.forEach((f) => { const key = KIND[f.kind] ? f.kind : "other"; (g[key] = g[key] || []).push(f.name); });
  const extra = c.facility_count - c.facilities.length;
  return `<div class="facgroups">${Object.entries(g).map(([kind, names], j) => `
    <details class="facgroup"${j === 0 && names.length <= 6 ? " open" : ""}><summary><span class="fi"><svg viewBox="0 0 16 16" aria-hidden="true">${KIND[kind][1]}</svg></span>
      ${KIND[kind][0]}<span class="n">${names.length}</span></summary>
      <ul>${names.map((nm) => `<li>${esc(nm)}</li>`).join("")}</ul></details>`).join("")}</div>
    ${extra > 0 ? `<p class="muted small" style="margin-top:8px">and ${plural(extra, "more site", "more sites")} not listed.</p>` : ""}`;
}

async function selectCell(i, keepTab, opts = {}) {
  const prev = S.cell, isNew = prev !== i;
  S.cell = i;
  if (S.mapReady) {
    if (isNew || !opts.refresh) markSelected(i, prev);
    if (opts.fly) flyToCell(i, opts.zoom);
    else if (opts.pan && !S.map.getBounds().contains([S.grid.lon[i], S.grid.lat[i]])) S.map.easeTo({ center: [S.grid.lon[i], S.grid.lat[i]], offset: camOffset(), duration: REDUCED ? 0 : 450 });
  }
  if (!keepTab) { showTab("cell"); if (PHONE()) setSheet("half"); }
  writeUrl();
  // a skeleton only if the answer is slow to come
  const slow = isNew && !opts.refresh ? setTimeout(() => { $("cellEmpty").hidden = true; $("cellBody").hidden = false; $("cellBody").innerHTML = SKEL; }, 160) : null;
  const c = await api(`/api/cell/${i}?k=${S.k}`).finally(() => clearTimeout(slow));
  if (S.cell !== i) return; // a newer selection won
  const band = aqiBand(c.pm25), oldVal = S.shownPm, thr = S.meta.threshold;
  const d = c.drivers, pos = (v) => Math.max(0, v);
  const tot = Math.max(1, d.regional_background + pos(d.station_calibration) + pos(d.road_proximity) + pos(d.local_unexplained));
  const seg = (v, col) => `<span style="width:${(pos(v) / tot) * 100}%;background:${col}"></span>`;
  const kindLabel = c.kind === "forecast" ? "Forecast" : S.stationCells?.has(i) ? "Estimate · a station is in this square" : "Estimate · no station in this square";
  const smax = Math.max(c.hi, thr) * 1.15, P = (v) => `${(v / smax) * 100}%`;
  const conf = c.confidence[0].toUpperCase() + c.confidence.slice(1);
  const drow = (col, name, v) => `<li><i style="background:${col}"></i>${name}<b>${v >= 0 ? "" : "−"}${fmt(Math.abs(v), 1)}</b></li>`;
  $("cellEmpty").hidden = true;
  $("cellBody").hidden = false;
  const w = c.where;
  $("cellBody").innerHTML = `
    <header class="place">
      <span class="place__i">${ICON.map}</span>
      <div><h2 class="place__name">${esc(w.label)}</h2>
        <p>${landmarkText(w) ? landmarkText(w) + " · " : ""}<span class="mono">${coordText(w.lat, w.lon)}</span></p></div>
      <a class="ibtn" href="${gmaps(w.lat, w.lon)}" target="_blank" rel="noopener" aria-label="Open this square in Google Maps (new tab)">Google Maps</a>
    </header>
    <section class="readout" style="--b:${band[2]}">
      <div class="readout__top"><p class="eyebrow" style="margin:0">${kindLabel}</p><span class="band" style="--b:${band[2]}">${band[1]}</span></div>
      <h2 class="big"><b id="bigNum">${fmt(c.pm25)}</b><span>${UNIT}<br>PM2.5</span></h2>
      <p class="sub">${esc(S.meta.times[c.k].ist)} · <span class="aqi" style="--b:${aqiColour(c.aqi.aqi)}">AQI <b>${c.aqi.aqi}</b> ${esc(c.aqi.category)}</span>, mainly ${POL[c.aqi.main]} · PM2.5 alone gives ${c.subindex_rolling24_end} (${fmt(c.pm25_24h)} ${UNIT}, 24 h)</p>
      <div class="rangebar" role="img" aria-label="90% range ${fmt(c.lo)} to ${fmt(c.hi)} ${UNIT}; the standard is ${thr}">
        <div class="rangebar__axis"></div>
        <div class="rangebar__band" style="left:${P(c.lo)};width:calc(${P(c.hi)} - ${P(c.lo)})"></div>
        <div class="rangebar__thr" style="left:${P(thr)}"><span>${thr} std</span></div>
        <div class="rangebar__med" style="left:${P(c.pm25)}"></div>
      </div>
      <div class="rangebar__l"><span>90% range ${fmt(c.lo)}–${fmt(c.hi)}</span><span>${fmt(smax)}</span></div>
      <div class="evid"><span class="pill ${c.confidence}">${conf} local evidence · ${c.local_evidence_pct}%</span>Nearest station <b class="num">${c.nearest_station_km} km</b></div>
    </section>
    <p class="muted small" style="margin:10px 2px 0">${c.aqi.complete ? "AQI is India’s scale: the worst sub-index of PM2.5 for this square and PM10, NO₂, ozone, CO and SO₂ for the region (CAMS, about 45 km)." : "AQI here uses PM2.5 and PM10 only: India’s official AQI needs at least three pollutants."} The band colours this hour’s PM2.5.</p>
    ${outlook(c)}
    <section class="sec">
      <div class="sec__h"><h3>What drives this estimate</h3><span>${UNIT}</span></div>
      <div class="drivers">${seg(d.regional_background, DRIVER.regional)}${seg(d.station_calibration, DRIVER.station)}${seg(d.road_proximity, DRIVER.road)}${seg(d.local_unexplained, DRIVER.local)}</div>
      <ul class="dlist">${drow(DRIVER.regional, "Regional background (CAMS)", d.regional_background)}${drow(DRIVER.station, "Station calibration", d.station_calibration)}
        ${drow(DRIVER.road, "Road proximity", d.road_proximity)}${drow(DRIVER.local, "Local or unexplained", d.local_unexplained)}</ul>
      <p class="muted small" style="margin:8px 0 0">Indicators to inspect, not confirmed sources.</p>
    </section>
    <section class="sec">
      <div class="sec__h"><h3>72 hours here</h3><span>24 estimated · 48 forecast</span></div>
      <div class="chartbox"><canvas id="cellChart" role="img" aria-label="PM2.5 median and 90% range for this square over 72 hours, with the 60 ${UNIT} standard"></canvas></div>
      <div class="chartlegend"><span><i style="background:${INK}"></i>Median</span><span><i class="band"></i>90% range</span><span><i class="dash"></i>Standard (${thr})</span></div>
    </section>
    <section class="sec">
      <div class="sec__h"><h3>Sensitive sites here</h3><span>${plural(c.facility_count, "site", "sites")}</span></div>
      ${c.facilities.length ? facGroups(c) : '<p class="muted small">No schools or health sites mapped here in OpenStreetMap.</p>'}
    </section>`;
  drawCellChart(c);
  S.shownPm = c.pm25;
  if (isNew && !opts.refresh) enter($("cellBody"));
  if (HAS_GSAP && !REDUCED) {
    if (oldVal != null && oldVal !== c.pm25) {
      const o = { v: oldVal };
      gsap.to(o, { v: c.pm25, duration: 0.5, ease: "power2.out", onUpdate: () => { const el = $("bigNum"); if (el) el.textContent = fmt(o.v); } });
    }
    if (isNew && !opts.refresh) gsap.from("#cellBody .drivers span", { scaleX: 0, duration: 0.6, stagger: 0.06, ease: "power3.out", delay: 0.1 });
  }
}

// the next 48 hours in this square, in words a resident can act on
function outlook(c) {
  const T = S.meta.times, k0 = S.meta.k0, thr = S.meta.threshold, med = c.series.med, n = med.length;
  if (n <= k0 + 1) return "";
  let worst = k0 + 1, best = k0 + 1, a = -1, b = -1;
  for (let k = k0 + 1; k < n; k++) {
    if (med[k] > med[worst]) worst = k;
    if (med[k] < med[best]) best = k;
    if (med[k] > thr && (a < 0 || b === k - 1)) { if (a < 0) a = k; b = k; }
  }
  const when = (k) => `${dayOf(T[k].ist)} ${hm(T[k].ist)}`;
  const wb = aqiBand(med[worst]), bb = aqiBand(med[best]);
  let advice;
  if (a >= 0) advice = `<b>Above the ${thr} standard from ${when(a)} to ${hm(T[b].ist)}.</b> Children, older people and anyone with asthma or a heart condition: move exercise and long outdoor time out of this window, and keep windows shut near busy roads.`;
  else if (med[worst] > 30) advice = `<b>No hour above the ${thr} standard.</b> Fine for most people. Sensitive people may notice it around ${when(worst)}.`;
  else advice = `<b>Good air for the whole 48 hours.</b>`;
  return `<section class="sec outlook">
      <div class="sec__h"><h3>Next 48 hours here</h3><span>forecast</span></div>
      <div class="tiles">
        <div class="tile" style="--b:${wb[2]}"><b class="dotv">${fmt(med[worst])}<small> ${UNIT}</small></b>Worst: ${esc(when(worst))}</div>
        <div class="tile" style="--b:${bb[2]}"><b class="dotv">${fmt(med[best])}<small> ${UNIT}</small></b>Cleanest: ${esc(when(best))}</div>
      </div>
      <p class="advice">${advice}</p>
    </section>`;
}

// panel content slides up into place, a few pixels, card after card
function enter(el) {
  if (!el || !HAS_GSAP || REDUCED) return;
  gsap.fromTo(el.children, { y: 10, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.38, stagger: 0.035, ease: "power2.out", clearProps: "transform,opacity,visibility" });
}

const CHART_TIP = { backgroundColor: "#fff", titleColor: INK, bodyColor: INK, borderColor: "#e6e6e1", borderWidth: 1, padding: 10, displayColors: false };
if (typeof Chart !== "undefined") {
  Chart.defaults.font.family = "'Reddit Sans', system-ui, sans-serif";
  Chart.defaults.font.size = 11;
  Chart.defaults.color = MUTED;
}
function drawCellChart(c) {
  if (typeof Chart === "undefined") return;
  const T = S.meta.times, thr = S.meta.threshold, now = S.meta.k0, cur = S.k;
  const scene = { id: "scene",
    beforeDatasetsDraw(ch) {
      const { ctx, chartArea: a, scales: { x } } = ch, px = x.getPixelForValue(now);
      ctx.save(); ctx.fillStyle = "#f6f6f2"; ctx.fillRect(a.left, a.top, px - a.left, a.bottom - a.top);
      ctx.fillStyle = MUTED; ctx.font = "600 10px 'Reddit Sans', system-ui";
      ctx.fillText("ESTIMATED", a.left + 6, a.top + 12); ctx.fillText("FORECAST", px + 6, a.top + 12); ctx.restore();
    },
    afterDraw(ch) {
      const { ctx, chartArea: a, scales: { x, y } } = ch;
      ctx.save();
      const ty = y.getPixelForValue(thr);
      ctx.fillStyle = RED; ctx.font = "600 10px 'JetBrains Mono', monospace"; ctx.textAlign = "right";
      ctx.fillText(`${thr} standard`, a.right - 2, ty - 4);
      [[now, INK, [4, 3]], [cur, GREEN, []]].forEach(([i, col, dash]) => {
        const px = x.getPixelForValue(i); ctx.strokeStyle = col; ctx.setLineDash(dash); ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(px, a.top); ctx.lineTo(px, a.bottom); ctx.stroke(); });
      const act = ch.tooltip?.getActiveElements?.() || [];
      if (act.length) { // the crosshair
        const px = act[0].element.x; ctx.setLineDash([]); ctx.strokeStyle = "rgba(29,31,30,.35)";
        ctx.beginPath(); ctx.moveTo(px, a.top); ctx.lineTo(px, a.bottom); ctx.stroke();
      }
      ctx.restore();
    } };
  const fillBand = (ctx) => {
    const { chart } = ctx, a = chart.chartArea;
    if (!a) return "rgba(11,107,67,.16)";
    const g = chart.ctx.createLinearGradient(0, a.top, 0, a.bottom);
    g.addColorStop(0, "rgba(11,107,67,.28)"); g.addColorStop(1, "rgba(11,107,67,.06)");
    return g;
  };
  if (S.chart) S.chart.destroy();
  S.chart = new Chart($("cellChart"), {
    type: "line",
    data: { labels: T.map((t) => t.offset_h), datasets: [
      { data: c.series.lo, borderWidth: 0, pointRadius: 0, pointHoverRadius: 0, fill: false },
      { data: c.series.hi, borderWidth: 0, pointRadius: 0, pointHoverRadius: 0, fill: "-1", backgroundColor: fillBand, label: "90% range" },
      { data: c.series.med, borderColor: INK, borderWidth: 2, pointRadius: 0, pointHoverRadius: 4, pointHoverBackgroundColor: INK, tension: 0.25, label: "Median" },
      { data: T.map(() => thr), borderColor: RED, borderDash: [5, 4], borderWidth: 1, pointRadius: 0, pointHoverRadius: 0, label: "Standard" },
    ] },
    options: { animation: false, maintainAspectRatio: false, interaction: { mode: "index", intersect: false },
      plugins: { legend: { display: false },
        tooltip: { ...CHART_TIP, filter: (it) => it.datasetIndex === 2, titleFont: { weight: "600" }, bodyFont: { family: "'JetBrains Mono', monospace" },
          callbacks: { title: (it) => T[it[0].dataIndex].ist,
                       label: (it) => `${fmt(it.raw)} ${UNIT} (90%: ${fmt(c.series.lo[it.dataIndex])}–${fmt(c.series.hi[it.dataIndex])})` } } },
      scales: { x: { grid: { display: false }, border: { color: "#e6e6e1" },
                     ticks: { autoSkip: false, maxRotation: 0, callback: (v, i) => { const o = T[i].offset_h; return o % 12 ? "" : o === 0 ? "now" : (o > 0 ? "+" : "−") + Math.abs(o) + " h"; } } },
                y: { beginAtZero: true, grid: { color: "#efefeb" }, border: { display: false }, ticks: { maxTicksLimit: 5 } } } },
    plugins: [scene],
  });
}

function cityStats() {
  const k = S.meta.k0, ev = S.frames.evid[k], n = ev.length;
  const low = ev.filter((v) => v < 0.25).length;
  const peak = Math.max(...S.frames.med.slice(k + 1).map((r) => Math.max(...r)));
  const w = S.meta.wind[k];
  $("cityStats").innerHTML = `
    <div class="tile"><b>${n}</b>1 km squares estimated</div>
    <div class="tile"><b>${S.meta.n_stations}</b>stations used</div>
    <div class="tile"><b>${Math.round((low / n) * 100)}<small>%</small></b>of the city has little station evidence</div>
    <div class="tile warn"><b>${fmt(peak)}</b>${UNIT}, highest forecast in 48 h</div>
    <div class="tile"><b>${S.meta.n_facilities.toLocaleString("en-IN")}</b>schools and health sites mapped</div>
    <div class="tile"><b>${fmt(w[0], 1)}<small> m/s</small></b>wind from the ${compass(w[1])}</div>`;
}

/* ---------- Warnings ---------- */
function names(x) {
  const cut = (s) => (s.length > 34 ? s.slice(0, 32).trimEnd() + "…" : s);
  const top = x.facilities.slice(0, 2).map((f) => esc(cut(f.name))).join(", ");
  return x.facility_count > 2 ? `${top} <span>+${x.facility_count - 2}</span>` : top;
}
async function loadAlerts(filter = "ALL") {
  S.alertsCache = S.alertsCache || {};
  const a = S.alertsCache[filter] || (S.alertsCache[filter] =
    await api("/api/alerts?limit=80" + (filter === "ALL" ? "" : "&tier=" + filter)));
  S.alertsData = a;
  if (filter === "ALL") $("alertCount").textContent = a.counts.WARNING;
  const list = a.alerts, label = { ALL: "All", WARNING: "Warnings", VERIFY: "Verify" }, ep = a.episode;
  let epHtml = "";
  if (ep) {
    const r = episodeRange(), k0 = S.meta.k0, n = S.meta.times.length - 1, P = (k) => ((k - k0) / (n - k0)) * 100;
    epHtml = `<section class="episode">
      <div class="episode__h">City-wide episode<span>${esc(dayOf(ep.start))} ${hm(ep.start)}–${hm(ep.end)}</span></div>
      ${r ? `<div class="episode__bar"><i style="left:${P(r[0])}%;width:${Math.max(2, P(r[1]) - P(r[0]))}%"></i><u style="left:0"></u></div>
             <div class="episode__l"><span>now</span><span>+24 h</span><span>+48 h</span></div>` : ""}
      <p>Up to <b>${ep.peak_fraction_pct}%</b> of the city above ${S.meta.threshold} ${UNIT}, starting in <b>${ep.lead_h} h</b>. ${esc(ep.message)}</p></section>`;
  }
  $("tab-alerts").innerHTML = `
    <p class="eyebrow">Next 48 hours</p>
    <h2>Warnings for schools and hospitals</h2>
    <div class="tiles tiles--3">
      <div class="tile warn"><b>${a.counts.WARNING.toLocaleString("en-IN")}</b>warnings: likely above ${S.meta.threshold} (50% chance or more)</div>
      <div class="tile verify"><b>${a.counts.VERIFY.toLocaleString("en-IN")}</b>verify: possible (5–50% chance), check first</div>
      <div class="tile"><b>${a.counts.facilities_covered.toLocaleString("en-IN")}</b>sites covered</div>
    </div>
    ${epHtml}
    <div class="filters seg" role="group" aria-label="Filter warnings">${["ALL", "WARNING", "VERIFY"].map((f) =>
      `<button class="seg__btn${f === filter ? " is-on" : ""}" type="button" data-action="filter" data-f="${f}" aria-pressed="${f === filter}">${label[f]}</button>`).join("")}</div>
    <p class="muted small">The top ${list.length} by risk to vulnerable people.</p>
    ${list.length ? list.map((x) => `
      <article class="card ${x.tier}">
        <div class="alert">
          <div class="row" style="justify-content:flex-start"><span class="pill ${x.tier}">${x.tier === "WARNING" ? "Warning" : "Verify"}</span>
            <span class="muted small num">in ${x.lead_h} h · ${esc(dayOf(x.start))} ${hm(x.start)}–${hm(x.end)}</span></div>
          <div class="alert__peak"><b>${fmt(x.peak)}</b><small>peak · ${fmt(x.peak_lo)}–${fmt(x.peak_hi)}</small></div>
          <p class="hot__where">${ICON.map}${esc(S.grid.names?.[x.cell] || "")}</p>
          <p class="names">${names(x)}</p>
        </div>
        <div class="actions">
          <button class="ibtn" type="button" data-action="zoom" data-cell="${x.cell}" aria-label="Show on map">${ICON.map}Map</button>
          <button class="ibtn" type="button" data-action="adv" data-id="${x.id}" data-lang="en" aria-label="Copy the advisory in English">${ICON.copy}Advisory</button>
          <button class="ibtn" type="button" data-action="adv" data-id="${x.id}" data-lang="kn" aria-label="Copy the advisory in Kannada"><span lang="kn">ಕನ್ನಡ</span></button>
          <span class="pill ${x.tier}" style="margin-left:auto" title="Chance PM2.5 goes above ${S.meta.threshold} at the peak hour">${Math.round(x.chance * 100)}% chance</span>
        </div>
        <div class="adv" id="adv-${x.id}" hidden></div>
      </article>`).join("")
      : `<p class="empty">No ${filter === "VERIFY" ? "verify requests" : "warnings"} in this forecast run.
           <button class="btn btn--link" type="button" data-action="filter" data-f="ALL">Show all</button></p>`}`;
  if (filter !== "ALL" || S.alertsShown) enter($("tab-alerts"));
  S.alertsShown = true;
}

async function copyAdv(id, lang) {
  const x = S.alertsData.alerts.find((a) => a.id === id);
  const txt = x.advisory[lang];
  const box = $("adv-" + id);
  box.hidden = false;
  box.lang = lang;
  box.textContent = txt + (lang === "kn" ? "\n" + x.advisory.kn_note : "");
  try { await navigator.clipboard.writeText(txt); toast(lang === "kn" ? "Kannada advisory copied" : "Advisory copied"); }
  catch { toast("Shown below the card: copy it by hand"); }
}

/* ---------- Hotspots ---------- */
function spark(cell, col) {
  const s = S.frames.med.map((r) => r[cell]), n = s.length, W = 96, H = 34, max = Math.max(...s, S.meta.threshold) * 1.1, k0 = S.meta.k0;
  const x = (k) => (k / (n - 1)) * W, y = (v) => H - (v / max) * H;
  const d = s.map((v, k) => `${k ? "L" : "M"}${x(k).toFixed(1)},${y(v).toFixed(1)}`).join("");
  return `<svg viewBox="0 0 ${W} ${H}" aria-hidden="true"><line x1="0" x2="${W}" y1="${y(S.meta.threshold)}" y2="${y(S.meta.threshold)}" stroke="${RED}" stroke-opacity=".45" stroke-dasharray="2 2"/>
    <line x1="${x(k0)}" x2="${x(k0)}" y1="0" y2="${H}" stroke="#d3d3cd"/>
    <path d="${d}" fill="none" stroke="${col}" stroke-width="1.6" stroke-linejoin="round"/><circle cx="${x(k0)}" cy="${y(s[k0])}" r="2.5" fill="${INK}"/></svg>`;
}
async function loadHotspots() {
  const h = await api("/api/hotspots");
  const max = Math.max(...h.map((x) => x.pm25), 1);
  $("tab-hot").innerHTML = `
    <p class="eyebrow">Right now</p>
    <h2>Hotspots to inspect</h2>
    <p class="lead">The highest estimated PM2.5, one per area, with its 72 hours. Drivers are indicators for inspection, not proven sources.</p>
    ${h.length ? h.map((x, i) => { const b = aqiBand(x.pm25); return `<article class="card hot">
      <span class="hot__rank">${String(i + 1).padStart(2, "0")}</span>
      <div class="hot__v"><b>${fmt(x.pm25)}</b><small>${UNIT}</small> <span class="band" style="--b:${b[2]}">${b[1]}</span></div>
      ${spark(x.cell, b[2])}
      <div class="hot__bar"><i style="width:${(x.pm25 / max) * 100}%;background:${b[2]}"></i></div>
      <p class="hot__where">${ICON.map}${esc(x.where || S.grid.names?.[x.cell] || "")}</p>
      <p class="hot__more">90% range ${fmt(x.lo)}–${fmt(x.hi)} · road proximity ${x.drivers.road_proximity < 0 ? "−" : "+"}${fmt(Math.abs(x.drivers.road_proximity), 1)} · ${plural(x.facilities, "sensitive site", "sensitive sites")} · nearest station ${x.nearest_station_km} km</p>
      <div class="hot__act"><span>${esc(x.suggested_action)}</span>
        <button class="ibtn" type="button" data-action="zoom" data-cell="${x.cell}" aria-label="Show hotspot ${i + 1} on the map">${ICON.map}Map</button></div></article>`; }).join("")
      : '<p class="empty">No hotspots in this run.</p>'}`;
  if (!$("tab-hot").hidden) enter($("tab-hot"));
}

/* ---------- Sensor planner ---------- */
const SITE_I = {
  school: KIND.school[1], hospital: KIND.hospital[1],
  station: '<circle cx="8" cy="8" r="4.5" fill="none" stroke="currentColor" stroke-width="2"/>',
  air: '<path d="M2 6h8.5a2 2 0 1 0-2-2M2 10h11a2 2 0 1 1-2 2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
};
const inr = (n) => "₹" + Math.round(n).toLocaleString("en-IN");
function planCost() {
  const k = +$("kInput").value, u = S.meta?.sensor_unit_cost_inr || 60000;
  $("kCost").textContent = `${inr(k * u)} at about ${inr(u)} each`;
}
function pchart(key, el, cfg) { if (S[key]) S[key].destroy(); S[key] = typeof Chart === "undefined" ? null : new Chart(el, cfg); }

// before any plan: how far each square is from the nearest station, and how many the map is unsure about
function planIntro() {
  const d = S.grid.nearest_station_km, n = d.length, ev = S.frames.evid[S.meta.k0];
  const low = ev.filter((v) => v < 0.25).length, far = Math.max(...d);
  const bins = [[0, 1, "under 1"], [1, 2, "1–2"], [2, 3, "2–3"], [3, 5, "3–5"], [5, 99, "over 5"]];
  const cnt = bins.map(([a, b]) => d.filter((v) => v >= a && v < b).length);
  $("planIntro").innerHTML = `
    <div class="tiles tiles--3">
      <div class="tile"><b>${S.meta.n_stations}</b>stations measure the air</div>
      <div class="tile warn"><b>${Math.round((low / n) * 100)}<small>%</small></b>of squares the map is unsure about (${low} of ${n})</div>
      <div class="tile"><b>${fmt(far, 1)}<small> km</small></b>from the furthest square to a station</div>
    </div>
    <div class="sec__h" style="margin-top:16px"><h3>How far each square is from a station</h3><span>squares</span></div>
    <div class="chartbox chartbox--xs"><canvas id="pDist" role="img" aria-label="Squares by distance to the nearest station: ${bins.map((b, i) => `${b[2]} km ${cnt[i]}`).join(", ")}"></canvas></div>
    <p class="small muted" style="margin-top:6px">Squares more than 2 km from a station rely mostly on the regional forecast and roads. Those are the blind spots.</p>`;
  pchart("pDistC", $("pDist"), { type: "bar",
    data: { labels: bins.map((b) => b[2] + " km"), datasets: [{ data: cnt, borderRadius: 4, backgroundColor: bins.map((b) => (b[0] >= 2 ? "#e9a23b" : "#5aa77d")) }] },
    options: { animation: REDUCED ? false : { duration: 600 }, maintainAspectRatio: false, plugins: { legend: { display: false },
      tooltip: { ...CHART_TIP, callbacks: { label: (it) => `${it.raw} squares` } } },
      scales: { x: { grid: { display: false } }, y: { grid: { color: "#efefeb" }, border: { display: false }, ticks: { maxTicksLimit: 4 } } } } });
}

function setPlanView(after) {
  S.planAfter = after;
  document.querySelectorAll("[data-planview]").forEach((b) => { const on = (b.dataset.planview === "after") === after; b.classList.toggle("is-on", on); b.setAttribute("aria-checked", on); });
  render(true);
}

async function runPlan(ev) {
  const btn = $("planBtn"), seq = (S.planSeq = (S.planSeq || 0) + 1), fromButton = !!ev?.type;
  btn.disabled = true; btn.textContent = "Finding the best sites…";
  try {
    const body = { k: +$("kInput").value, vuln_emphasis: +$("vInput").value, pollution_emphasis: +$("pInput").value };
    const p = await api("/api/plan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (seq !== S.planSeq) return; // a newer request won
    S.planRatio = p.sd_ratio_after; S.planAfter = true;
    $("planStale").hidden = true; btn.classList.remove("is-stale");
    clearMarkers();
    if (S.mapReady) {
      const add = (s, cls, html, title, d, onClick) => {
        const el = document.createElement("div");
        el.className = cls; el.innerHTML = html; el.title = title; el.style.animationDelay = d + "ms";
        const mk = new maplibregl.Marker({ element: el, anchor: "bottom" }).setLngLat([s.lon, s.lat]).addTo(S.map);
        if (onClick) {
          el.style.cursor = "pointer"; el.tabIndex = 0; el.setAttribute("role", "button"); el.setAttribute("aria-label", title);
          el.addEventListener("click", (e) => { e.stopPropagation(); onClick(mk); });
          el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onClick(mk); } });
        }
        mk._at = { ll: [s.lon, s.lat], cell: s.cell != null ? s.cell : cellAt(s.lat, s.lon), mast: true };
        S.planMarkers.push(mk);
      };
      p.sites.forEach((s, j) => add(s, "site-icon", `<span><b>${s.rank}</b></span>`, `Sensor site ${s.rank}: ${s.where?.label || ""}`, 120 * j,
        (mk) => sitePopup(mk, s, `Sensor site ${s.rank}`, `Removes <b>${s.gain_pct}%</b> of the city’s blind-spot risk · nearest station ${s.nearest_station_km} km`, s.rank)));
      setMasts(p.sites.map((x) => ({ ...x, kind: "site" })).concat(p.naive_sites.map((x) => ({ ...x, kind: "naive" }))));
      p.naive_sites.forEach((s, j) => add(s, "naive-icon", "<span>×</span>", `The simple choice: ${s.where?.label || "a most polluted square"}`, 120 * (p.sites.length + j),
        (mk) => sitePopup(mk, s, "The simple choice", `One of the most polluted squares: ${fmt(s.pm25_24h)} ${UNIT} over 24 h, but only ${s.nearest_station_km} km from a station`)));
      if (!S.planFramed) {
        const b = new maplibregl.LngLatBounds();
        p.sites.concat(p.naive_sites).forEach((s) => b.extend([s.lon, s.lat]));
        const pad = camPad();
        S.map.fitBounds(b, { padding: { top: pad.top + 40, bottom: pad.bottom + 30, left: pad.left + 30, right: pad.right + 30 }, maxZoom: 11.3,
          pitch: S.view === "3d" ? PITCH_3D : 0, bearing: S.view === "3d" ? BEARING_3D : 0, duration: REDUCED ? 0 : 1400 });
        S.planFramed = true; // later re-plans keep the camera where the user left it
      }
    }
    setLayer("unc");
    const u = p.summary, K = p.K;
    const better = p.naive_reduction_pct > 0 ? (p.ewu_reduction_pct / p.naive_reduction_pct).toFixed(1) + "×" : "far";
    const top = Math.max(p.ewu_reduction_pct, p.naive_reduction_pct, 1);
    const fact = (i, txt) => `<li><svg viewBox="0 0 16 16" aria-hidden="true">${SITE_I[i]}</svg><span>${txt}</span></li>`;
    $("planOut").innerHTML = `
      <section class="planres">
        <p class="eyebrow">Your plan</p>
        <p class="planres__h">${plural(K, "new sensor", "new sensors")} would remove <b>${p.ewu_reduction_pct}%</b> of the city’s blind-spot risk.</p>
        <div class="tiles tiles--3">
          <div class="tile win"><b>${u.low_evidence_before}<small> → </small>${u.low_evidence_after}</b>squares the map is unsure about</div>
          <div class="tile"><b>${u.facilities_gaining_evidence.toLocaleString("en-IN")}</b>schools and health sites get a sensor nearby</div>
          <div class="tile"><b>${inr(p.cost_inr)}</b>at about ${inr(p.unit_cost_assumption_inr)} a sensor</div>
        </div>
        <div class="ba"><span>The map shows the city</span>
          <div class="seg" role="radiogroup" aria-label="Map before or after the new sensors">
            <button class="seg__btn" type="button" role="radio" aria-checked="false" data-planview="before">Before</button>
            <button class="seg__btn is-on" type="button" role="radio" aria-checked="true" data-planview="after">After</button>
          </div></div>
        <p class="muted small">Tall, dark columns are squares the map is unsure about. Switch between Before and After: they drop around the numbered pins.</p>
      </section>
      <section class="sec">
        <div class="sec__h"><h3>Risk removed by number of sensors</h3><span>% of city risk · up to ${p.curve.plan.length}</span></div>
        <div class="chartbox chartbox--sm"><canvas id="pCurve" role="img" aria-label="Blind-spot risk removed with 1 to ${p.curve.plan.length} sensors: ${p.curve.plan.map((v, i) => `${i + 1}: ${v}%`).join(", ")}"></canvas></div>
        <div class="chartlegend"><span><i style="background:${GREEN}"></i>This plan (${K} chosen)</span><span><i class="dash grey"></i>Most polluted squares</span></div>
        <p class="small" style="margin-top:8px">The first sensor removes <b>${p.curve.plan[0]}%</b>${K > 1 ? `; sensor ${K} adds <b>${fmt(p.curve.plan[K - 1] - p.curve.plan[K - 2], 1)}%</b>` : ""}. Each extra sensor helps a little less, because it shares ground with the ones already placed.</p>
      </section>
      <section class="sec">
        <div class="sec__h"><h3>How sure the map is, square by square</h3><span>squares</span></div>
        <div class="chartbox chartbox--sm"><canvas id="pHist" role="img" aria-label="Squares by the width of their 90% range, before and after the new sensors"></canvas></div>
        <div class="chartlegend"><span><i style="background:#c9ccc7"></i>Before</span><span><i style="background:${GREEN}"></i>After</span></div>
        <p class="small" style="margin-top:8px">Each bar counts squares by how wide their 90% range is. Narrower is surer. After the sensors, squares move to the left.</p>
      </section>
      <section class="sec">
        <div class="sec__h"><h3>Better than the simple choice</h3><span>same ${plural(K, "sensor", "sensors")}</span></div>
        <div class="cmp" role="img" aria-label="Blind-spot risk removed: this plan ${p.ewu_reduction_pct}%, the most polluted squares ${p.naive_reduction_pct}%">
          <div class="cmp__row"><span>This plan</span><div class="cmp__bar"><i style="width:${(p.ewu_reduction_pct / top) * 100}%"></i></div><b>${p.ewu_reduction_pct}%</b></div>
          <div class="cmp__row naive"><span>Most polluted (×)</span><div class="cmp__bar"><i style="width:${(p.naive_reduction_pct / top) * 100}%"></i></div><b>${p.naive_reduction_pct}%</b></div>
        </div>
        <p class="small">The simple choice puts sensors on the ${K} most polluted squares (× on the map). ${u.mean_station_km_naive < u.mean_station_km_sites
          ? `Those sit only <b>${u.mean_station_km_naive} km</b> from a station on average, so the map already knows them well. This plan’s sites are <b>${u.mean_station_km_sites} km</b> away, in real blind spots.`
          : `This plan looks past pollution alone to where the map is least sure.`} It removes <b>${better}</b> as much risk.</p>
      </section>
      <section class="sec">
        <div class="sec__h"><h3>The sites, best first</h3><span>tap a pin to jump here</span></div>
        ${p.sites.map((s) => `<article class="card site" id="site-${s.rank}">
          <span class="site__n"><b>${s.rank}</b></span>
          <div>
            <div class="row"><b>${esc(s.where?.label || "Site " + s.rank)}</b><span class="pill high">−${s.gain_pct}% risk</span></div>
            <p class="sitewhere">${landmarkText(s.where)}${s.where?.landmark ? " · " : ""}<span class="mono">${coordText(s.lat, s.lon)}</span></p>
            <div class="sitebar" role="img" aria-label="Share of this plan's risk removal: ${Math.round((s.gain_pct / p.ewu_reduction_pct) * 100)}%"><i style="width:${(s.gain_pct / Math.max(...p.sites.map((x) => x.gain_pct))) * 100}%"></i><span>${Math.round((s.gain_pct / p.ewu_reduction_pct) * 100)}% of this plan’s gain</span></div>
            <ul class="sitefacts">
              ${fact("school", `<b>${s.schools_1_5km}</b> schools within 1.5 km`)}
              ${fact("hospital", `<b>${s.health_1_5km}</b> hospitals and clinics`)}
              ${fact("station", `nearest station <b>${s.nearest_station_km} km</b> away`)}
              ${fact("air", `forecast <b>${fmt(s.pm25_24h)}</b> ${UNIT} over 24 h`)}
            </ul>
            <div class="row" style="margin-top:8px"><span class="muted small">Needs a site visit: power, safety, siting rules</span>
              <button class="ibtn" type="button" data-action="zoom" data-cell="${s.cell}" aria-label="Show site ${s.rank} on the map">${ICON.map}Map</button></div>
          </div></article>`).join("")}
      </section>
      <details class="fine">
        <summary>What “blind-spot risk” means</summary>
        <p class="small">For each square: how unsure the map is (the width of its 90% range), multiplied by how much that square matters: more for schools and hospitals, and for dirtier air, as set above. Added up over the whole city, that is the blind-spot risk.</p>
        <p class="small">A new sensor removes most of the risk in its own square and part of it around, further along the wind. The planner picks the site that removes the most, then repeats with that sensor in place.</p>
        <p class="small muted">Method: ${esc(p.method)}.</p>
      </details>
      <button class="btn btn--ghost btn--sm" type="button" data-action="clearplan" style="margin-top:14px">Clear the plan</button>`;
    enter($("planOut"));
    planCharts(p);
    if (fromButton) $("tab-plan").scrollTo({ top: $("planOut").offsetTop - 12, behavior: REDUCED ? "auto" : "smooth" }); // show the result, not the form
    if (HAS_GSAP && !REDUCED) gsap.from("#planOut .cmp__bar i, #planOut .sitebar i", { scaleX: 0, duration: 0.8, stagger: 0.08, ease: "power3.out" });
  } catch (e) {
    $("planOut").innerHTML = `<p class="muted">The planner didn’t run (${esc(e.message)}). Check that the server is running, then try again.</p>`;
  } finally { btn.disabled = false; btn.textContent = S.planRatio ? "Update the plan" : "Find the best sites"; }
}

function planCharts(p) {
  const K = p.K, u = p.unit_cost_assumption_inr, anim = REDUCED ? false : { duration: 700 };
  pchart("pCurveC", $("pCurve"), { data: { labels: p.curve.plan.map((_, i) => String(i + 1)), datasets: [
      { type: "bar", data: p.curve.plan, borderRadius: 4, backgroundColor: p.curve.plan.map((_, i) => (i < K ? GREEN : "#cfe9da")), label: "This plan", order: 2 },
      { type: "line", data: p.curve.naive, borderColor: "#9aa09b", borderDash: [4, 3], borderWidth: 1.5, pointRadius: 2, pointBackgroundColor: "#9aa09b", label: "Most polluted squares", order: 1 }] },
    options: { animation: anim, maintainAspectRatio: false, interaction: { mode: "index", intersect: false },
      plugins: { legend: { display: false }, tooltip: { ...CHART_TIP, callbacks: {
        title: (it) => `${plural(+it[0].label, "sensor", "sensors")} · ${inr(+it[0].label * u)}`,
        label: (it) => `${it.dataset.label}: ${it.raw}% removed` } } },
      scales: { x: { grid: { display: false }, title: { display: true, text: "sensors", color: MUTED, font: { size: 10.5 } } },
                y: { beginAtZero: true, grid: { color: "#efefeb" }, border: { display: false }, ticks: { maxTicksLimit: 5, callback: (v) => v + "%" } } } } });
  const k0 = S.meta.k0, sd = S.frames.sd[k0], pct = (x) => (Math.exp(1.645 * x) - 1) * 100;
  const bRaw = sd.map(pct), aRaw = sd.map((x, i) => pct(x * p.sd_ratio_after[i]));
  const sorted = [...bRaw].sort((a, b) => a - b), q = (f) => sorted[Math.floor(f * (sorted.length - 1))];
  const lo = Math.floor(q(0.1)), hi = Math.ceil(q(0.95)), step = Math.max(1, Math.round((hi - lo) / 4));
  const edges = [lo, lo + step, lo + 2 * step, lo + 3 * step];
  const bins = [[-1, edges[0], `under ${edges[0]}%`], ...edges.slice(0, 3).map((e, i) => [e, edges[i + 1], `${e}–${edges[i + 1]}%`]), [edges[3], 1e9, `over ${edges[3]}%`]];
  const count = (arr) => bins.map(([a, b]) => arr.filter((v) => v >= a && v < b).length);
  const before = count(bRaw), after = count(aRaw);
  pchart("pHistC", $("pHist"), { type: "bar",
    data: { labels: bins.map((b) => "±" + b[2]), datasets: [
      { data: before, backgroundColor: "#c9ccc7", borderRadius: 4, label: "Before" },
      { data: after, backgroundColor: GREEN, borderRadius: 4, label: "After" }] },
    options: { animation: anim, maintainAspectRatio: false, interaction: { mode: "index", intersect: false },
      plugins: { legend: { display: false }, tooltip: { ...CHART_TIP, callbacks: { label: (it) => `${it.dataset.label}: ${it.raw} squares` } } },
      scales: { x: { grid: { display: false }, ticks: { font: { size: 10.5 } } }, y: { grid: { color: "#efefeb" }, border: { display: false }, ticks: { maxTicksLimit: 4 } } } } });
}

// a 160 m square pillar on each site
function setMasts(sites) {
  if (!S.mapReady) return;
  const d = 0.00072, dl = d / Math.cos((S.meta.bbox[0] * Math.PI) / 180);
  const fs = sites.map((x, j) => ({ type: "Feature", properties: { id: j, kind: x.kind },
    geometry: { type: "Polygon", coordinates: [[[x.lon - dl, x.lat - d], [x.lon + dl, x.lat - d], [x.lon + dl, x.lat + d], [x.lon - dl, x.lat + d], [x.lon - dl, x.lat - d]]] } }));
  S.map.getSource("masts").setData({ type: "FeatureCollection", features: fs });
  S.masts = fs.map((f) => f.properties.id);
  applyHeights();
}

// a planned site's location: its area, a landmark, the coordinates and a Google Maps link
function sitePopup(mk, s, title, line, rank) {
  S.sitePop?.pop.remove();
  const w = s.where || { label: "Bengaluru", lat: s.lat, lon: s.lon };
  const pop = new maplibregl.Popup({ closeButton: true, closeOnClick: true, className: "mpop sitepop", maxWidth: "290px", anchor: "bottom" })
    .setLngLat([s.lon, s.lat])
    .setHTML(`<p class="eyebrow">${esc(title)}</p><b class="sp__name">${esc(w.label)}</b>
      ${landmarkText(w) ? `<span>${landmarkText(w)}</span>` : ""}
      <span class="mono">${coordText(s.lat, s.lon)}</span>
      <span class="sp__line">${line}</span>
      <div class="sp__acts"><a class="ibtn" href="${gmaps(s.lat, s.lon)}" target="_blank" rel="noopener">${ICON.map}Google Maps</a>
        ${rank ? `<button class="ibtn" type="button" data-sitecard="${rank}">Details</button>` : ""}</div>`)
    .addTo(S.map);
  S.sitePop = { pop, mk };
  liftMarkers();
  // keep the card clear of the side panel and the floating cards: move the map if the pin is near an edge
  const o = mk.getOffset(), pt = S.map.project([s.lon, s.lat]), x = pt.x + o.x, y = pt.y + o.y, pad = camPad(), cv = S.map.getCanvas();
  if (x < pad.left + 150 || x > cv.clientWidth - pad.right - 150 || y < pad.top + 230 || y > cv.clientHeight - pad.bottom - 10)
    S.map.easeTo({ center: [s.lon, s.lat], offset: [camOffset()[0], camOffset()[1] + 110], duration: REDUCED ? 0 : 600 });
  pop.getElement().querySelector("[data-sitecard]")?.addEventListener("click", () => {
    const card = $("site-" + rank); if (!card) return;
    showTab("plan"); if (PHONE()) setSheet("half");
    card.scrollIntoView({ behavior: REDUCED ? "auto" : "smooth", block: "center" });
    card.classList.remove("is-flash"); void card.offsetWidth; card.classList.add("is-flash");
  });
}

function clearMarkers() { S.sitePop?.pop.remove(); S.sitePop = null; S.planMarkers.forEach((m) => m.remove()); S.planMarkers = []; }
function clearPlan() {
  S.planRatio = null; S.planFramed = false;
  $("planStale").hidden = true; $("planBtn").classList.remove("is-stale");
  ["pCurveC", "pHistC"].forEach((key) => { S[key]?.destroy(); S[key] = null; });
  clearMarkers(); setMasts([]);
  $("planOut").innerHTML = "";
  $("planBtn").textContent = "Find the best sites";
  render();
  $("planBtn").focus();
}

// the planner's controls: a stepper, four presets, and the fine weights behind them
(function planControls() {
  const k = $("kInput"), v = $("vInput"), pp = $("pInput");
  // nothing re-plans on its own: a change only marks the plan out of date until Update is pressed
  const replan = () => { planCost(); if (!S.planRatio) return; $("planStale").hidden = false; $("planBtn").classList.add("is-stale"); };
  const fill = (el) => el.style.setProperty("--p", ((el.value - el.min) / (el.max - el.min)) * 100 + "%");
  const show = () => { $("vVal").textContent = (+v.value).toFixed(1); $("pVal").textContent = (+pp.value).toFixed(1); fill(v); fill(pp); };
  document.querySelectorAll(".stepper__b").forEach((b) => b.addEventListener("click", () => {
    k.value = Math.max(+k.min, Math.min(+k.max, (+k.value || 3) + +b.dataset.step)); replan();
  }));
  k.addEventListener("change", () => { k.value = Math.max(+k.min, Math.min(+k.max, Math.round(+k.value) || 3)); replan(); });
  document.querySelectorAll('input[name="preset"]').forEach((r) => r.addEventListener("change", () => {
    v.value = r.dataset.v; pp.value = r.dataset.p; show(); replan();
  }));
  [v, pp].forEach((el) => el.addEventListener("input", () => {
    show();
    const m = [...document.querySelectorAll('input[name="preset"]')].find((r) => +r.dataset.v === +v.value && +r.dataset.p === +pp.value);
    document.querySelectorAll('input[name="preset"]').forEach((r) => (r.checked = r === m));
    replan();
  }));
  show(); planCost();
})();

/* ---------- Model card ---------- */
function aqiBreakdown() {
  const A = S.meta.aqi[S.meta.k0];
  const rows = Object.entries(A.sub).sort((a, b) => b[1] - a[1]), top = Math.max(100, ...rows.map((r) => r[1]));
  return `<section class="sec">
      <div class="sec__h"><h3>India’s AQI now, pollutant by pollutant</h3><span>sub-index</span></div>
      <div class="aqib">${rows.map(([p, v]) => `<div class="aqib__row${p === A.main ? " main" : ""}">
        <span>${POL[p]}<small>${fmt(A.conc[p], p === "co" ? 2 : 0)} ${p === "co" ? "mg/m³" : UNIT} · ${POL_AVG[p]}</small></span>
        <div class="aqib__bar"><i style="width:${(v / top) * 100}%;background:${aqiColour(v)}"></i></div><b class="num">${v}</b></div>`).join("")}</div>
      <p class="small" style="margin-top:8px">The AQI is the highest bar: <b>${A.aqi}, ${esc(A.category)}</b>, set by ${POL[A.main]}. ${A.complete
        ? "PM2.5 comes from this model; the others are CAMS regional values, so they show the city, not one street. CAMS ozone often runs high over South Asia."
        : "Only PM2.5 and PM10 are in this data, so this is not yet a full AQI (CPCB needs at least three pollutants). Press refresh to fetch the gases."}</p>
    </section>`;
}
async function loadModel() {
  const v = await api("/api/validation"), m = S.meta;
  const models = Object.entries(v.loso.models);
  const best = Math.min(...models.map(([, s]) => s.mae)), worst = Math.max(...models.map(([, s]) => s.mae));
  const bt = v.backtest, rec = v.simulation_recovery;
  const sim = m.data_mode === "simulated";
  $("tab-model").innerHTML = `
    <p class="eyebrow">Model card</p>
    <h2>How far to trust it</h2>
    <p class="lead">Every number here is computed live from the data below.</p>
    <div class="tiles">
      <div class="tile win"><b>${fmt(best, 1)}</b>${UNIT} mean error on hidden stations</div>
      <div class="tile"><b>${v.loso.interval_coverage_90}<small>%</small></b>of true values inside the 90% range</div>
    </div>
    ${aqiBreakdown()}
    <section class="sec">
      <div class="sec__h"><h3>Hide a station, predict it</h3><span>MAE, ${UNIT}</span></div>
      <div class="mbars">${models.map(([n, s]) => `<div class="mbar${s.mae === best ? " best" : ""}"><span>${esc(n)}</span><b>${s.mae}</b><i style="width:${(s.mae / worst) * 100}%"></i></div>`).join("")}</div>
      <p class="muted small">${v.loso.n_predictions} held-out predictions over the last 24 hours. Lower is better.</p>
    </section>
    <section class="sec">
      <div class="sec__h"><h3>Forecast error by lead time</h3><span>backtest, MAE</span></div>
      <div class="chartbox"><canvas id="btChart" role="img" aria-label="Forecast error by lead time for AeroTwin, persistence and raw CAMS"></canvas></div>
    </section>
    ${sim ? `<section class="sec">
      <div class="sec__h"><h3>Checked against a known answer</h3><span>simulation</span></div>
      <p class="small">The station readings were made from rules we wrote down first. The model never saw them, so we can check what it found:
        road effect <b class="num">${m.model.road_effect_b1}</b> against the true <b class="num">${rec?.road_effect_true}</b>, station offset <b class="num">${rec?.calibration_estimated}</b> against <b class="num">${rec?.calibration_true}</b>.</p>
      <button class="btn btn--ghost btn--sm" type="button" data-action="guide" data-step="grade">See how the simulation works</button>
    </section>` : ""}
    <section class="sec">
      <div class="sec__h"><h3>Data sources</h3><span>${sim ? "stations simulated" : "all measured"}</span></div>
      <ul class="srcs">
        ${Object.values(m.provenance).map((p) => `<li><i></i><div>${esc(p.source)}<span>${esc(p.status)} · ${esc(humanDate(p.retrieved_at))}</span></div></li>`).join("")}
        <li class="${sim ? "sim" : ""}"><i></i><div>Stations: ${esc(m.providers.join(", "))}<span>${sim ? "simulated · set OPENAQ_API_KEY for real CPCB data" : "measured"}</span></div></li>
      </ul>
    </section>
    <section class="sec">
      <h3>Fitted model</h3>
      <dl class="kv">
        <dt>Kernel</dt><dd>${esc(v.gp.kernel)}</dd>
        <dt>Length scale</dt><dd>${v.gp.length_scale_km} km, along-wind ×${v.gp.along_wind_stretch}</dd>
        <dt>Road effect</dt><dd>${m.model.road_effect_b1}${rec ? ` <span class="muted">(simulation truth ${rec.road_effect_true})</span>` : ""}</dd>
        <dt>Local memory</dt><dd>τ ${v.tau_h} h</dd>
        <dt>Forecast spread</dt><dd>${esc(m.model.forecast_sd_source)}</dd>
        <dt>Chosen by</dt><dd>${esc(v.gp.selected_by)}</dd>
      </dl>
    </section>
    <section class="sec">
      <h3>Limitations</h3>
      <ul class="lim">
        <li>CAMS has about 45 km resolution; local detail comes from stations and road density. The 1 km grid is a display resolution, not a validated accuracy.</li>
        <li>Road density stands in for emissions; it is not measured traffic. Drivers are indicators for inspection.</li>
        <li>The AQI resolves PM2.5 at 1 km; PM10, NO₂, ozone, CO and SO₂ are regional CAMS values (about 45 km), and CAMS ozone tends to run high over South Asia.</li>
        <li>${sim ? "Station data are simulated: set OPENAQ_API_KEY to run on real CPCB data." : "Validated over a few days only; a seasonal validation is still needed."}</li>
        <li>Sensor sites are candidates: each still needs a field check (power, security, siting rules).</li>
      </ul>
    </section>`;
  if (typeof Chart !== "undefined") {
    new Chart($("btChart"), { type: "bar",
      data: { labels: bt.map((r) => r.horizon), datasets: [
        { label: "AeroTwin", data: bt.map((r) => r.aerotwin_mae), backgroundColor: GREEN, borderRadius: 4 },
        { label: "Persistence", data: bt.map((r) => r.persistence_mae), backgroundColor: "#c9ccc7", borderRadius: 4 },
        { label: "Raw CAMS", data: bt.map((r) => r.cams_mae), backgroundColor: "#8fb0c0", borderRadius: 4 }] },
      options: { animation: false, maintainAspectRatio: false,
        plugins: { legend: { position: "bottom", labels: { boxWidth: 10, boxHeight: 10, color: INK } } },
        scales: { x: { grid: { display: false } }, y: { grid: { color: "#efefeb" }, border: { display: false }, ticks: { maxTicksLimit: 5 } } } } });
  }
  if (!$("tab-model").hidden) enter($("tab-model"));
}

/* ---------- The simulation guide: one idea a step, each with its own map scene ---------- */
const RECIPE = {
  regional: ["Regional forecast (CAMS)", "Real: the 45 km forecast at this spot", "#b9bfba"],
  calibration: ["Stations read higher than CAMS", "Hidden rule: +{cal}% everywhere", "#2c8a88"],
  road: ["Busy roads nearby", "Hidden rule: more road, more PM2.5", "#e0893a"],
  local: ["Neighbourhood patch", "A smooth random pattern about 6 km across", "#5b6ea8"],
  time_of_day: ["Time of day", "Rush hours up, afternoons down", "#c9a227"],
  drift: ["Slow weather swings", "Builds up over hours, like real smog", "#7a9e9f"],
  noise: ["Sensor noise", "A small random error, like any sensor", "#a3a6a2"],
};
const pct = (logm) => Math.round((Math.exp(logm) - 1) * 100);
const isSim = () => S.sim?.mode === "simulated";

const GUIDE = [
  { id: "intro", scene: null, title: "What this map shows",
    html: () => {
      const n = S.grid.lat.length;
      return `<p class="lead">Bengaluru is cut into <b>${n} squares</b>, each 1 km across. A square’s height and colour show its <b>PM2.5</b>: the fine dust that gets deep into the lungs, in ${UNIT}.</p>
      <p>The map is made from four inputs. ${isSim() ? "Three are real. The fourth, the station readings, is <b>simulated</b> in this demo." : "All four are real, measured data."} The next steps take them one at a time.</p>
      <ul class="inputs">
        <li><i class="ok"></i><b>Regional forecast</b><span>Copernicus CAMS, real</span></li>
        <li><i class="ok"></i><b>Busy roads, schools, hospitals</b><span>OpenStreetMap, real</span></li>
        <li><i class="ok"></i><b>Wind and weather</b><span>Open-Meteo, real</span></li>
        <li><i class="${isSim() ? "sim" : "ok"}"></i><b>Station readings</b><span>${isSim() ? "13 places, simulated" : "13 CPCB stations, measured"}</span></li>
      </ul>`;
    } },
  { id: "cams", scene: "cams", title: "Input 1: the regional forecast",
    html: () => {
      const v = S.sim.cams_now, lo = Math.min(...v), hi = Math.max(...v);
      return `<p class="lead">Copernicus CAMS forecasts air quality from satellites and weather models. It is real data, but its grid is <b>45 km</b> wide: bigger than the whole city.</p>
      <p>Look at the map: the columns form one smooth slope, from <b class="num">${fmt(lo)}</b> to <b class="num">${fmt(hi)}</b> ${UNIT} right now. CAMS cannot see a busy junction or a quiet park.</p>
      <p class="note">This is the starting point for every square.</p>`;
    } },
  { id: "road", scene: "road", title: "Input 2: busy roads",
    html: () => {
      const w = S.meta.wind[S.meta.k0];
      return `<p class="lead">Traffic is one of the city’s biggest local sources of PM2.5. OpenStreetMap gives every main road, so we add up the road length in each square.</p>
      <p>Tall orange squares have the most main roads: Silk Board, the ring roads, the city centre. Pale squares are quiet.</p>
      <p>Wind is real too: right now <b>${fmt(w[0], 1)} m/s from the ${compass(w[1])}</b>. Light wind lets dust pile up, which is why mornings are often worst.</p>`;
    } },
  { id: "stations", scene: "stations", title: "Input 3: the 13 station readings",
    html: () => isSim()
      ? `<p class="lead">Bengaluru has 13 official CPCB stations, the rings on the map. They are the only places where PM2.5 is actually measured. Every other square is flat: unknown.</p>
      <p>Their live readings come through OpenAQ, which needs a free key. This demo runs without one, so it makes <b>stand-in readings</b> at the same 13 places.</p>
      <div class="callout"><b>Why simulate?</b> Because then we know the right answer. Like a teacher who writes the answer key before setting the exam, we can check whether the model finds it.</div>`
      : `<p class="lead">These 13 rings are CPCB stations. They are the only places where PM2.5 is measured. Every other square is flat: unknown, until the model estimates it.</p>`,
  },
  { id: "recipe", scene: "stations", simOnly: true, title: "How one simulated reading is made",
    html: () => {
      const st = S.sim.stations[S.guide.st];
      const steps = st.recipe, t = S.sim.truth;
      let run = 0; const rows = steps.map((x) => { const a = run; run += x.ug; return [x, a, run]; });
      const max = Math.max(...rows.map((r) => Math.max(r[1], r[2]))) * 1.05;
      const P = (v) => (v / max) * 100;
      return `${stationPicker()}
      <p class="lead">Each hour, a reading is built in seven steps. Most steps follow a <b>hidden rule</b> we wrote down first. The model never sees these rules.</p>
      <div class="wf" role="img" aria-label="${esc(st.name)}: the simulated reading ${fmt(st.recipe_total, 1)} ${UNIT} built from seven ingredients">
        ${rows.map(([x, a, b]) => { const R = RECIPE[x.step]; return `<div class="wf__row">
          <div class="wf__l"><b>${R[0]}</b><span>${R[1].replace("{cal}", pct(t.calibration_b0))}</span></div>
          <div class="wf__bar"><i style="left:${P(Math.min(a, b))}%;width:${Math.max(0.8, P(Math.abs(b - a)))}%;background:${R[2]}"></i></div>
          <b class="wf__v num">${x.step === "regional" ? "" : x.ug >= 0 ? "+" : "−"}${fmt(Math.abs(x.ug), 1)}</b></div>`; }).join("")}
        <div class="wf__row wf__total"><div class="wf__l"><b>Simulated reading</b><span>${esc(st.latest_time)}</span></div>
          <div class="wf__bar"><i style="left:0;width:${P(st.recipe_total)}%;background:${INK}"></i></div><b class="wf__v num">${fmt(st.latest, 1)}</b></div>
      </div>
      <p class="small muted">Road rule: ${t.road_effect_b1} × this square’s road index (${fmt(st.road, 2)}, where 1 is the busiest). ${Math.round(t.missing_rate * 100)}% of hours are left blank, like a sensor that drops out (${st.gaps} here in 5 days).</p>
      <div class="sec__h" style="margin-top:14px"><h3>Five days at ${esc(st.name)}</h3><span>${UNIT}</span></div>
      <div class="chartbox chartbox--sm"><canvas id="gChart" role="img" aria-label="Simulated readings at ${esc(st.name)} over five days, beside the regional forecast"></canvas></div>
      <div class="chartlegend"><span><i style="background:${INK}"></i>Simulated reading</span><span><i class="dash grey"></i>Regional forecast (CAMS)</span></div>`;
    },
    after: () => stationChart() },
  { id: "evidence", scene: "evidence", title: "The model works the rules out again",
    html: () => {
      const ev = S.frames.evid[S.meta.k0], low = ev.filter((v) => v < 0.25).length;
      return `<div class="gets">
        <div><p class="eyebrow">The model gets</p><p>The regional forecast, the roads, the wind and the 13 readings.</p></div>
        <div><p class="eyebrow">It never sees</p><p>${isSim() ? "The hidden rules, or what any square without a station is really like." : "What any square without a station is really like."}</p></div></div>
      <p class="lead">From the readings it learns how much stations differ from CAMS and how much busy roads add. Then it spreads what each station saw to nearby squares, further along the wind.</p>
      <p>On the map, <b>green</b> squares lean on a nearby station. <b>Pale</b> ones, ${Math.round((low / ev.length) * 100)}% of the city, have no station close enough, so there the model relies on CAMS and roads and gives a wider range.</p>`;
    } },
  { id: "grade", scene: "stations", title: "Marking the model’s answers",
    html: () => {
      const e = S.sim.estimated, t = S.sim.truth, L = S.sim.loso, m = Object.values(L.models), st = S.sim.stations[S.guide.st];
      const sign = (v) => (v >= 0 ? "+" : "−") + Math.abs(v) + "%", top = (a, b) => Math.max(1, Math.abs(a), Math.abs(b));
      const rule = (name, key, found, note) => `<div class="rule"><b>${name}</b>
        <div class="rule__bars"><span>Answer key</span><div><i style="width:${(Math.abs(key) / top(key, found)) * 100}%"></i></div><b class="num">${sign(key)}</b>
          <span>Model found</span><div><i class="f" style="width:${(Math.abs(found) / top(key, found)) * 100}%"></i></div><b class="num">${sign(found)}</b></div>
        <p class="small muted">${note}</p></div>`;
      const close = (a, b) => Math.abs(a - b) <= Math.max(3, 0.15 * Math.abs(a));
      const cal = [pct(t?.calibration_b0 || 0), pct(e.calibration_b0)], road = [pct(t?.road_effect_b1 || 0), pct(e.road_effect_b1)];
      return `${isSim() ? `<h3>1. Did it find the hidden rules?</h3>
      ${rule("Stations read higher than CAMS", cal[0], cal[1], close(...cal) ? "A close match." : "Not a close match yet.")}
      ${rule("Busy-road boost at the busiest square", road[0], road[1], close(...road) ? "A close match." : `Lower than the key. With only 13 stations, part of the road effect hides inside the neighbourhood patches. More stations would sharpen it: the Sensors tab plans where.`)}
      <h3 style="margin-top:20px">2. Hide a station, then predict it</h3>` : `<h3>Hide a station, then predict it</h3>`}
      <p class="small">We hide one station, run the model on the other 12, and compare its guess with the real reading. Pick any station: its ring disappears from the map.</p>
      ${stationPicker()}
      <div class="chartbox chartbox--sm"><canvas id="gChart" role="img" aria-label="Hidden station ${esc(st.name)}: true readings against the model's predictions over the last 24 hours"></canvas></div>
      <div class="chartlegend"><span><i style="background:${INK}"></i>True reading</span><span><i style="background:${GREEN}"></i>Model, station hidden</span><span><i class="band"></i>90% range</span><span><i class="dash grey"></i>CAMS alone</span></div>
      <div class="tiles tiles--3">
        <div class="tile win"><b>${fmt(m[0].mae, 1)}</b>${UNIT} average miss, AeroTwin</div>
        <div class="tile"><b>${fmt(m[1].mae, 1)}</b>distance average of the others</div>
        <div class="tile"><b>${fmt(m[2].mae, 1)}</b>CAMS alone</div>
      </div>
      <p class="small">Across all 13 stations, the true reading fell inside the model’s 90% range <b>${L.interval_coverage_90}%</b> of the time. About 90% is what an honest range should give.</p>`;
    },
    after: () => looChart() },
  { id: "forecast", scene: null, title: "From the map to a warning",
    html: () => {
      const ep = S.alertsData?.episode, c = S.alertsData?.counts;
      return `<p class="lead">The model then runs <b>48 hours ahead</b> with the weather forecast. Press play to watch it.</p>
      ${ep ? `<p>When most of the city is forecast above ${S.meta.threshold} ${UNIT}, it issues <b>one city-wide alert</b>: this run expects one ${esc(dayOf(ep.start))} ${hm(ep.start)}–${hm(ep.end)}, ${ep.lead_h} hours ahead.</p>` : `<p>This run forecasts no city-wide episode.</p>`}
      ${c ? `<p>Each school or hospital in a square above the standard gets its own warning, in English and Kannada. A warning goes out when it is more likely than not (50% chance or more); between 5% and 50% the place is marked “verify”, so someone checks with a monitor before anyone is alarmed. This run has <b>${plural(c.WARNING, "warning", "warnings")}</b> and <b>${plural(c.VERIFY, "place", "places")}</b> to verify.</p>` : ""}
      <div class="row" style="justify-content:flex-start;gap:8px"><button class="btn btn--sm" type="button" data-action="gplay">Play the next 48 hours</button>
        <button class="btn btn--ghost btn--sm" type="button" data-action="galerts">Open the warnings</button></div>`;
    } },
  { id: "real", scene: null, simOnly: true, title: "Switching to real readings",
    html: () => `<p class="lead">Nothing in the model changes. Add a free OpenAQ key and restart, and the 13 rings show measured CPCB readings.</p>
      <ol class="howto"><li>Get a free key at openaq.org.</li><li>Set <code>OPENAQ_API_KEY</code> before starting the server.</li><li>Run <code>run.ps1</code> and press refresh.</li></ol>
      <p>The same checks then run on real readings: hide a station and predict it, and test the 48-hour forecast on past days. The answer key steps leave this guide, because a real city has none.</p>
      <div class="callout">Until then, read the accuracy figures as proof that the method works, not as how it does on real sensors.</div>` },
];

function stationPicker() {
  return `<div class="stpick"><label for="gSt">Station</label><select id="gSt">${S.sim.stations.map((x, j) =>
    `<option value="${j}"${j === S.guide.st ? " selected" : ""}>${esc(x.name)}</option>`).join("")}</select><span class="muted small">or click a ring</span></div>`;
}
const guideSteps = () => GUIDE.filter((g) => isSim() || !g.simOnly);

async function openGuide(step = 0) {
  if (!S.sim) {
    try { S.sim = await api("/api/simulation"); } catch (e) { toast("The guide couldn’t load its data"); return; }
  }
  const steps = guideSteps();
  const i = typeof step === "string" && isNaN(+step) ? Math.max(0, steps.findIndex((g) => g.id === step)) : +step;
  if (!S.guide) {
    togglePlay(false); if (S.demo) setDemo(false);
    S.guidePrev = { layer: S.layer, k: S.k, view: S.view,
      cam: S.mapReady ? { center: S.map.getCenter(), zoom: S.map.getZoom(), pitch: S.map.getPitch(), bearing: S.map.getBearing() } : null };
    flyCity(); // the one camera move of the guide
    // start on the station with the busiest roads: its recipe shows every ingredient
    const busiest = S.sim.stations.reduce((b, x, j, a) => (x.road > a[b].road ? j : b), 0);
    S.guide = { i: 0, st: busiest, id: null };
    document.querySelectorAll(".tab").forEach((b) => { b.setAttribute("aria-selected", false); b.tabIndex = -1; });
    document.querySelectorAll(".tabbody").forEach((d) => (d.hidden = d.id !== "tab-sim"));
    document.body.classList.add("is-guide");
    if (S.cell != null && S.mapReady) { S.map.setFeatureState({ source: "cells", id: S.cell }, { sel: false }); S.pulse?.getElement().classList.add("is-off"); }
    moveInk();
    if (PHONE()) setSheet("half");
  }
  guideGo(i);
}

function guideGo(i) {
  const steps = guideSteps();
  i = Math.max(0, Math.min(steps.length - 1, i));
  clearInterval(S.gplay);
  const g = steps[i], prev = S.guide.id;
  Object.assign(S.guide, { i, id: g.id });
  S.scene = g.scene;
  if (S.k !== S.meta.k0) { S.k = S.meta.k0; $("slider").value = S.k; }
  if (S.layer !== "pm") { S.layer = "pm"; document.querySelectorAll("[data-layer]").forEach((b) => { const on = b.dataset.layer === "pm"; b.classList.toggle("is-on", on); b.setAttribute("aria-checked", on); }); }
  if (S.view !== "3d" && g.scene) setView("3d");
  document.body.dataset.scene = g.scene || "";
  markStations();
  render(true);
  const next = steps[i + 1];
  const box = $("tab-sim");
  if (S.gchart) { S.gchart.destroy(); S.gchart = null; }
  box.innerHTML = `
    <div class="guide__top"><p class="eyebrow" style="margin:0">How it works · step ${i + 1} of ${steps.length}</p>
      <button class="ibtn ibtn--sq" type="button" data-action="gclose" aria-label="Close the guide" title="Close (Esc)"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button></div>
    <div class="guide__dots">${steps.map((s, j) => `<button type="button" data-action="gstep" data-i="${j}" class="${j === i ? "on" : j < i ? "done" : ""}" aria-label="Step ${j + 1}: ${esc(s.title)}"${j === i ? ' aria-current="step"' : ""}></button>`).join("")}</div>
    <h2 id="guideTitle" tabindex="-1">${g.title}</h2>
    <div class="guide__body">${g.html()}</div>
    <div class="guide__nav">
      <button class="btn btn--ghost" type="button" data-action="gback"${i === 0 ? " disabled" : ""}>Back</button>
      ${next ? `<button class="btn" type="button" data-action="gnext"><span class="guide__next"><b>Next:</b> ${esc(next.title)}</span></button>`
             : `<button class="btn" type="button" data-action="gclose">Explore the map</button>`}
    </div>`;
  box.scrollTop = 0;
  g.after?.();
  if (prev !== null && prev !== g.id) enter(box.querySelector(".guide__body"));
  guideCamera(g);
  writeUrl();
  if (prev !== null) box.querySelector("#guideTitle").focus({ preventScroll: true });
}

// The camera moves once, when the guide opens, and then holds still: every step is read from the same
// view of the whole city. A picked station that is off screen is panned into view, never zoomed.
function guideCamera(g) {
  if (!S.mapReady || !["recipe", "grade"].includes(g.id)) return;
  const st = S.sim.stations[S.guide.st], p = S.map.project([st.lon, st.lat]), pad = camPad(), c = S.map.getCanvas();
  const w = c.clientWidth, h = c.clientHeight;
  if (p.x < pad.left || p.x > w - pad.right || p.y < pad.top || p.y > h - pad.bottom)
    S.map.easeTo({ center: [st.lon, st.lat], offset: camOffset(), duration: REDUCED ? 0 : 700 });
}

function guideStation(j) {
  if (!S.guide) return;
  S.guide.st = j;
  const g = guideSteps()[S.guide.i];
  markStations();
  render(true);
  const body = $("tab-sim").querySelector(".guide__body");
  if (S.gchart) { S.gchart.destroy(); S.gchart = null; }
  body.innerHTML = g.html();
  g.after?.();
  guideCamera(g);
}

// rings show their readings in the guide; the picked one is marked, and hidden in the hide-a-station test
function markStations() {
  (S.stnMarkers || []).forEach((m, j) => {
    const el = m.getElement();
    el.classList.toggle("is-pick", !!S.guide && ["recipe", "grade"].includes(S.guide.id) && j === S.guide.st);
    el.classList.toggle("is-hidden", !!S.guide && S.guide.id === "grade" && j === S.guide.st);
  });
  document.body.classList.toggle("show-stn", !!S.guide && ["stations", "recipe", "grade"].includes(S.guide.id));
  tuckTags();
}

function guidePlay() {
  clearInterval(S.gplay);
  S.scene = null; document.body.dataset.scene = "";
  let k = S.meta.k0;
  const last = S.meta.times.length - 1;
  if (REDUCED) { const r = episodeRange(); S.k = r ? r[0] : last; $("slider").value = S.k; render(false); return; }
  S.gplay = setInterval(() => {
    k += 1; S.k = k; $("slider").value = k; render(true);
    if (k >= last) clearInterval(S.gplay);
  }, 140);
}

function endGuide(quiet) {
  if (!S.guide) return;
  clearInterval(S.gplay);
  if (S.gchart) { S.gchart.destroy(); S.gchart = null; }
  const p = S.guidePrev || {};
  S.guide = null; S.scene = null;
  document.body.classList.remove("is-guide"); document.body.dataset.scene = "";
  markStations();
  if (S.cell != null && S.mapReady) { S.map.setFeatureState({ source: "cells", id: S.cell }, { sel: true }); S.pulse?.getElement().classList.remove("is-off"); }
  S.layer = p.layer || "pm";
  document.querySelectorAll("[data-layer]").forEach((b) => { const on = b.dataset.layer === S.layer; b.classList.toggle("is-on", on); b.setAttribute("aria-checked", on); });
  S.k = p.k ?? S.meta.k0; $("slider").value = S.k;
  if (p.view && p.view !== S.view) setView(p.view);
  render(true);
  if (!quiet) { showTab("cell"); zoomBack(p.cam); $("modeBadge").focus({ preventScroll: true }); }
}

// After the guide, come back close enough to pick a square: to where the user was if they had zoomed
// in before the guide, otherwise to the city centre at street-block zoom.
function zoomBack(cam) {
  if (!S.mapReady) return;
  const { bbox } = S.meta, CLOSE = 12.3;
  const o = cam && cam.zoom >= CLOSE - 0.2 ? { ...cam }
    : { center: [(bbox[1] + bbox[3]) / 2, (bbox[0] + bbox[2]) / 2], zoom: CLOSE, pitch: S.view === "3d" ? PITCH_3D : 0, bearing: S.view === "3d" ? BEARING_3D : 0 };
  S.map.flyTo({ ...o, offset: camOffset(), speed: 0.9, essential: true, ...(REDUCED ? { duration: 0 } : {}) });
}

function stationChart() {
  if (typeof Chart === "undefined") return;
  const st = S.sim.stations[S.guide.st], T = S.sim.times;
  S.gchart = new Chart($("gChart"), { type: "line",
    data: { labels: T, datasets: [
      { data: st.obs, borderColor: INK, borderWidth: 1.6, pointRadius: 0, tension: 0.2, spanGaps: false, label: "Simulated reading" },
      { data: st.cams, borderColor: "#9aa09b", borderDash: [4, 3], borderWidth: 1.2, pointRadius: 0, label: "CAMS" }] },
    options: { animation: false, maintainAspectRatio: false, interaction: { mode: "index", intersect: false },
      plugins: { legend: { display: false }, tooltip: { ...CHART_TIP, callbacks: { label: (it) => `${it.dataset.label}: ${fmt(it.raw, 1)} ${UNIT}` } } },
      scales: { x: { grid: { display: false }, ticks: { autoSkip: false, maxRotation: 0, callback: (v, i) => (T[i].includes(", 12:") ? T[i].split(" ")[0] : "") } },
                y: { beginAtZero: true, grid: { color: "#efefeb" }, border: { display: false }, ticks: { maxTicksLimit: 4 } } } } });
}

function looChart() {
  if (typeof Chart === "undefined") return;
  const st = S.sim.stations[S.guide.st], tr = st.loso, T = S.meta.times, k0 = S.meta.k0;
  if (!tr.length) return;
  const col = (j) => tr.map((r) => r[j]);
  S.gchart = new Chart($("gChart"), { type: "line",
    data: { labels: tr.map((r) => hm(T[k0 + r[0]]?.ist || "")), datasets: [
      { data: col(3), borderWidth: 0, pointRadius: 0, fill: false },
      { data: col(4), borderWidth: 0, pointRadius: 0, fill: "-1", backgroundColor: "rgba(11,107,67,.14)" },
      { data: col(2), borderColor: GREEN, borderWidth: 2, pointRadius: 0, tension: 0.25, label: "Model, station hidden" },
      { data: col(1), borderColor: INK, backgroundColor: INK, borderWidth: 0, pointRadius: 2.5, showLine: false, label: "True reading" },
      { data: col(6), borderColor: "#9aa09b", borderDash: [4, 3], borderWidth: 1.2, pointRadius: 0, label: "CAMS alone" }] },
    options: { animation: false, maintainAspectRatio: false, interaction: { mode: "index", intersect: false },
      plugins: { legend: { display: false }, tooltip: { ...CHART_TIP, filter: (it) => it.datasetIndex >= 2, callbacks: { label: (it) => `${it.dataset.label}: ${fmt(it.raw, 1)} ${UNIT}` } } },
      scales: { x: { grid: { display: false }, ticks: { autoSkip: false, maxRotation: 0, callback: (v, i) => (i % 6 === 0 ? tr.map((r) => hm(T[k0 + r[0]]?.ist || ""))[i] : "") } },
                y: { beginAtZero: true, grid: { color: "#efefeb" }, border: { display: false }, ticks: { maxTicksLimit: 4 } } } } });
}

/* ---------- Find a place; show the air where I am ---------- */
(function search() {
  const q = $("q"), list = $("qList");
  let hits = [], cur = -1, timer = null, seq = 0;
  const close = () => { list.hidden = true; q.setAttribute("aria-expanded", "false"); q.removeAttribute("aria-activedescendant"); cur = -1; };
  const draw = () => {
    if (!hits.length) { list.innerHTML = `<li class="none">${q.value.trim().length < 2 ? "Type two letters or more" : "No area, school, hospital or station by that name"}</li>`; }
    else list.innerHTML = hits.map((h, j) => `<li id="qh${j}" role="option" aria-selected="${j === cur}" data-j="${j}"><span class="fi">${KIND[h.kind] ? `<svg viewBox="0 0 16 16" aria-hidden="true">${KIND[h.kind][1]}</svg>` : h.kind === "area" ? ICON.map : '<span class="stn-dot"></span>'}</span><b>${esc(h.name)}</b><small>${h.kind === "station" ? "station" : h.kind}</small></li>`).join("");
    list.hidden = false; q.setAttribute("aria-expanded", "true");
    if (cur >= 0) q.setAttribute("aria-activedescendant", "qh" + cur);
  };
  const pick = (h) => {
    if (!h || !S.meta) return;
    close(); q.value = h.name; q.blur();
    selectCell(h.cell, false, { fly: true, zoom: 13.4 });
  };
  q.addEventListener("input", () => {
    clearTimeout(timer);
    const v = q.value.trim();
    if (v.length < 2) { hits = []; v ? draw() : close(); return; }
    timer = setTimeout(async () => {
      const my = ++seq;
      try { const r = await api("/api/search?q=" + encodeURIComponent(v)); if (my !== seq) return; hits = r; cur = r.length ? 0 : -1; draw(); } catch { /* offline */ }
    }, 160);
  });
  q.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { if (!hits.length) return; e.preventDefault(); cur = (cur + (e.key === "ArrowDown" ? 1 : -1) + hits.length) % hits.length; draw(); }
    else if (e.key === "Enter") { e.preventDefault(); pick(hits[Math.max(0, cur)]); }
    else if (e.key === "Escape") { e.stopPropagation(); close(); }
  });
  list.addEventListener("pointerdown", (e) => { const li = e.target.closest("[data-j]"); if (li) { e.preventDefault(); pick(hits[+li.dataset.j]); } });
  q.addEventListener("blur", () => setTimeout(close, 120));
  q.addEventListener("focus", () => { if (hits.length) draw(); });

  $("locBtn").addEventListener("click", () => {
    if (!navigator.geolocation) return toast("This browser can’t share its location");
    const b = $("locBtn"); b.classList.add("is-busy");
    navigator.geolocation.getCurrentPosition((p) => {
      b.classList.remove("is-busy");
      const { latitude: la, longitude: lo } = p.coords, [s0, w0, n0, e0] = S.meta.bbox;
      if (la < s0 || la > n0 || lo < w0 || lo > e0) return toast("You’re outside the mapped part of Bengaluru");
      selectCell(cellAt(la, lo), false, { fly: true, zoom: 13.4 });
      toast("Showing the square you’re in");
    }, () => { b.classList.remove("is-busy"); toast("Location not shared: search for a place instead"); }, { timeout: 10000, maximumAge: 60000 });
  });
})();

/* ---------- Tabs, layer, timeline, camera, keyboard ---------- */
function showTab(name, focus) {
  if (name !== "sim" && S.guide) endGuide(true);
  document.querySelectorAll(".tab").forEach((b) => {
    const on = b.dataset.tab === name;
    b.setAttribute("aria-selected", on); b.tabIndex = on ? 0 : -1;
    if (on && focus) b.focus();
  });
  const was = document.querySelector(".tabbody:not([hidden])");
  document.querySelectorAll(".tabbody").forEach((d) => (d.hidden = d.id !== "tab-" + name));
  const now = $("tab-" + name);
  if (now !== was) { enter(now); now.scrollTop = 0; }
  moveInk();
  if (S.meta) writeUrl();
}
function moveInk() {
  const ink = document.querySelector(".tabs__ink"), b = document.querySelector('.tab[aria-selected="true"]');
  if (ink) ink.style.opacity = b ? 1 : 0;
  if (!ink || !b) return;
  ink.style.width = b.offsetWidth - 12 + "px";
  ink.style.transform = `translateX(${b.offsetLeft + 6}px)`;
  const tabs = b.parentElement; // keep the picked tab in view on a narrow strip
  if (b.offsetLeft < tabs.scrollLeft || b.offsetLeft + b.offsetWidth > tabs.scrollLeft + tabs.clientWidth) tabs.scrollTo({ left: b.offsetLeft - 16, behavior: REDUCED ? "auto" : "smooth" });
}
function setLayer(l) {
  S.layer = l;
  document.querySelectorAll("[data-layer]").forEach((b) => {
    const on = b.dataset.layer === l;
    b.classList.toggle("is-on", on); b.setAttribute("aria-checked", on);
  });
  render(true);
}
function setTime(k, announce) {
  S.k = k; $("slider").value = k; render(true); writeUrl();
  if (announce) $("timeLive").textContent = timeText(S.meta.times[k]) + ", " + S.meta.times[k].ist;
}
function togglePlay(force) {
  const on = force != null ? force : !S.playing, was = !!S.playing;
  clearInterval(S.playing); S.playing = null;
  if (was && !on && S.cell != null) selectCell(S.cell, true, { refresh: true }); // settle the panel on the last hour
  if (on) S.playing = setInterval(() => setTime((S.k + 1) % S.meta.times.length, false), 350 / S.speed);
  $("playBtn").setAttribute("aria-pressed", on);
  $("playBtn").setAttribute("aria-label", on ? "Pause timeline" : "Play timeline");
}
function setDemo(on) {
  S.demo = on;
  document.querySelector('[data-cam="demo"]').setAttribute("aria-pressed", on);
  cancelAnimationFrame(S.orbit);
  togglePlay(on);
  if (!on || REDUCED || !S.mapReady) return;
  if (S.view !== "3d") setView("3d");
  let last = performance.now();
  const step = (t) => { if (!S.demo) return; S.map.setBearing(S.map.getBearing() + (t - last) * 0.004); last = t; S.orbit = requestAnimationFrame(step); };
  S.orbit = requestAnimationFrame(step);
}
function camera(c) {
  if (c === "city") flyCity();
  else if (c === "sel") { if (S.cell != null) flyToCell(S.cell, 12.8); else toast("Pick a square on the map first"); }
  else if (c === "episode") {
    const r = episodeRange(), k0 = S.meta.k0;
    const from = r ? r[0] : k0 + 1, to = r ? r[1] : S.meta.times.length - 1;
    let best = from;
    for (let k = from; k <= to; k++) if (S.cityMean[k] > S.cityMean[best]) best = k;
    togglePlay(false); setTime(best, true); flyCity();
  } else if (c === "demo") setDemo(!S.demo);
}

/* ---------- The phone sheet ---------- */
function setSheet(s) { $("panel").dataset.sheet = s; }
(function sheet() {
  const panel = $("panel"), handle = panel.querySelector(".sheet__handle");
  const order = ["peek", "half", "full"];
  handle.addEventListener("click", () => { if (S.dragged) return; const i = order.indexOf(panel.dataset.sheet || "peek"); setSheet(order[(i + 1) % 3]); });
  let y0 = null, t0 = 0;
  handle.addEventListener("pointerdown", (e) => {
    if (!PHONE()) return;
    y0 = e.clientY; S.dragged = false; handle.setPointerCapture(e.pointerId);
    t0 = new DOMMatrixReadOnly(getComputedStyle(panel).transform).m42; panel.classList.add("is-dragging");
  });
  handle.addEventListener("pointermove", (e) => {
    if (y0 == null) return;
    const dy = e.clientY - y0; if (Math.abs(dy) > 4) S.dragged = true;
    panel.style.transform = `translateY(${Math.min(panel.offsetHeight - 152, Math.max(0, t0 + dy))}px)`;
  });
  const end = () => {
    if (y0 == null) return;
    y0 = null; panel.classList.remove("is-dragging");
    const ty = new DOMMatrixReadOnly(getComputedStyle(panel).transform).m42, h = panel.offsetHeight;
    panel.style.transform = "";
    if (S.dragged) setSheet(ty < h * 0.22 ? "full" : ty < h * 0.7 ? "half" : "peek");
    setTimeout(() => (S.dragged = false), 0);
  };
  handle.addEventListener("pointerup", end); handle.addEventListener("pointercancel", end);
})();

document.querySelector(".tabs").addEventListener("click", (e) => {
  const b = e.target.closest(".tab"); if (!b) return;
  showTab(b.dataset.tab);
  if (PHONE() && ($("panel").dataset.sheet || "peek") === "peek") setSheet("half");
});
document.querySelector(".tabs").addEventListener("keydown", (e) => {
  const i = TABS.indexOf(document.activeElement?.dataset.tab);
  if (i < 0) return;
  const next = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: TABS.length - 1 }[e.key];
  if (next == null) return;
  e.preventDefault();
  showTab(TABS[(next + TABS.length) % TABS.length], true);
});
document.querySelectorAll("[data-layer]").forEach((b) => b.addEventListener("click", () => setLayer(b.dataset.layer)));
document.querySelectorAll("[data-view]").forEach((b) => b.addEventListener("click", () => { setView(b.dataset.view); legend(); }));
document.querySelectorAll("[data-base]").forEach((b) => b.addEventListener("click", () => setBase(b.dataset.base)));
document.querySelectorAll("[data-cam]").forEach((b) => b.addEventListener("click", () => S.meta && camera(b.dataset.cam)));
addEventListener("resize", moveInk);
document.fonts?.ready.then(moveInk);
// the dock's height keeps the map credits clear of it
new ResizeObserver(([e]) => document.querySelector(".mapwrap").style.setProperty("--dock-h", e.target.offsetHeight + "px")).observe(document.querySelector(".dock"));

// the stations chip opens the simulation guide
$("modeBadge").addEventListener("click", () => S.meta && (S.guide ? endGuide() : openGuide(0)));
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && S.guide && !e.target.closest("input, select")) endGuide(); });

// every press answers: a soft ripple from the pointer, on buttons, tabs and toggles
document.addEventListener("pointerdown", (e) => {
  const b = e.target.closest(".btn:not(.btn--link), .tab, .seg__btn, .ibtn");
  if (!b || b.disabled || REDUCED) return;
  const r = b.getBoundingClientRect(), d = Math.max(r.width, r.height) * 2;
  const w = document.createElement("span");
  w.className = "ripple";
  Object.assign(w.style, { width: d + "px", height: d + "px", left: e.clientX - r.left - d / 2 + "px", top: e.clientY - r.top - d / 2 + "px" });
  b.appendChild(w);
  setTimeout(() => w.remove(), 650);
});
$("slider").addEventListener("input", (e) => { if (S.demo) setDemo(false); togglePlay(false); setTime(+e.target.value, true); });
$("playBtn").addEventListener("click", () => { if (S.demo) setDemo(false); else togglePlay(); });
$("speedBtn").addEventListener("click", () => {
  S.speed = S.speed === 1 ? 2 : S.speed === 2 ? 4 : 1;
  $("speedBtn").textContent = S.speed + "×";
  $("speedBtn").setAttribute("aria-label", `Playback speed, ${S.speed} times`);
  if (S.playing) togglePlay(true);
});
$("planBtn").addEventListener("click", runPlan);

// One delegated handler for every button rendered into the panels
$("panel").addEventListener("click", (e) => {
  const b = e.target.closest("[data-action], [data-planview]");
  if (!b) return;
  const a = b.dataset.action;
  if (a === "zoom") selectCell(+b.dataset.cell, false, { fly: true, zoom: 13.6 });
  else if (a === "adv") copyAdv(b.dataset.id, b.dataset.lang);
  else if (a === "filter") loadAlerts(b.dataset.f);
  else if (a === "clearplan") clearPlan();
  else if (b.dataset.planview) setPlanView(b.dataset.planview === "after");
  else if (a === "guide") openGuide(b.dataset.step || 0);
  else if (a === "gnext") guideGo(S.guide.i + 1);
  else if (a === "gback") guideGo(S.guide.i - 1);
  else if (a === "gstep") guideGo(+b.dataset.i);
  else if (a === "gclose") endGuide();
  else if (a === "gplay") guidePlay();
  else if (a === "galerts") { endGuide(true); showTab("alerts"); }
});
$("panel").addEventListener("change", (e) => { if (e.target.id === "gSt") guideStation(+e.target.value); });

// Arrow keys move the selected square while the map has focus; + and − zoom
$("map").addEventListener("keydown", (e) => {
  if (!S.meta) return;
  if (e.key === "+" || e.key === "=") { S.map?.zoomIn(); return; }
  if (e.key === "-") { S.map?.zoomOut(); return; }
  const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: S.ncols, ArrowDown: -S.ncols }[e.key];
  if (step == null) return;
  e.preventDefault();
  const n = S.grid.lat.length;
  const cur = S.cell != null ? S.cell : Math.floor(n / 2);
  let nx = cur + (S.cell != null ? step : 0);
  if (Math.abs(step) === 1 && Math.floor(nx / S.ncols) !== Math.floor(cur / S.ncols)) nx = cur; // stay on the row
  if (nx < 0 || nx >= n) nx = cur;
  selectCell(nx, true, { pan: true });
});

$("refreshBtn").addEventListener("click", async () => {
  const b = $("refreshBtn"); b.disabled = true; toast("Fetching the latest forecast…");
  try { await api("/api/refresh", { method: "POST" }); await refreshData(); toast("Up to date"); b.disabled = false; }
  catch (e) { toast("Refresh failed: still using the cached data"); b.disabled = false; }
});

init().catch((e) => {
  document.body.insertAdjacentHTML("afterbegin",
    `<div role="alert" style="position:fixed;top:70px;left:50%;transform:translateX(-50%);z-index:3000;background:#fdeeec;color:#5e170f;padding:10px 16px;border-radius:999px;font-size:13px">
      The data didn’t load from the server (${esc(e.message)}). Start it with run.ps1, then reload this page.</div>`);
});
