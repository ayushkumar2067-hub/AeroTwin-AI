/* AeroTwin AI live map: vanilla JS + MapLibre GL (3D) + GSAP + Chart.js */
const S = { layer: "pm", view: "3d", base: "map", k: 0, cell: null, planRatio: null, planMarkers: [], chart: null, playing: null, speed: 1,
            grow: 0, v3: 1, lift: 0, H: null, T: null, mapReady: false, demo: false };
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
const PITCH_3D = 52, BEARING_3D = -17;
const UNIT = "µg/m³";
const SKEL = '<div class="skel" aria-hidden="true"><i class="lg"></i><i></i><i style="width:70%"></i><i class="box"></i><i style="width:85%"></i></div>';

// CPCB National AQI bands for 24-h PM2.5 (µg/m³). Colours are the official ones, deepened a little to read on white.
const AQI_BANDS = [[30, "Good", "#1e9e57"], [60, "Satisfactory", "#7fb93a"], [90, "Moderate", "#e2b100"],
                   [120, "Poor", "#f08a00"], [250, "Very poor", "#d9361c"], [Infinity, "Severe", "#8e1014"]];
const aqiBand = (v) => AQI_BANDS.find((b) => v <= b[0]);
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

/* ---------- URL state: ?cell=…&k=…&base=sat and #tab ---------- */
const TABS = ["cell", "alerts", "plan", "hot", "model"];
function readUrl() {
  const q = new URLSearchParams(location.search);
  const tab = location.hash.slice(1);
  return { cell: q.has("cell") ? +q.get("cell") : null, k: q.has("k") ? +q.get("k") : null,
           base: q.get("base") === "sat" ? "sat" : "map", tab: TABS.includes(tab) ? tab : null };
}
function writeUrl() {
  const q = new URLSearchParams();
  if (S.cell != null) q.set("cell", S.cell);
  if (S.k !== S.meta.k0) q.set("k", S.k);
  if (S.base === "sat") q.set("base", "sat");
  const tab = document.querySelector('.tab[aria-selected="true"]')?.dataset.tab || "cell";
  const url = (q.toString() ? "?" + q : location.pathname) + (tab !== "cell" ? "#" + tab : "");
  history.replaceState(null, "", url);
}

async function init() {
  ["tab-alerts", "tab-hot", "tab-model"].forEach((id) => ($(id).innerHTML = SKEL));
  const [meta, grid, frames, stations] = await Promise.all([
    api("/api/meta"), api("/api/grid"), api("/api/frames"), api("/api/stations")]);
  const ncols = new Set(grid.lon).size, n = grid.lat.length;
  Object.assign(S, { meta, grid, frames, stations, ncols, k: meta.k0, H: new Float32Array(n), T: new Float32Array(n) });
  // distance of each square from the centre, 0–1: the intro grows the city outwards in a wave
  const cla = (meta.bbox[0] + meta.bbox[2]) / 2, clo = (meta.bbox[1] + meta.bbox[3]) / 2;
  const dist = grid.lat.map((la, i) => Math.hypot(la - cla, grid.lon[i] - clo));
  const dmax = Math.max(...dist);
  S.dist = dist.map((d) => d / dmax);
  S.cityMean = frames.med.map((r) => r.reduce((a, b) => a + b, 0) / r.length);
  S.cityOver = frames.med.map((r) => r.filter((v) => v > meta.threshold).length / r.length);
  const sim = meta.data_mode === "simulated";
  const badge = $("modeBadge");
  badge.textContent = sim ? "Simulated stations" : "Measured stations";
  badge.classList.toggle("sim", sim);
  if (!sim) { badge.removeAttribute("aria-controls"); badge.removeAttribute("aria-expanded"); }
  $("issueTime").textContent = "Issued " + meta.times[meta.k0].ist;
  $("slider").max = meta.times.length - 1;

  const u = readUrl();
  if (u.k != null && u.k >= 0 && u.k < meta.times.length) S.k = u.k;
  S.base = u.base;
  $("slider").value = S.k;
  S.pendingCell = u.cell != null && u.cell >= 0 && u.cell < n ? u.cell : null;
  drawTrack();
  buildMap();
  render();
  cityStats();
  showTab(u.tab || "cell", false);
  if (S.pendingCell != null) selectCell(S.pendingCell, true);
  loadAlerts().then(() => { drawTrack(); cityCard(); });
  loadHotspots(); loadModel();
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
  if (PHONE()) return { top: 110, bottom: dock + 172, left: 16, right: 16 };
  const left = document.querySelector(".float--tl").offsetWidth + 24;
  return { top: 56, bottom: dock + 28, left: Math.min(left, innerWidth * 0.22), right: $("panel").offsetWidth + 28 };
}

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
        10, ["*", fsH, M_PER_UG], 12, ["*", fsH, M_PER_UG * 0.45], 14, ["*", fsH, 4], 16, ["*", fsH, 1.5]],
      "fill-extrusion-opacity": ["interpolate", ["linear"], ["zoom"], 12, 0.92, 14.5, 0.5],
      "fill-extrusion-vertical-gradient": true } }, firstSymbol);

  // hover: one popup
  const pop = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 14, className: "mpop", maxWidth: "260px" });
  // stations: white rings that breathe, out of step with each other
  S.stnMarkers = S.stations.map((s, j) => {
    const el = document.createElement("button");
    el.type = "button"; el.className = "stn"; el.style.setProperty("--d", ((j * 0.37) % 3.2).toFixed(2) + "s");
    el.setAttribute("aria-label", `${s.name} station, ${fmt(s.latest)} ${UNIT}`);
    const show = () => pop.setLngLat([s.lon, s.lat]).setHTML(`<b>${fmt(s.latest)} <small>${UNIT}</small></b><span>${esc(s.name)} · ${s.data_type === "simulated" ? "simulated station" : "measured station"}</span>`).addTo(map);
    el.addEventListener("mouseenter", show); el.addEventListener("focus", show);
    el.addEventListener("mouseleave", () => pop.remove()); el.addEventListener("blur", () => pop.remove());
    return new maplibregl.Marker({ element: el }).setLngLat([s.lon, s.lat]).addTo(map);
  });

  let hov = null;
  const clearHover = () => { if (hov != null) map.setFeatureState({ source: "cells", id: hov }, { hover: false }); hov = null; };
  map.on("mousemove", (e) => {
    const f = map.queryRenderedFeatures(e.point, { layers: ["cells-3d"] })[0];
    if (!f) { clearHover(); pop.remove(); map.getCanvas().style.cursor = ""; return; }
    map.getCanvas().style.cursor = "pointer";
    const i = f.id;
    if (hov !== i) { clearHover(); hov = i; map.setFeatureState({ source: "cells", id: i }, { hover: true }); }
    pop.setLngLat(e.lngLat).setHTML(hoverHtml(i)).addTo(map);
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
  if (S.layer === "unc") {
    const sd = S.planRatio ? S.frames.sd[S.meta.k0][i] * S.planRatio[i] : S.frames.sd[k][i];
    return `<b>±${fmt((Math.exp(1.645 * sd) - 1) * 100)}% <small>90% range</small></b><span>${S.planRatio ? "After the planned sensors" : timeText(t)}</span>`;
  }
  const v = S.frames.med[k][i], b = aqiBand(v);
  return `<b>${fmt(v)} <small>${UNIT}</small></b><span><i style="background:${b[2]}"></i>${b[1]} · ${timeText(t)}</span>`;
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

function targetHeight(i) {
  const k = S.k;
  if (S.layer === "pm") return S.frames.med[k][i];
  const v = S.planRatio ? S.frames.sd[S.meta.k0][i] * S.planRatio[i] : S.frames.sd[k][i];
  return (v / 0.25) * 90;
}

function paintColors() {
  if (!S.mapReady) return;
  const k = S.k, f = S.frames, map = S.map, white = [255, 255, 255];
  const fadeTo = S.base === "sat" ? [235, 238, 236] : [246, 246, 243];
  for (let i = 0; i < S.grid.lat.length; i++) {
    let c;
    if (S.layer === "pm") {
      const ev = f.evid[k][i];
      c = mix(pmRGB(f.med[k][i]), fadeTo, ev >= 0.6 ? 0 : ev >= 0.25 ? 0.14 : 0.28); // faded = little evidence
    } else {
      c = rampRGB(UNC_STOPS, S.planRatio ? f.sd[S.meta.k0][i] * S.planRatio[i] : f.sd[k][i]);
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
    const lift = i === S.cell ? 1 + 0.22 * S.lift : 1; // the picked column stands a little taller
    map.setFeatureState({ source: "cells", id: i }, { h: S.H[i] * e * S.v3 * lift });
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
  } else {
    S.pulse.setLngLat(ll);
    const el = S.pulse.getElement(); el.classList.remove("is-new"); void el.offsetWidth; el.classList.add("is-new");
  }
}

function flyToCell(i, zoom) {
  if (!S.mapReady) return;
  const o = { center: [S.grid.lon[i], S.grid.lat[i]], zoom: Math.max(S.map.getZoom(), zoom || 12.3), padding: camPad(),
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
    <line x1="${x(k0)}" x2="${x(k0)}" y1="0" y2="${H}" stroke="${INK}" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"/>`;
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
  $("timeLabel").innerHTML = `<b>${timeText(t)}</b><span class="mono">${esc(t.ist)}</span>`;
  updateCells(animate);
  legend();
  cityCard();
  if (S.cell != null) selectCell(S.cell, true, { refresh: true });
}

function legend() {
  const pm = S.layer === "pm";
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
      <p>${S.planRatio ? "<b>After the planned sensors</b> (nowcast)." : h + "Tall, dark squares are where the model knows least."}</p>`;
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
      <p class="sub" id="ccSub"></p><div id="ccEp"></div>`;
  }
  const band = $("ccBand");
  band.style.setProperty("--b", b[2]); band.textContent = b[1];
  countTo($("ccNum"), v);
  $("ccSub").innerHTML = `<b>${Math.round(S.cityOver[k] * 100)}%</b> of squares above ${S.meta.threshold} · ${esc(timeText(S.meta.times[k]))}`;
  const r = episodeRange(), ep = S.alertsData?.episode;
  let msg = "";
  if (r && ep) {
    const win = `${dayOf(ep.start)} ${hm(ep.start)}–${hm(ep.end)}`;
    if (k < r[0]) msg = `Episode in <b>${r[0] - k} h</b> · ${win}`;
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
    else if (opts.pan && !S.map.getBounds().contains([S.grid.lon[i], S.grid.lat[i]])) S.map.easeTo({ center: [S.grid.lon[i], S.grid.lat[i]], padding: camPad(), duration: REDUCED ? 0 : 450 });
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
  const kindLabel = c.kind === "forecast" ? "Forecast" : "Estimate · no sensor in this square";
  const smax = Math.max(c.hi, thr) * 1.15, P = (v) => `${(v / smax) * 100}%`;
  const conf = c.confidence[0].toUpperCase() + c.confidence.slice(1);
  const drow = (col, name, v) => `<li><i style="background:${col}"></i>${name}<b>${v >= 0 ? "" : "−"}${fmt(Math.abs(v), 1)}</b></li>`;
  $("cellEmpty").hidden = true;
  $("cellBody").hidden = false;
  $("cellBody").innerHTML = `
    <section class="readout" style="--b:${band[2]}">
      <div class="readout__top"><p class="eyebrow" style="margin:0">${kindLabel}</p><span class="band" style="--b:${band[2]}">${band[1]}</span></div>
      <h2 class="big"><b id="bigNum">${fmt(c.pm25)}</b><span>${UNIT}<br>PM2.5</span></h2>
      <p class="sub">${esc(S.meta.times[c.k].ist)} · sub-index <b>${c.subindex_hourly_indicative}</b> now, <b>${c.subindex_rolling24_end}</b> over 24 h</p>
      <div class="rangebar" role="img" aria-label="90% range ${fmt(c.lo)} to ${fmt(c.hi)} ${UNIT}; the standard is ${thr}">
        <div class="rangebar__axis"></div>
        <div class="rangebar__band" style="left:${P(c.lo)};width:calc(${P(c.hi)} - ${P(c.lo)})"></div>
        <div class="rangebar__thr" style="left:${P(thr)}"><span>${thr} std</span></div>
        <div class="rangebar__med" style="left:${P(c.pm25)}"></div>
      </div>
      <div class="rangebar__l"><span>90% range ${fmt(c.lo)}–${fmt(c.hi)}</span><span>${fmt(smax)}</span></div>
      <div class="evid"><span class="pill ${c.confidence}">${conf} local evidence · ${c.local_evidence_pct}%</span>Nearest station <b class="num">${c.nearest_station_km} km</b></div>
    </section>
    <p class="muted small" style="margin:10px 2px 0">The official AQI uses 24-hour averages of several pollutants; this band uses PM2.5 alone.</p>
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

// panel content slides up into place, a few pixels, card after card
function enter(el) {
  if (!el || !HAS_GSAP || REDUCED) return;
  gsap.fromTo(el.children, { y: 10, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.38, stagger: 0.035, ease: "power2.out", clearProps: "transform,opacity,visibility" });
}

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
        tooltip: { filter: (it) => it.datasetIndex === 2, backgroundColor: "#fff", titleColor: INK, bodyColor: INK, borderColor: "#e6e6e1", borderWidth: 1,
          padding: 10, displayColors: false, titleFont: { weight: "600" }, bodyFont: { family: "'JetBrains Mono', monospace" },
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
  const w = S.meta.weather_now;
  $("cityStats").innerHTML = `
    <div class="tile"><b>${n}</b>1 km squares estimated</div>
    <div class="tile"><b>${S.meta.n_stations}</b>stations used</div>
    <div class="tile"><b>${Math.round((low / n) * 100)}<small>%</small></b>of the city has little station evidence</div>
    <div class="tile warn"><b>${fmt(peak)}</b>${UNIT}, highest forecast in 48 h</div>
    <div class="tile"><b>${S.meta.n_facilities.toLocaleString("en-IN")}</b>schools and health sites mapped</div>
    <div class="tile"><b>${fmt(w.wind_ms, 1)}<small> m/s</small></b>wind from ${fmt(w.wind_from_deg)}°</div>`;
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
      <div class="tile warn"><b>${a.counts.WARNING}</b>warnings: likely above ${S.meta.threshold}</div>
      <div class="tile verify"><b>${a.counts.VERIFY}</b>verify: possible, weak evidence</div>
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
          <p class="names">${names(x)}</p>
        </div>
        <div class="actions">
          <button class="ibtn" type="button" data-action="zoom" data-cell="${x.cell}" aria-label="Show on map">${ICON.map}Map</button>
          <button class="ibtn" type="button" data-action="adv" data-id="${x.id}" data-lang="en" aria-label="Copy the advisory in English">${ICON.copy}Advisory</button>
          <button class="ibtn" type="button" data-action="adv" data-id="${x.id}" data-lang="kn" aria-label="Copy the advisory in Kannada"><span lang="kn">ಕನ್ನಡ</span></button>
          <span class="pill ${x.confidence}" style="margin-left:auto">${x.confidence} evidence</span>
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
      <p class="hot__more">90% ${fmt(x.lo)}–${fmt(x.hi)} · road share ${fmt(x.drivers.road_proximity, 1)} · ${plural(x.facilities, "sensitive site", "sensitive sites")} · station ${x.nearest_station_km} km</p>
      <div class="hot__act"><span>${esc(x.suggested_action)}</span>
        <button class="ibtn" type="button" data-action="zoom" data-cell="${x.cell}" aria-label="Show hotspot ${i + 1} on the map">${ICON.map}Map</button></div></article>`; }).join("")
      : '<p class="empty">No hotspots in this run.</p>'}`;
  if (!$("tab-hot").hidden) enter($("tab-hot"));
}

/* ---------- Sensor planner ---------- */
async function runPlan() {
  const btn = $("planBtn");
  btn.disabled = true; btn.textContent = "Planning…";
  try {
    const body = { k: +$("kInput").value, vuln_emphasis: +$("vInput").value, pollution_emphasis: +$("pInput").value };
    const p = await api("/api/plan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    S.planRatio = p.sd_ratio_after;
    clearMarkers();
    if (S.mapReady) {
      const add = (s, cls, html, title, d) => {
        const el = document.createElement("div");
        el.className = cls; el.innerHTML = html; el.title = title; el.style.animationDelay = d + "ms";
        S.planMarkers.push(new maplibregl.Marker({ element: el, anchor: "bottom" }).setLngLat([s.lon, s.lat]).addTo(S.map));
      };
      p.sites.forEach((s, j) => add(s, "site-icon", `<span><b>${s.rank}</b></span>`, s.reason, 120 * j));
      p.naive_sites.forEach((s, j) => add(s, "naive-icon", "<span>×</span>", "Naive pick: most polluted square", 120 * (p.sites.length + j)));
      const b = new maplibregl.LngLatBounds();
      p.sites.concat(p.naive_sites).forEach((s) => b.extend([s.lon, s.lat]));
      const pad = camPad();
      S.map.fitBounds(b, { padding: { top: pad.top + 40, bottom: pad.bottom + 30, left: pad.left + 30, right: pad.right + 30 }, maxZoom: 12,
        pitch: S.view === "3d" ? PITCH_3D : 0, bearing: S.view === "3d" ? BEARING_3D : 0, duration: REDUCED ? 0 : 1400 });
    }
    setLayer("unc");
    const better = p.naive_reduction_pct > 0 ? (p.ewu_reduction_pct / p.naive_reduction_pct).toFixed(1) + "×" : "Far";
    const top = Math.max(p.ewu_reduction_pct, p.naive_reduction_pct, 1);
    $("planOut").innerHTML = `
      <div class="cmp" role="img" aria-label="Blind-spot risk removed: this plan ${p.ewu_reduction_pct}%, the most-polluted plan ${p.naive_reduction_pct}%">
        <div class="cmp__row"><span>This plan</span><div class="cmp__bar"><i style="width:${(p.ewu_reduction_pct / top) * 100}%"></i></div><b>${p.ewu_reduction_pct}%</b></div>
        <div class="cmp__row naive"><span>Most polluted (×)</span><div class="cmp__bar"><i style="width:${(p.naive_reduction_pct / top) * 100}%"></i></div><b>${p.naive_reduction_pct}%</b></div>
      </div>
      <div class="callout"><b>${better}</b> more blind-spot risk removed for the same ${p.K} sensors. Assumed cost ₹${p.cost_inr.toLocaleString("en-IN")}
        (₹${p.unit_cost_assumption_inr.toLocaleString("en-IN")} a node, an editable assumption).</div>
      <p class="muted small">The map now shows uncertainty <b>after</b> deployment. Clear the plan to compare.</p>
      ${p.sites.map((s) => `<article class="card site">
        <span class="site__n"><b>${s.rank}</b></span>
        <div><div class="row"><b>Site ${s.rank}</b><span class="pill high">−${s.gain_pct}% risk</span></div>
          <p>${esc(s.reason).replace(/ug\/m3/g, UNIT)}</p>
          <div class="row" style="margin-top:8px"><span class="muted small">${esc(s.status)}</span>
            <button class="ibtn" type="button" data-action="zoom" data-cell="${s.cell}" aria-label="Show site ${s.rank} on the map">${ICON.map}Map</button></div></div></article>`).join("")}
      <button class="btn btn--ghost btn--sm" type="button" data-action="clearplan">Clear plan</button>
      <p class="muted small" style="margin-top:12px">Method: ${esc(p.method)}.</p>`;
    enter($("planOut"));
    if (HAS_GSAP && !REDUCED) gsap.from("#planOut .cmp__bar i", { scaleX: 0, duration: 0.8, stagger: 0.12, ease: "power3.out" });
  } catch (e) {
    $("planOut").innerHTML = `<p class="muted">The planner didn’t run (${esc(e.message)}). Check that the server is running, then try again.</p>`;
  } finally { btn.disabled = false; btn.textContent = "Plan sensor sites"; }
}

function clearMarkers() { S.planMarkers.forEach((m) => m.remove()); S.planMarkers = []; }
function clearPlan() {
  S.planRatio = null;
  clearMarkers();
  $("planOut").innerHTML = "";
  render();
  $("planBtn").focus();
}

/* ---------- Model card ---------- */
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
    <section class="sec">
      <div class="sec__h"><h3>Hide a station, predict it</h3><span>MAE, ${UNIT}</span></div>
      <div class="mbars">${models.map(([n, s]) => `<div class="mbar${s.mae === best ? " best" : ""}"><span>${esc(n)}</span><b>${s.mae}</b><i style="width:${(s.mae / worst) * 100}%"></i></div>`).join("")}</div>
      <p class="muted small">${v.loso.n_predictions} held-out predictions over the last 24 hours. Lower is better.</p>
    </section>
    <section class="sec">
      <div class="sec__h"><h3>Forecast error by lead time</h3><span>backtest, MAE</span></div>
      <div class="chartbox"><canvas id="btChart" role="img" aria-label="Forecast error by lead time for AeroTwin, persistence and raw CAMS"></canvas></div>
    </section>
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
        <li>The sub-index uses PM2.5 only; the official Indian AQI needs at least three pollutants and CPCB completeness rules.</li>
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

/* ---------- Tabs, layer, timeline, camera, keyboard ---------- */
function showTab(name, focus) {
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
  const on = force != null ? force : !S.playing;
  clearInterval(S.playing); S.playing = null;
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

// the simulated-stations note
$("modeBadge").addEventListener("click", () => {
  if (!$("modeBadge").classList.contains("sim")) return;
  const n = $("simNote"), open = n.hidden; n.hidden = !open; $("modeBadge").setAttribute("aria-expanded", open);
});
document.addEventListener("click", (e) => { if (!e.target.closest(".chipwrap")) { $("simNote").hidden = true; $("modeBadge").setAttribute("aria-expanded", false); } });
document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !$("simNote").hidden) { $("simNote").hidden = true; $("modeBadge").focus(); } });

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
[["kInput", "kVal", 0], ["vInput", "vVal", 1], ["pInput", "pVal", 1]].forEach(([i, o, d]) => {
  const el = $(i), fill = () => el.style.setProperty("--p", ((el.value - el.min) / (el.max - el.min)) * 100 + "%");
  fill();
  el.addEventListener("input", (e) => { $(o).textContent = (+e.target.value).toFixed(d); fill(); });
});

// One delegated handler for every button rendered into the panels
$("panel").addEventListener("click", (e) => {
  const b = e.target.closest("[data-action]");
  if (!b) return;
  const a = b.dataset.action;
  if (a === "zoom") selectCell(+b.dataset.cell, false, { fly: true, zoom: 13.6 });
  else if (a === "adv") copyAdv(b.dataset.id, b.dataset.lang);
  else if (a === "filter") loadAlerts(b.dataset.f);
  else if (a === "clearplan") clearPlan();
});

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
  const b = $("refreshBtn"); b.disabled = true; toast("Refreshing the data, about 2 minutes…");
  try { await api("/api/refresh", { method: "POST" }); location.reload(); }
  catch (e) { toast("Refresh failed: still using the cached data"); b.disabled = false; }
});

init().catch((e) => {
  document.body.insertAdjacentHTML("afterbegin",
    `<div role="alert" style="position:fixed;top:70px;left:50%;transform:translateX(-50%);z-index:3000;background:#fdeeec;color:#5e170f;padding:10px 16px;border-radius:999px;font-size:13px">
      The data didn’t load from the server (${esc(e.message)}). Start it with run.ps1, then reload this page.</div>`);
});
