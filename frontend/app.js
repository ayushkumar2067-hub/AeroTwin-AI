/* AeroTwin AI live map: vanilla JS + Leaflet + Chart.js */
const S = { layer: "pm", k: 0, cell: null, rects: [], planRatio: null, planLayer: null, chart: null, playing: null };
const $ = (id) => document.getElementById(id);
const api = (p, opt) => fetch(p, opt).then((r) => { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); });
const fmt = (v, d = 0) => (v == null ? "–" : Number(v).toFixed(d));
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const INK = "#232323", GREEN = "#0b5e3c", RED = "#b42318";

// CPCB PM2.5 breakpoints as colour anchors (continuous ramp inside each band)
const PM_STOPS = [[0, [26, 152, 80]], [15, [102, 189, 99]], [30, [217, 239, 139]], [45, [254, 224, 139]],
                  [60, [253, 174, 97]], [90, [244, 109, 67]], [120, [215, 48, 39]], [250, [127, 0, 0]]];
// Uncertainty: a single-hue slate-blue ramp (log SD), light = sure, dark = unsure
const UNC_STOPS = [[0, [241, 245, 249]], [0.08, [176, 196, 222]], [0.16, [76, 114, 163]], [0.25, [22, 45, 84]]];
const DRIVER = { regional: "#b8bfc7", station: "#4c72a3", road: "#e0893a", local: "#2f8f83" };

function ramp(stops, v) {
  if (v <= stops[0][0]) return `rgb(${stops[0][1]})`;
  for (let i = 1; i < stops.length; i++) {
    if (v <= stops[i][0]) {
      const [a, ca] = stops[i - 1], [b, cb] = stops[i], t = (v - a) / (b - a);
      return `rgb(${ca.map((c, j) => Math.round(c + t * (cb[j] - c))).join(",")})`;
    }
  }
  return `rgb(${stops[stops.length - 1][1]})`;
}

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
  if (typeof L === "undefined") {
    $("map").innerHTML = "<p style='padding:16px'>The map library could not load (are you offline?). The side panels still work.</p>";
  }
  const [meta, grid, frames, stations] = await Promise.all([
    api("/api/meta"), api("/api/grid"), api("/api/frames"), api("/api/stations")]);
  const ncols = new Set(grid.lon).size;
  Object.assign(S, { meta, grid, frames, stations, ncols, k: meta.k0 });
  const sim = meta.data_mode === "simulated";
  $("modeBadge").textContent = sim ? "Stations: simulated" : "Stations: measured";
  $("modeBadge").classList.toggle("sim", sim);
  $("simBanner").hidden = !sim;
  $("issueTime").textContent = "Issued " + meta.times[meta.k0].ist;
  $("slider").max = meta.times.length - 1;

  const u = readUrl();
  if (u.k != null && u.k >= 0 && u.k < meta.times.length) S.k = u.k;
  $("slider").value = S.k;
  if (typeof L !== "undefined") buildMap();
  render();
  cityStats();
  showTab(u.tab || "cell", false);
  if (u.cell != null && u.cell >= 0 && u.cell < grid.lat.length) selectCell(u.cell, true);
  loadAlerts(); loadHotspots(); loadModel();
}

function buildMap() {
  const { bbox, dlat, dlon } = S.meta;
  const map = (S.map = L.map("map", { preferCanvas: true, zoomControl: true, keyboard: false, zoomSnap: 0.25 })
    .fitBounds([[bbox[0], bbox[1]], [bbox[2], bbox[3]]], { padding: [12, 12] }));
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: "© OpenStreetMap contributors", maxZoom: 18, className: "basemap" }).addTo(map);
  S.grid.lat.forEach((la, i) => {
    const lo = S.grid.lon[i];
    const r = L.rectangle([[la - dlat / 2, lo - dlon / 2], [la + dlat / 2, lo + dlon / 2]],
      { weight: 0, fillOpacity: 0.6 }).addTo(map);
    r.on("click", () => selectCell(i));
    S.rects.push(r);
  });
  S.highlight = L.rectangle([[0, 0], [0, 0]], { color: INK, weight: 2.5, fill: false, interactive: false }).addTo(map);
  S.stations.forEach((s) => {
    L.circleMarker([s.lat, s.lon], { radius: 6, color: INK, weight: 2, fillColor: "#fff", fillOpacity: 1 })
      .bindTooltip(`<b>${esc(s.name)}</b><br>${fmt(s.latest)} µg/m³ · ${s.data_type === "simulated" ? "Simulated" : "Measured"}`)
      .addTo(map);
  });
}

function timeText(t) {
  return t.kind === "forecast" ? `Forecast +${t.offset_h} h` : t.offset_h === 0 ? "Now (estimate)" : `Estimate ${t.offset_h} h`;
}

function render() {
  const k = S.k, f = S.frames, t = S.meta.times[k];
  $("timeLabel").innerHTML = `<b>${timeText(t)}</b> · ${t.ist}`;
  if (S.rects.length) {
    S.rects.forEach((r, i) => {
      if (S.layer === "pm") {
        const ev = f.evid[k][i];
        const op = ev >= 0.6 ? 0.8 : ev >= 0.25 ? 0.6 : 0.38; // faded = little local evidence
        r.setStyle({ fillColor: ramp(PM_STOPS, f.med[k][i]), fillOpacity: op });
      } else {
        const v = S.planRatio ? f.sd[S.meta.k0][i] * S.planRatio[i] : f.sd[k][i];
        r.setStyle({ fillColor: ramp(UNC_STOPS, v), fillOpacity: 0.75 });
      }
    });
  }
  legend();
  if (S.cell != null) selectCell(S.cell, true);
}

function legend() {
  const pm = S.layer === "pm";
  const stops = pm ? PM_STOPS : UNC_STOPS;
  const max = stops[stops.length - 1][0];
  const grad = stops.map(([v, c]) => `rgb(${c}) ${(v / max) * 100}%`).join(",");
  $("legend").innerHTML = pm
    ? `<b>PM2.5, µg/m³</b><div class="ramp" style="background:linear-gradient(90deg,${grad})"></div>
       <div class="ticks"><span>0</span><span>60</span><span>120</span><span>250</span></div>
       <p>Faded squares have little station evidence. Dots are stations. 60 is India’s 24-hour standard.</p>`
    : `<b>Uncertainty (log SD)</b><div class="ramp" style="background:linear-gradient(90deg,${grad})"></div>
       <div class="ticks"><span>Sure</span><span>±15%</span><span>±30%</span><span>±50%</span></div>
       ${S.planRatio ? "<p><b>After the planned sensors</b> (nowcast)</p>" : "<p>Dark squares are where the model knows least.</p>"}`;
}

async function selectCell(i, keepTab) {
  S.cell = i;
  if (S.highlight) {
    const { dlat, dlon } = S.meta, la = S.grid.lat[i], lo = S.grid.lon[i];
    S.highlight.setBounds([[la - dlat / 2, lo - dlon / 2], [la + dlat / 2, lo + dlon / 2]]);
  }
  if (!keepTab) showTab("cell");
  writeUrl();
  const c = await api(`/api/cell/${i}?k=${S.k}`);
  if (S.cell !== i) return; // a newer selection won
  const d = c.drivers;
  const pos = (v) => Math.max(0, v);
  const tot = Math.max(1, d.regional_background + pos(d.station_calibration) + pos(d.road_proximity) + pos(d.local_unexplained));
  const seg = (v, col) => `<span style="width:${(pos(v) / tot) * 100}%;background:${col}"></span>`;
  const kindLabel = c.kind === "forecast" ? "Forecast" : "Estimate, no sensor here";
  $("cellEmpty").hidden = true;
  $("cellBody").hidden = false;
  $("cellBody").innerHTML = `
    <p class="kicker">${kindLabel} · ${S.meta.times[c.k].ist}</p>
    <h2 class="big">${fmt(c.pm25)} <span class="unit">µg/m³ PM2.5</span></h2>
    <div class="range">90% range <b class="num">${fmt(c.lo)}–${fmt(c.hi)}</b>
      <span class="pill ${c.confidence}">${c.confidence[0].toUpperCase() + c.confidence.slice(1)} local evidence · ${c.local_evidence_pct}%</span></div>
    <p class="muted" style="margin-top:8px">Indicative PM2.5 sub-index ${c.subindex_hourly_indicative} (${esc(c.category)}).
      The official AQI uses 24-hour averages of several pollutants. Nearest station ${c.nearest_station_km} km.</p>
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
  if (S.map) S.map.setView([lat, lon], 14);
  selectCell(cell);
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
    if (S.map) {
      if (S.planLayer) S.planLayer.remove();
      S.planLayer = L.layerGroup().addTo(S.map);
      p.sites.forEach((s) => L.marker([s.lat, s.lon], { icon: L.divIcon({ className: "", html: `<div class="site-icon">${s.rank}</div>`, iconSize: [26, 26] }) })
        .bindTooltip(esc(s.reason)).addTo(S.planLayer));
      p.naive_sites.forEach((s) => L.marker([s.lat, s.lon], { icon: L.divIcon({ className: "", html: '<div class="naive-icon">×</div>', iconSize: [18, 18] }) })
        .bindTooltip("Naive pick: most polluted square").addTo(S.planLayer));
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
  } catch (e) {
    $("planOut").innerHTML = `<p class="muted">The planner didn’t run (${esc(e.message)}). Check that the server is running, then try again.</p>`;
  } finally { btn.disabled = false; btn.textContent = "Plan sensor sites"; }
}

function clearPlan() {
  S.planRatio = null;
  if (S.planLayer) S.planLayer.remove();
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
  document.querySelectorAll(".tabbody").forEach((d) => (d.hidden = d.id !== "tab-" + name));
  if (S.meta) writeUrl();
}
function setLayer(l) {
  S.layer = l;
  document.querySelectorAll(".seg__btn").forEach((b) => {
    const on = b.dataset.layer === l;
    b.classList.toggle("is-on", on); b.setAttribute("aria-checked", on);
  });
  render();
}
function setTime(k, announce) {
  S.k = k; $("slider").value = k; render(); writeUrl();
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
document.querySelectorAll(".seg__btn").forEach((b) => b.addEventListener("click", () => setLayer(b.dataset.layer)));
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
  selectCell(nx, true);
  S.map?.panInside([S.grid.lat[nx], S.grid.lon[nx]], { padding: [60, 60] });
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
