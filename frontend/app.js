/* AeroTwin AI live map: vanilla JS + MapLibre GL (3D) + GSAP + Chart.js */
const S = { layer: "pm", view: "3d", k: 0, cell: null, planRatio: null, planMarkers: [], chart: null, playing: null,
            grow: 0, v3: 1, H: null, T: null, mapReady: false };
const $ = (id) => document.getElementById(id);
const api = (p, opt) => fetch(p, opt).then((r) => { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); });
const fmt = (v, d = 0) => (v == null ? "–" : Number(v).toFixed(d));
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const INK = "#232323", GREEN = "#0b5e3c", RED = "#b42318";
const REDUCED = matchMedia("(prefers-reduced-motion: reduce)").matches;
const HAS_GSAP = typeof gsap !== "undefined";
if (HAS_GSAP) gsap.ticker.lagSmoothing(0); // keep to real time even when frames are throttled
const STYLE = "https://tiles.openfreemap.org/styles/positron";
const M_PER_UG = 46;             // column height in metres per µg/m³ at city zoom (exaggerated so the city reads in 3D)
const PITCH_3D = 52, BEARING_3D = -17;

// CPCB PM2.5 breakpoints as colour anchors (continuous ramp inside each band)
const PM_STOPS = [[0, [26, 152, 80]], [15, [102, 189, 99]], [30, [217, 239, 139]], [45, [254, 224, 139]],
                  [60, [253, 174, 97]], [90, [244, 109, 67]], [120, [215, 48, 39]], [250, [127, 0, 0]]];
// Uncertainty: a single-hue slate-blue ramp (log SD), light = sure, dark = unsure
const UNC_STOPS = [[0, [241, 245, 249]], [0.08, [176, 196, 222]], [0.16, [76, 114, 163]], [0.25, [22, 45, 84]]];
const DRIVER = { regional: "#b8bfc7", station: "#4c72a3", road: "#e0893a", local: "#2f8f83" };
// CPCB National AQI bands for 24-h PM2.5 (µg/m³) and their official colours
const AQI_BANDS = [[30, "Good", "#00b050"], [60, "Satisfactory", "#92d050"], [90, "Moderate", "#e3c400"],
                   [120, "Poor", "#ff9900"], [250, "Very poor", "#e8170e"], [Infinity, "Severe", "#a50000"]];
const aqiBand = (v) => AQI_BANDS.find((b) => v <= b[0]);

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
const mix = (c, to, t) => c.map((v, j) => v + (to[j] - v) * t);
const rgb = (c) => `rgb(${c.map(Math.round).join(",")})`;
const ramp = (stops, v) => rgb(rampRGB(stops, v));

/* ---------- URL state: ?cell=…&k=… and #tab ---------- */
const TABS = ["cell", "alerts", "plan", "hot", "model"];
function readUrl() {
  const q = new URLSearchParams(location.search);
  const tab = location.hash.slice(1);
  return { cell: q.has("cell") ? +q.get("cell") : null, k: q.has("k") ? +q.get("k") : null, tab: TABS.includes(tab) ? tab : null };
}
function writeUrl() {
  const q = new URLSearchParams();
  if (S.cell != null) q.set("cell", S.cell);
  if (S.k !== S.meta.k0) q.set("k", S.k);
  const tab = document.querySelector('.tab[aria-selected="true"]')?.dataset.tab || "cell";
  const url = (q.toString() ? "?" + q : location.pathname) + (tab !== "cell" ? "#" + tab : "");
  history.replaceState(null, "", url);
}

async function init() {
  const [meta, grid, frames, stations] = await Promise.all([
    api("/api/meta"), api("/api/grid"), api("/api/frames"), api("/api/stations")]);
  const ncols = new Set(grid.lon).size, n = grid.lat.length;
  Object.assign(S, { meta, grid, frames, stations, ncols, k: meta.k0, H: new Float32Array(n), T: new Float32Array(n) });
  // distance of each square from the centre, 0–1: the intro grows the city outwards in a wave
  const cla = (meta.bbox[0] + meta.bbox[2]) / 2, clo = (meta.bbox[1] + meta.bbox[3]) / 2;
  const dist = grid.lat.map((la, i) => Math.hypot(la - cla, grid.lon[i] - clo));
  const dmax = Math.max(...dist);
  S.dist = dist.map((d) => d / dmax);
  const sim = meta.data_mode === "simulated";
  $("modeBadge").textContent = sim ? "Stations: simulated" : "Stations: measured";
  $("modeBadge").classList.toggle("sim", sim);
  $("simBanner").hidden = !sim;
  $("issueTime").textContent = "Issued " + meta.times[meta.k0].ist;
  $("slider").max = meta.times.length - 1;

  const u = readUrl();
  if (u.k != null && u.k >= 0 && u.k < meta.times.length) S.k = u.k;
  $("slider").value = S.k;
  S.pendingCell = u.cell != null && u.cell >= 0 && u.cell < n ? u.cell : null;
  buildMap();
  render();
  cityStats();
  showTab(u.tab || "cell", false);
  if (S.pendingCell != null) selectCell(S.pendingCell, true);
  loadAlerts(); loadHotspots(); loadModel();
}

/* ---------- The 3D map ---------- */
function cellFeature(i) {
  const la = S.grid.lat[i], lo = S.grid.lon[i];
  const a = (S.meta.dlat / 2) * 0.9, b = (S.meta.dlon / 2) * 0.9; // a thin street between columns
  return { type: "Feature", properties: { i }, geometry: { type: "Polygon",
    coordinates: [[[lo - b, la - a], [lo + b, la - a], [lo + b, la + a], [lo - b, la + a], [lo - b, la - a]]] } };
}

function mapFailed(msg) {
  $("mapLoad").hidden = true;
  $("map").innerHTML = `<p class="mapfail">${msg} The side panels still work.</p>`;
}

function buildMap() {
  if (typeof maplibregl === "undefined") return mapFailed("The map library could not load (are you offline?).");
  const { bbox } = S.meta;
  let map;
  try {
    map = S.map = new maplibregl.Map({
      container: "map", style: STYLE, bounds: [[bbox[1], bbox[0]], [bbox[3], bbox[2]]],
      fitBoundsOptions: { padding: { top: 40, bottom: 110, left: 40, right: 40 } },
      maxPitch: 72, keyboard: false, attributionControl: { compact: true }, fadeDuration: 150 });
  } catch (e) {
    return mapFailed("This browser can’t draw the 3D map (WebGL is off).");
  }
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), "top-left");
  map.on("load", onMapLoad);
}

function onMapLoad() {
  const map = S.map;
  const layers = map.getStyle().layers;
  const firstSymbol = layers.find((l) => l.type === "symbol")?.id;
  // a quieter basemap: drop shields and small road names, keep places and main roads
  layers.forEach((l) => { if (l.type === "symbol" && /shield|highway-name-(path|minor)|poi/.test(l.id)) map.setLayoutProperty(l.id, "visibility", "none"); });
  try {
    map.setSky({ "sky-color": "#eef4f1", "horizon-color": "#ffffff", "fog-color": "#ffffff",
                 "sky-horizon-blend": 0.6, "horizon-fog-blend": 0.7, "fog-ground-blend": 0.85, "atmosphere-blend": 0 });
  } catch { /* older style spec: no sky */ }
  map.setLight({ anchor: "viewport", color: "#ffffff", intensity: 0.32, position: [1.4, 205, 32] });

  map.addSource("cells", { type: "geojson", data: { type: "FeatureCollection", features: S.grid.lat.map((_, i) => cellFeature(i)) }, promoteId: "i" });
  const fsH = ["coalesce", ["feature-state", "h"], 0];
  map.addLayer({ id: "buildings-3d", type: "fill-extrusion", source: "openmaptiles", "source-layer": "building", minzoom: 13,
    paint: { "fill-extrusion-color": "#e4e7e5", "fill-extrusion-height": ["coalesce", ["get", "render_height"], 8],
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
      "fill-extrusion-opacity": ["interpolate", ["linear"], ["zoom"], 12, 0.9, 14.5, 0.5],
      "fill-extrusion-vertical-gradient": true } }, firstSymbol);

  map.addSource("stations", { type: "geojson", data: { type: "FeatureCollection", features: S.stations.map((s, j) => ({
    type: "Feature", id: j, properties: { j }, geometry: { type: "Point", coordinates: [s.lon, s.lat] } })) } });
  map.addLayer({ id: "stations", type: "circle", source: "stations",
    paint: { "circle-radius": ["interpolate", ["linear"], ["zoom"], 10, 5, 14, 8], "circle-color": "#ffffff",
             "circle-stroke-color": INK, "circle-stroke-width": 2.2, "circle-pitch-alignment": "viewport" } });

  // hover: one popup, stations win over squares
  const pop = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 14, className: "mpop", maxWidth: "260px" });
  let hov = null;
  const clearHover = () => { if (hov != null) map.setFeatureState({ source: "cells", id: hov }, { hover: false }); hov = null; };
  map.on("mousemove", (e) => {
    const f = map.queryRenderedFeatures(e.point, { layers: ["stations", "cells-3d"] })[0];
    if (!f) { clearHover(); pop.remove(); map.getCanvas().style.cursor = ""; return; }
    map.getCanvas().style.cursor = "pointer";
    if (f.layer.id === "stations") {
      clearHover();
      const s = S.stations[f.properties.j];
      pop.setLngLat([s.lon, s.lat]).setHTML(`<b>${esc(s.name)}</b><span>${fmt(s.latest)} µg/m³ · ${s.data_type === "simulated" ? "simulated station" : "measured station"}</span>`).addTo(map);
      return;
    }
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
  paintColors();
  applyHeights();
  if (S.cell != null) markSelected(S.cell, null);
  intro();
}

function hoverHtml(i) {
  const k = S.k, v = S.frames.med[k][i], b = aqiBand(v), t = S.meta.times[k];
  return `<b>${fmt(v)} µg/m³</b><span><i style="background:${b[2]}"></i>${b[1]} · ${timeText(t)}</span>`;
}

// the city rises out of the map in a wave from the centre, while the camera tilts
function intro() {
  const map = S.map;
  const done = () => { $("mapLoad").classList.add("is-done"); setTimeout(() => { $("mapLoad").hidden = true; $("mapLoad").querySelector("[data-hairline]")?.hl?.stop(); }, 500); };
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
  for (let i = 0; i < S.grid.lat.length; i++) {
    let c;
    if (S.layer === "pm") {
      const ev = f.evid[k][i];
      c = mix(rampRGB(PM_STOPS, f.med[k][i]), [246, 246, 244], ev >= 0.6 ? 0 : ev >= 0.25 ? 0.16 : 0.3); // faded = little evidence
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
    map.setFeatureState({ source: "cells", id: i }, { h: S.H[i] * e * S.v3 });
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
  const o = { center: [S.grid.lon[i], S.grid.lat[i]], zoom: Math.max(S.map.getZoom(), zoom || 12.3),
    pitch: S.view === "3d" ? 58 : 0, bearing: S.map.getBearing(), speed: 0.9, curve: 1.3, essential: true };
  if (REDUCED) o.duration = 0; // a duration key set to undefined becomes NaN inside flyTo
  S.map.flyTo(o);
}

function timeText(t) {
  return t.kind === "forecast" ? `Forecast +${t.offset_h} h` : t.offset_h === 0 ? "Now (estimate)" : `Estimate ${t.offset_h} h`;
}

function render(animate) {
  const t = S.meta.times[S.k];
  $("timeLabel").innerHTML = `<b>${timeText(t)}</b> · ${t.ist}`;
  updateCells(animate);
  legend();
  if (S.cell != null) selectCell(S.cell, true, { refresh: true });
}

function legend() {
  const pm = S.layer === "pm";
  const stops = pm ? PM_STOPS : UNC_STOPS;
  const max = stops[stops.length - 1][0];
  const grad = stops.map(([v, c]) => `rgb(${c}) ${(v / max) * 100}%`).join(",");
  const h = S.view === "3d" ? "Height and colour both show it. " : "";
  $("legend").innerHTML = pm
    ? `<b>PM2.5, µg/m³</b><div class="ramp" style="background:linear-gradient(90deg,${grad})"></div>
       <div class="ticks"><span>0</span><span>60</span><span>120</span><span>250</span></div>
       <p>${h}Faded squares have little station evidence. Dots are stations. 60 is India’s 24-hour standard.</p>`
    : `<b>Uncertainty (log SD)</b><div class="ramp" style="background:linear-gradient(90deg,${grad})"></div>
       <div class="ticks"><span>Sure</span><span>±15%</span><span>±30%</span><span>±50%</span></div>
       ${S.planRatio ? "<p><b>After the planned sensors</b> (nowcast)</p>" : `<p>${h}Tall, dark squares are where the model knows least.</p>`}`;
}

async function selectCell(i, keepTab, opts = {}) {
  const prev = S.cell, isNew = prev !== i;
  S.cell = i;
  if (S.mapReady) {
    if (isNew || !opts.refresh) markSelected(i, prev);
    if (opts.fly) flyToCell(i, opts.zoom);
    else if (opts.pan && !S.map.getBounds().contains([S.grid.lon[i], S.grid.lat[i]])) S.map.easeTo({ center: [S.grid.lon[i], S.grid.lat[i]], duration: REDUCED ? 0 : 450 });
  }
  if (!keepTab) showTab("cell");
  writeUrl();
  const c = await api(`/api/cell/${i}?k=${S.k}`);
  if (S.cell !== i) return; // a newer selection won
  const band = aqiBand(c.pm25), oldVal = S.shownPm;
  const d = c.drivers;
  const pos = (v) => Math.max(0, v);
  const tot = Math.max(1, d.regional_background + pos(d.station_calibration) + pos(d.road_proximity) + pos(d.local_unexplained));
  const seg = (v, col) => `<span style="width:${(pos(v) / tot) * 100}%;background:${col}"></span>`;
  const kindLabel = c.kind === "forecast" ? "Forecast" : "Estimate, no sensor here";
  $("cellEmpty").hidden = true;
  $("cellBody").hidden = false;
  $("cellBody").innerHTML = `
    <p class="kicker">${kindLabel} · ${S.meta.times[c.k].ist}</p>
    <h2 class="big"><span id="bigNum">${fmt(c.pm25)}</span> <span class="unit">µg/m³ PM2.5</span></h2>
    <p class="aqi" style="--aqi:${band[2]}"><i></i>AQI band <b>${band[1]}</b> · PM2.5 sub-index ${c.subindex_hourly_indicative}, rolling 24 h ${c.subindex_rolling24_end}</p>
    <div class="range">90% range <b class="num">${fmt(c.lo)}–${fmt(c.hi)}</b>
      <span class="pill ${c.confidence}">${c.confidence[0].toUpperCase() + c.confidence.slice(1)} local evidence · ${c.local_evidence_pct}%</span></div>
    <p class="muted" style="margin-top:8px">The official AQI uses 24-hour averages of several pollutants; this band uses PM2.5 alone.
      Nearest station ${c.nearest_station_km} km.</p>
    <h3>What drives this estimate</h3>
    <p class="muted">Indicators to inspect, not confirmed sources.</p>
    <div class="drivers">${seg(d.regional_background, DRIVER.regional)}${seg(d.station_calibration, DRIVER.station)}${seg(d.road_proximity, DRIVER.road)}${seg(d.local_unexplained, DRIVER.local)}</div>
    <div class="dlegend">
      <span><i class="dot" style="background:${DRIVER.regional}"></i>Regional background ${fmt(d.regional_background, 1)}</span>
      <span><i class="dot" style="background:${DRIVER.station}"></i>Station calibration ${fmt(d.station_calibration, 1)}</span>
      <span><i class="dot" style="background:${DRIVER.road}"></i>Road proximity ${fmt(d.road_proximity, 1)}</span>
      <span><i class="dot" style="background:${DRIVER.local}"></i>Local or unexplained ${fmt(d.local_unexplained, 1)}</span>
    </div>
    <h3>72-hour timeline</h3>
    <div class="chartbox"><canvas id="cellChart" role="img" aria-label="PM2.5 median and 90% range for this square over 72 hours, with the 60 µg/m³ standard"></canvas></div>
    <h3>Sensitive sites in this square (${c.facility_count})</h3>
    ${c.facilities.length ? `<ul class="facs">${c.facilities.map((f) => `<li><span class="pill kind">${esc(f.kind)}</span> ${esc(f.name)}</li>`).join("")}</ul>`
      : '<p class="muted">No schools or health sites mapped here in OpenStreetMap.</p>'}`;
  drawCellChart(c);
  S.shownPm = c.pm25;
  if (isNew && !opts.refresh) enter($("cellBody"));
  if (HAS_GSAP && !REDUCED && oldVal != null && oldVal !== c.pm25) {
    const o = { v: oldVal };
    gsap.to(o, { v: c.pm25, duration: 0.5, ease: "power2.out", onUpdate: () => { const el = $("bigNum"); if (el) el.textContent = fmt(o.v); } });
  }
}

// panel content slides up into place, a few pixels, card after card
function enter(el) {
  if (!el || !HAS_GSAP || REDUCED) return;
  gsap.fromTo(el.children, { y: 10, autoAlpha: 0 }, { y: 0, autoAlpha: 1, duration: 0.38, stagger: 0.03, ease: "power2.out", clearProps: "transform,opacity,visibility" });
}

function drawCellChart(c) {
  if (typeof Chart === "undefined") return;
  const labels = S.meta.times.map((t) => (t.offset_h % 12 === 0 ? (t.offset_h > 0 ? "+" : "") + t.offset_h + " h" : ""));
  const thr = S.meta.threshold, now = S.meta.k0, cur = S.k;
  const vline = { id: "vline", afterDraw(ch) {
    const x = ch.scales.x, y = ch.scales.y, ctx = ch.ctx;
    [[now, INK, "now"], [cur, GREEN, ""]].forEach(([i, col, txt]) => {
      const px = x.getPixelForValue(i); ctx.save(); ctx.strokeStyle = col; ctx.setLineDash(i === now ? [4, 3] : []);
      ctx.beginPath(); ctx.moveTo(px, y.top); ctx.lineTo(px, y.bottom); ctx.stroke();
      if (txt) { ctx.fillStyle = col; ctx.font = "11px 'Reddit Sans', system-ui"; ctx.fillText(txt, px + 3, y.top + 10); }
      ctx.restore(); });
  } };
  if (S.chart) S.chart.destroy();
  S.chart = new Chart($("cellChart"), {
    type: "line",
    data: { labels, datasets: [
      { data: c.series.lo, borderWidth: 0, pointRadius: 0, fill: false },
      { data: c.series.hi, borderWidth: 0, pointRadius: 0, fill: "-1", backgroundColor: "rgba(11,94,60,.14)", label: "90% range" },
      { data: c.series.med, borderColor: INK, borderWidth: 2, pointRadius: 0, label: "Median" },
      { data: labels.map(() => thr), borderColor: RED, borderDash: [5, 4], borderWidth: 1, pointRadius: 0, label: "Standard (60)" },
    ] },
    options: { animation: false, maintainAspectRatio: false, plugins: { legend: { display: false },
      tooltip: { callbacks: { title: (it) => S.meta.times[it[0].dataIndex].ist } } },
      scales: { x: { grid: { display: false }, ticks: { autoSkip: false, maxRotation: 0, color: "#686868" } },
                y: { beginAtZero: true, grid: { color: "#eeeeee" }, ticks: { color: "#686868" }, title: { display: true, text: "µg/m³" } } } },
    plugins: [vline],
  });
}

function cityStats() {
  const k = S.meta.k0, med = S.frames.med[k], ev = S.frames.evid[k];
  const low = ev.filter((v) => v < 0.25).length, n = med.length;
  const fut = S.frames.med.slice(k + 1);
  const peak = Math.max(...fut.map((r) => Math.max(...r)));
  const w = S.meta.weather_now;
  $("cityStats").innerHTML = `
    <div class="stat"><b>${n}</b>1 km squares estimated</div>
    <div class="stat"><b>${S.meta.n_stations}</b>stations used</div>
    <div class="stat"><b>${Math.round((low / n) * 100)}%</b>of the city has little station evidence</div>
    <div class="stat"><b>${fmt(peak)}</b>µg/m³, highest forecast in 48 h</div>
    <div class="stat"><b>${S.meta.n_facilities.toLocaleString("en-IN")}</b>schools and health sites mapped</div>
    <div class="stat"><b>${fmt(w.wind_ms, 1)} m/s</b>wind from ${fmt(w.wind_from_deg)}°</div>`;
}

/* ---------- Warnings ---------- */
async function loadAlerts(filter = "ALL") {
  S.alertsCache = S.alertsCache || {};
  const a = S.alertsCache[filter] || (S.alertsCache[filter] =
    await api("/api/alerts?limit=80" + (filter === "ALL" ? "" : "&tier=" + filter)));
  S.alertsData = a;
  const list = a.alerts;
  const label = { ALL: "All", WARNING: "Warnings", VERIFY: "Verify" };
  $("tab-alerts").innerHTML = `
    <h2>48-hour warnings for schools and hospitals</h2>
    ${a.episode ? `<div class="episode"><b>City-wide episode</b> from ${a.episode.start} to ${a.episode.end}:
      up to ${a.episode.peak_fraction_pct}% of the city above ${S.meta.threshold} µg/m³. ${esc(a.episode.message)}</div>` : ""}
    <p class="muted"><b>${a.counts.WARNING}</b> places get a <b>warning</b> (likely above ${S.meta.threshold} µg/m³) and
      <b>${a.counts.VERIFY}</b> get a <b>verify</b> request (possible, but evidence is weak), covering ${a.counts.facilities_covered.toLocaleString("en-IN")} sites.
      The top ${a.alerts.length} by risk to vulnerable people are listed.</p>
    <div class="filters" role="group" aria-label="Filter warnings">${["ALL", "WARNING", "VERIFY"].map((f) =>
      `<button class="btn btn--sm" type="button" data-action="filter" data-f="${f}" aria-pressed="${f === filter}">${label[f]}</button>`).join("")}</div>
    ${list.length ? list.map((x) => `
      <article class="card ${x.tier}">
        <div class="row"><span class="pill ${x.tier}">${x.tier === "WARNING" ? "Warning" : "Verify"}</span><span class="muted num">in ${x.lead_h} h · ${x.hours} h long</span></div>
        <p class="names">${x.facilities.slice(0, 3).map((f) => esc(f.name)).join(", ")}
          ${x.facility_count > 3 ? `<span class="muted">and ${x.facility_count - 3} more</span>` : ""}</p>
        <div class="num">${x.start} → ${x.end}</div>
        <div>Peak <b class="num">${fmt(x.peak)}</b> µg/m³ (90%: ${fmt(x.peak_lo)}–${fmt(x.peak_hi)}) · <span class="pill ${x.confidence}">${x.confidence} evidence</span></div>
        <div class="actions">
          <button class="btn btn--link" type="button" data-action="zoom" data-lat="${x.lat}" data-lon="${x.lon}" data-cell="${x.cell}">Show on map</button>
          <button class="btn btn--link" type="button" data-action="adv" data-id="${x.id}" data-lang="en">Copy advisory (English)</button>
          <button class="btn btn--link" type="button" data-action="adv" data-id="${x.id}" data-lang="kn" lang="kn">ಕನ್ನಡ ಸೂಚನೆ</button>
        </div>
        <div class="adv" id="adv-${x.id}" hidden></div>
      </article>`).join("")
      : `<p class="empty">No ${filter === "VERIFY" ? "verify requests" : "warnings"} in this forecast run.
           <button class="btn btn--link" type="button" data-action="filter" data-f="ALL">Show all</button></p>`}`;
  if (filter !== "ALL" || S.alertsShown) enter($("tab-alerts"));
  S.alertsShown = true;
}

async function copyAdv(id, lang, btn) {
  const x = S.alertsData.alerts.find((a) => a.id === id);
  const txt = x.advisory[lang];
  const box = $("adv-" + id);
  box.hidden = false;
  box.lang = lang;
  box.textContent = txt + (lang === "kn" ? "\n" + x.advisory.kn_note : "");
  const old = btn.textContent;
  try { await navigator.clipboard.writeText(txt); btn.textContent = "Copied"; }
  catch { btn.textContent = "Shown below; copy it by hand"; }
  setTimeout(() => (btn.textContent = old), 1600);
}

function zoomTo(lat, lon, cell) {
  selectCell(cell, false, { fly: true, zoom: 13.6 });
}

/* ---------- Hotspots ---------- */
async function loadHotspots() {
  const h = await api("/api/hotspots");
  $("tab-hot").innerHTML = `
    <h2>Hotspots right now</h2>
    <p class="muted">Highest estimated PM2.5, one per area. Drivers are indicators for inspection, not proven sources.</p>
    ${h.length ? h.map((x, i) => `<article class="card">
      <div class="row"><b class="num">${i + 1}. ${fmt(x.pm25)} µg/m³</b><span class="pill ${x.confidence}">${x.confidence} evidence</span></div>
      <div class="muted num">90%: ${fmt(x.lo)}–${fmt(x.hi)} · road index ${x.road_index} · ${x.facilities} sensitive sites · station ${x.nearest_station_km} km</div>
      <div class="num">Road share ${fmt(x.drivers.road_proximity, 1)} · local ${fmt(x.drivers.local_unexplained, 1)} µg/m³</div>
      <div class="row"><span>Suggested: <b>${esc(x.suggested_action)}</b></span>
        <button class="btn btn--link" type="button" data-action="zoom" data-lat="${x.lat}" data-lon="${x.lon}" data-cell="${x.cell}">Show on map</button></div></article>`).join("")
      : '<p class="empty">No hotspots in this run.</p>'}`;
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
      S.map.fitBounds(b, { padding: { top: 80, bottom: 130, left: 80, right: 80 }, maxZoom: 12, pitch: S.view === "3d" ? PITCH_3D : 0, duration: REDUCED ? 0 : 1400 });
    }
    setLayer("unc");
    const better = p.naive_reduction_pct > 0 ? (p.ewu_reduction_pct / p.naive_reduction_pct).toFixed(1) + "×" : "Far";
    $("planOut").innerHTML = `
      <div class="compare">
        <div class="stat win"><b>${p.ewu_reduction_pct}%</b>blind-spot risk removed by this plan</div>
        <div class="stat"><b>${p.naive_reduction_pct}%</b>by the “most polluted squares” plan (× on the map)</div>
      </div>
      <p><b>${better}</b> more information for the same ${p.K} sensors. Assumed cost ₹${p.cost_inr.toLocaleString("en-IN")}
        (₹${p.unit_cost_assumption_inr.toLocaleString("en-IN")} a node, an editable assumption).</p>
      <p class="muted">The map now shows uncertainty <b>after</b> deployment. Clear the plan to compare.</p>
      ${p.sites.map((s) => `<article class="card"><div class="row"><b>Site ${s.rank}</b><span class="pill high">−${s.gain_pct}%</span></div>
        <div>${esc(s.reason)}</div><div class="row"><span class="muted">${esc(s.status)}</span>
        <button class="btn btn--link" type="button" data-action="zoom" data-lat="${s.lat}" data-lon="${s.lon}" data-cell="${s.cell}">Show on map</button></div></article>`).join("")}
      <button class="btn btn--ghost btn--sm" type="button" data-action="clearplan">Clear plan</button>
      <p class="muted" style="margin-top:10px">Method: ${esc(p.method)}.</p>`;
    enter($("planOut"));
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
  const best = Math.min(...models.map(([, s]) => s.mae));
  const bt = v.backtest;
  const rec = v.simulation_recovery;
  $("tab-model").innerHTML = `
    <h2>Model card</h2>
    <p class="muted">Every number here is computed live from the data below. Station data: <b>${m.data_mode}</b>.</p>
    <h3>Data sources</h3>
    <table><thead><tr><th scope="col">Source</th><th scope="col">Status</th></tr></thead><tbody>
      ${Object.values(m.provenance).map((p) => `<tr><td>${esc(p.source)}</td><td>${esc(p.status)}<br><span class="muted mono">${esc(p.retrieved_at)}</span></td></tr>`).join("")}
      <tr><td>Stations: ${esc(m.providers.join(", "))}</td><td>${m.data_mode}</td></tr></tbody></table>
    <h3>Spatial accuracy: hide a station, predict it</h3>
    <table><thead><tr><th scope="col">Model</th><th scope="col">MAE</th><th scope="col">RMSE</th><th scope="col">Bias</th></tr></thead><tbody>
      ${models.map(([n, s]) => `<tr><td>${esc(n)}</td><td class="${s.mae === best ? "best" : ""}">${s.mae}</td><td>${s.rmse}</td><td>${s.bias}</td></tr>`).join("")}</tbody></table>
    <p class="muted">${v.loso.n_predictions} held-out predictions, in µg/m³. The 90% ranges held the true value
      <b>${v.loso.interval_coverage_90}%</b> of the time (target 90%).</p>
    <h3>Forecast accuracy by lead time (backtest)</h3>
    <div class="chartbox"><canvas id="btChart" role="img" aria-label="Forecast error by lead time for AeroTwin, persistence and raw CAMS"></canvas></div>
    <table><thead><tr><th scope="col">Lead</th><th scope="col">AeroTwin</th><th scope="col">Persistence</th><th scope="col">Raw CAMS</th></tr></thead><tbody>
      ${bt.map((r) => `<tr><td>${r.horizon}</td><td class="best">${fmt(r.aerotwin_mae, 1)}</td><td>${fmt(r.persistence_mae, 1)}</td><td>${fmt(r.cams_mae, 1)}</td></tr>`).join("")}</tbody></table>
    <h3>Fitted model</h3>
    <table><tbody>
      <tr><th scope="row">Kernel</th><td>${esc(v.gp.kernel)}</td></tr>
      <tr><th scope="row">Length scale</th><td>${v.gp.length_scale_km} km (along-wind ×${v.gp.along_wind_stretch})</td></tr>
      <tr><th scope="row">Road effect b1</th><td>${m.model.road_effect_b1}${rec ? ` <span class="muted">(simulation truth ${rec.road_effect_true})</span>` : ""}</td></tr>
      <tr><th scope="row">Local memory τ</th><td>${v.tau_h} h</td></tr>
      <tr><th scope="row">Forecast spread</th><td>${esc(m.model.forecast_sd_source)}</td></tr>
      <tr><th scope="row">Selection</th><td>${esc(v.gp.selected_by)}</td></tr></tbody></table>
    <h3>Limitations</h3>
    <ul class="lim">
      <li>CAMS has about 45 km resolution; local detail comes from stations and road density. The 1 km grid is a display resolution, not a validated accuracy.</li>
      <li>Road density stands in for emissions; it is not measured traffic. Drivers are indicators for inspection.</li>
      <li>The sub-index uses PM2.5 only; the official Indian AQI needs at least three pollutants and CPCB completeness rules.</li>
      <li>${m.data_mode === "simulated" ? "Station data are simulated: set OPENAQ_API_KEY to run on real CPCB data." : "Validated over a few days only; a seasonal validation is still needed."}</li>
      <li>Sensor sites are candidates: each still needs a field check (power, security, siting rules).</li>
    </ul>`;
  if (typeof Chart !== "undefined") {
    new Chart($("btChart"), { type: "bar",
      data: { labels: bt.map((r) => r.horizon), datasets: [
        { label: "AeroTwin", data: bt.map((r) => r.aerotwin_mae), backgroundColor: INK },
        { label: "Persistence", data: bt.map((r) => r.persistence_mae), backgroundColor: "#b8bfc7" },
        { label: "Raw CAMS", data: bt.map((r) => r.cams_mae), backgroundColor: "#4c72a3" }] },
      options: { animation: false, maintainAspectRatio: false,
        plugins: { legend: { labels: { boxWidth: 12, color: INK } } },
        scales: { x: { grid: { display: false } }, y: { grid: { color: "#eeeeee" }, title: { display: true, text: "MAE µg/m³" } } } } });
  }
}

/* ---------- Tabs, layer, timeline, keyboard ---------- */
function showTab(name, focus) {
  document.querySelectorAll(".tab").forEach((b) => {
    const on = b.dataset.tab === name;
    b.setAttribute("aria-selected", on); b.tabIndex = on ? 0 : -1;
    if (on && focus) b.focus();
  });
  const was = document.querySelector(".tabbody:not([hidden])");
  document.querySelectorAll(".tabbody").forEach((d) => (d.hidden = d.id !== "tab-" + name));
  const now = $("tab-" + name);
  if (now !== was) enter(now);
  moveInk();
  if (S.meta) writeUrl();
}
function moveInk() {
  const ink = document.querySelector(".tabs__ink"), b = document.querySelector('.tab[aria-selected="true"]');
  if (!ink || !b) return;
  ink.style.width = b.offsetWidth - 16 + "px";
  ink.style.transform = `translateX(${b.offsetLeft + 8}px)`;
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
  if (!on) { clearInterval(S.playing); S.playing = null; }
  else if (!S.playing) S.playing = setInterval(() => setTime((S.k + 1) % S.meta.times.length, false), 350);
  $("playBtn").setAttribute("aria-pressed", on);
  $("playBtn").setAttribute("aria-label", on ? "Pause timeline" : "Play timeline");
}

document.querySelector(".tabs").addEventListener("click", (e) => { const b = e.target.closest(".tab"); if (b) showTab(b.dataset.tab); });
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
addEventListener("resize", moveInk);
document.fonts?.ready.then(moveInk);
// the time bar's height keeps the map credits clear of it
new ResizeObserver(([e]) => document.querySelector(".mapwrap").style.setProperty("--bar-h", e.contentRect.height + "px")).observe(document.querySelector(".mapbar"));

// every press answers: a soft ripple from the pointer, on buttons, tabs and toggles
document.addEventListener("pointerdown", (e) => {
  const b = e.target.closest(".btn:not(.btn--link), .tab, .seg__btn");
  if (!b || b.disabled || REDUCED) return;
  const r = b.getBoundingClientRect(), d = Math.max(r.width, r.height) * 2;
  const w = document.createElement("span");
  w.className = "ripple";
  Object.assign(w.style, { width: d + "px", height: d + "px", left: e.clientX - r.left - d / 2 + "px", top: e.clientY - r.top - d / 2 + "px" });
  b.appendChild(w);
  setTimeout(() => w.remove(), 650);
});
$("slider").addEventListener("input", (e) => { togglePlay(false); setTime(+e.target.value, true); });
$("playBtn").addEventListener("click", () => togglePlay());
$("planBtn").addEventListener("click", runPlan);
[["kInput", "kVal", 0], ["vInput", "vVal", 1], ["pInput", "pVal", 1]].forEach(([i, o, d]) =>
  $(i).addEventListener("input", (e) => ($(o).textContent = (+e.target.value).toFixed(d))));

// One delegated handler for every button rendered into the panels
$("panel").addEventListener("click", (e) => {
  const b = e.target.closest("[data-action]");
  if (!b) return;
  const a = b.dataset.action;
  if (a === "zoom") zoomTo(+b.dataset.lat, +b.dataset.lon, +b.dataset.cell);
  else if (a === "adv") copyAdv(b.dataset.id, b.dataset.lang, b);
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
  const b = $("refreshBtn"); b.disabled = true; b.textContent = "Refreshing, about 2 min…";
  try { await api("/api/refresh", { method: "POST" }); location.reload(); }
  catch (e) { b.textContent = "Refresh failed: using cached data"; b.disabled = false; }
});

init().catch((e) => {
  document.body.insertAdjacentHTML("afterbegin",
    `<div class="banner" role="alert">The data didn’t load from the server (${esc(e.message)}). Start it with run.ps1, then reload this page.</div>`);
});
