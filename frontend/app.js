/* AeroTwin AI front end: vanilla JS + Leaflet + Chart.js */
const S = { layer: "pm", k: 0, cell: null, rects: [], planRatio: null, planLayer: null, chart: null };
const $ = (id) => document.getElementById(id);
const api = (p, opt) => fetch(p, opt).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); });

// CPCB PM2.5 breakpoints as colour anchors (continuous ramp inside each band)
const PM_STOPS = [[0, [26, 152, 80]], [15, [102, 189, 99]], [30, [217, 239, 139]], [45, [254, 224, 139]],
                  [60, [253, 174, 97]], [90, [244, 109, 67]], [120, [215, 48, 39]], [250, [127, 0, 0]]];
const UNC_STOPS = [[0, [240, 236, 248]], [0.08, [196, 178, 224]], [0.16, [130, 92, 182]], [0.25, [63, 29, 110]]];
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
const fmt = (v, d = 0) => (v == null ? "–" : Number(v).toFixed(d));
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

async function init() {
  if (typeof L === "undefined") {
    $("map").innerHTML = "<p style='padding:16px'>Map library could not load (offline?). Data panels still work.</p>";
  }
  const [meta, grid, frames, stations] = await Promise.all([
    api("/api/meta"), api("/api/grid"), api("/api/frames"), api("/api/stations")]);
  Object.assign(S, { meta, grid, frames, stations, k: meta.k0 });
  const sim = meta.data_mode === "simulated";
  $("modeBadge").textContent = sim ? "Stations: SIMULATED" : "Stations: MEASURED";
  $("modeBadge").classList.toggle("sim", sim);
  $("simBanner").hidden = !sim;
  $("issueTime").textContent = "Issued " + meta.times[meta.k0].ist;
  $("slider").max = meta.times.length - 1;
  $("slider").value = meta.k0;
  if (typeof L !== "undefined") buildMap();
  render();
  cityStats();
  loadAlerts(); loadHotspots(); loadModel();
}

function buildMap() {
  const { bbox } = S.meta;
  const map = (S.map = L.map("map", { preferCanvas: true, zoomControl: true })
    .fitBounds([[bbox[0], bbox[1]], [bbox[2], bbox[3]]]));
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: "© OpenStreetMap contributors", maxZoom: 18, className: "basemap" }).addTo(map);
  const { dlat, dlon } = S.meta;
  S.grid.lat.forEach((la, i) => {
    const lo = S.grid.lon[i];
    const r = L.rectangle([[la - dlat / 2, lo - dlon / 2], [la + dlat / 2, lo + dlon / 2]],
      { weight: 0, fillOpacity: 0.6 }).addTo(map);
    r.on("click", () => selectCell(i));
    S.rects.push(r);
  });
  S.highlight = L.rectangle([[0, 0], [0, 0]], { color: "#111", weight: 2, fill: false }).addTo(map);
  S.stations.forEach((s) => {
    L.circleMarker([s.lat, s.lon], { radius: 6, color: "#111", weight: 2, fillColor: "#fff", fillOpacity: 1 })
      .bindTooltip(`<b>${esc(s.name)}</b><br>${fmt(s.latest)} µg/m³ · ${s.data_type.toUpperCase()}`)
      .addTo(map);
  });
}

function render() {
  const k = S.k, f = S.frames, t = S.meta.times[k];
  const lab = t.kind === "forecast" ? `Forecast +${t.offset_h} h` : t.offset_h === 0 ? "Now (estimate)" : `Estimate ${t.offset_h} h`;
  $("timeLabel").innerHTML = `<span class="kind">${lab}</span> · ${t.ist}`;
  if (S.rects.length) {
    S.rects.forEach((r, i) => {
      const sd = f.sd[k][i], ev = f.evid[k][i];
      if (S.layer === "pm") {
        const op = ev >= 0.6 ? 0.8 : ev >= 0.25 ? 0.6 : 0.38; // faded = little local evidence
        r.setStyle({ fillColor: ramp(PM_STOPS, f.med[k][i]), fillOpacity: op });
      } else {
        const v = S.planRatio ? f.sd[S.meta.k0][i] * S.planRatio[i] : sd;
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
    ? `<b>PM2.5 µg/m³</b><div class="ramp" style="background:linear-gradient(90deg,${grad})"></div>
       <div class="ticks"><span>0</span><span>60</span><span>120</span><span>250</span></div>
       <div class="muted" style="margin-top:6px">Faded = little local evidence (no station nearby). Dots = stations. 60 = India 24-h standard.</div>`
    : `<b>Uncertainty (log SD)</b><div class="ramp" style="background:linear-gradient(90deg,${grad})"></div>
       <div class="ticks"><span>sure</span><span>±15%</span><span>±30%</span><span>±50%</span></div>
       ${S.planRatio ? '<div class="muted" style="margin-top:6px"><b>After planned sensors</b> (nowcast)</div>' : ""}`;
}

async function selectCell(i, keepTab) {
  S.cell = i;
  if (S.highlight) {
    const { dlat, dlon } = S.meta, la = S.grid.lat[i], lo = S.grid.lon[i];
    S.highlight.setBounds([[la - dlat / 2, lo - dlon / 2], [la + dlat / 2, lo + dlon / 2]]);
  }
  if (!keepTab) showTab("cell");
  const c = await api(`/api/cell/${i}?k=${S.k}`);
  const d = c.drivers, tot = Math.max(1, d.regional_background + Math.max(0, d.station_calibration) + Math.max(0, d.road_proximity) + Math.max(0, d.local_unexplained));
  const seg = (v, col) => `<span style="width:${(Math.max(0, v) / tot) * 100}%;background:${col}"></span>`;
  const kindLabel = c.kind === "forecast" ? "Forecast" : "Estimate (no sensor here)";
  $("cellEmpty").hidden = true;
  $("cellBody").hidden = false;
  $("cellBody").innerHTML = `
    <div class="row muted">${kindLabel} · ${S.meta.times[c.k].ist}</div>
    <div class="big">${fmt(c.pm25)} <span class="unit">µg/m³ PM2.5</span></div>
    <div>90% range <b>${fmt(c.lo)}–${fmt(c.hi)}</b> · <span class="pill ${c.confidence}">${c.confidence} local evidence (${c.local_evidence_pct}%)</span></div>
    <p class="muted" style="margin-top:6px">Indicative PM2.5 sub-index ${c.subindex_hourly_indicative} (${c.category}).
      Official AQI uses 24-h averages of several pollutants. Nearest station ${c.nearest_station_km} km.</p>
    <h4>What drives this estimate (indicators, not confirmed sources)</h4>
    <div class="drivers">${seg(d.regional_background, "#9aa5b1")}${seg(d.station_calibration, "#6b8fb3")}${seg(d.road_proximity, "#e0893a")}${seg(d.local_unexplained, "#8e6bbf")}</div>
    <div class="dlegend">
      <span><i class="dot" style="background:#9aa5b1"></i>Regional background ${fmt(d.regional_background, 1)}</span>
      <span><i class="dot" style="background:#6b8fb3"></i>Station calibration ${fmt(d.station_calibration, 1)}</span>
      <span><i class="dot" style="background:#e0893a"></i>Road proximity ${fmt(d.road_proximity, 1)}</span>
      <span><i class="dot" style="background:#8e6bbf"></i>Local / unexplained ${fmt(d.local_unexplained, 1)}</span>
    </div>
    <h4>72-hour timeline</h4>
    <div class="chartbox"><canvas id="cellChart"></canvas></div>
    <h4>Sensitive sites in this square (${c.facility_count})</h4>
    <div>${c.facilities.map((f) => `<span class="pill kind">${esc(f.kind)}</span> ${esc(f.name)}`).join("<br>") || '<span class="muted">None mapped in OSM</span>'}</div>`;
  drawCellChart(c);
}

function drawCellChart(c) {
  if (typeof Chart === "undefined") return;
  const labels = S.meta.times.map((t) => (t.offset_h % 12 === 0 ? (t.offset_h > 0 ? "+" : "") + t.offset_h + "h" : ""));
  const thr = S.meta.threshold, now = S.meta.k0, cur = S.k;
  const vline = { id: "vline", afterDraw(ch) {
    const x = ch.scales.x, y = ch.scales.y, ctx = ch.ctx;
    [[now, "#111", "now"], [cur, "#0f766e", ""]].forEach(([i, col, txt]) => {
      const px = x.getPixelForValue(i); ctx.save(); ctx.strokeStyle = col; ctx.setLineDash(i === now ? [4, 3] : []);
      ctx.beginPath(); ctx.moveTo(px, y.top); ctx.lineTo(px, y.bottom); ctx.stroke();
      if (txt) { ctx.fillStyle = col; ctx.font = "11px system-ui"; ctx.fillText(txt, px + 3, y.top + 10); }
      ctx.restore(); });
  } };
  if (S.chart) S.chart.destroy();
  S.chart = new Chart($("cellChart"), {
    type: "line",
    data: { labels, datasets: [
      { data: c.series.lo, borderWidth: 0, pointRadius: 0, fill: false },
      { data: c.series.hi, borderWidth: 0, pointRadius: 0, fill: "-1", backgroundColor: "rgba(15,118,110,.15)", label: "90% range" },
      { data: c.series.med, borderColor: "#0f766e", borderWidth: 2, pointRadius: 0, label: "Median" },
      { data: labels.map(() => thr), borderColor: "#b42318", borderDash: [5, 4], borderWidth: 1, pointRadius: 0, label: "NAAQS 24-h (60)" },
    ] },
    options: { animation: false, maintainAspectRatio: false, plugins: { legend: { display: false },
      tooltip: { callbacks: { title: (it) => S.meta.times[it[0].dataIndex].ist } } },
      scales: { x: { ticks: { autoSkip: false, maxRotation: 0 } }, y: { beginAtZero: true, title: { display: true, text: "µg/m³" } } } },
    plugins: [vline],
  });
}

function cityStats() {
  const k = S.meta.k0, med = S.frames.med[k], ev = S.frames.evid[k];
  const low = ev.filter((v) => v < 0.25).length, n = med.length;
  const fut = S.frames.med.slice(k + 1);
  const peak = Math.max(...fut.map((r) => Math.max(...r)));
  $("cityStats").innerHTML = `
    <div class="stat"><b>${n}</b>1 km squares estimated</div>
    <div class="stat"><b>${S.meta.n_stations}</b>stations observed</div>
    <div class="stat"><b>${Math.round((low / n) * 100)}%</b>of the city is a blind spot (little or no nearby station evidence)</div>
    <div class="stat"><b>${fmt(peak)}</b>µg/m³ highest forecast in next 48 h</div>
    <div class="stat"><b>${S.meta.n_facilities}</b>schools and health sites mapped (OSM)</div>
    <div class="stat"><b>${fmt(S.meta.weather_now.wind_ms, 1)} m/s</b>wind from ${fmt(S.meta.weather_now.wind_from_deg)}°</div>`;
}

async function loadAlerts(filter = "ALL") {
  const a = S.alertsData || (S.alertsData = await api("/api/alerts?limit=80"));
  const list = a.alerts.filter((x) => filter === "ALL" || x.tier === filter);
  $("tab-alerts").innerHTML = `
    <h3>48-hour early warnings for schools and hospitals</h3>
    ${a.episode ? `<div class="episode"><b>City-wide episode</b> from ${a.episode.start} to ${a.episode.end}
      (up to ${a.episode.peak_fraction_pct}% of the city above ${S.meta.threshold} µg/m³). ${esc(a.episode.message)}</div>` : ""}
    <p class="muted"><b>${a.counts.WARNING}</b> locations get a <b>warning</b> (likely above ${S.meta.threshold} µg/m³) and
      <b>${a.counts.VERIFY}</b> get a <b>verify</b> request (only possible, because evidence is weak), covering ${a.counts.facilities_covered} sites.
      Showing the top ${a.alerts.length} by risk to vulnerable people.</p>
    <div class="filters">${["ALL", "WARNING", "VERIFY"].map((f) =>
      `<button class="btn ${f === filter ? "" : "ghost"} small" onclick="loadAlerts('${f}')">${f === "ALL" ? "All" : f[0] + f.slice(1).toLowerCase()}</button>`).join("")}</div>
    ${list.map((x) => `
      <div class="card ${x.tier}">
        <div class="row"><span class="pill ${x.tier}">${x.tier}</span><span class="muted">in ${x.lead_h} h · ${x.hours} h long</span></div>
        <div class="facs"><b>${x.facilities.slice(0, 3).map((f) => esc(f.name)).join(", ")}</b>
          ${x.facility_count > 3 ? `<span class="muted">+${x.facility_count - 3} more</span>` : ""}</div>
        <div>${x.start} → ${x.end}</div>
        <div>Peak <b>${fmt(x.peak)}</b> µg/m³ (90%: ${fmt(x.peak_lo)}–${fmt(x.peak_hi)}) · <span class="pill ${x.confidence}">${x.confidence} local evidence</span></div>
        <div class="row">
          <button class="btn link" onclick="zoomTo(${x.lat},${x.lon},${x.cell})">Show on map</button>
          <button class="btn link" onclick="copyAdv('${x.id}','en')">Copy advisory (EN)</button>
          <button class="btn link" onclick="copyAdv('${x.id}','kn')">ಕನ್ನಡ</button>
        </div>
        <div class="adv" id="adv-${x.id}" hidden></div>
      </div>`).join("")}`;
}

function copyAdv(id, lang) {
  const x = S.alertsData.alerts.find((a) => a.id === id);
  const txt = x.advisory[lang];
  const box = $("adv-" + id);
  box.hidden = false;
  box.textContent = txt + (lang === "kn" ? "\n" + x.advisory.kn_note : "");
  navigator.clipboard && navigator.clipboard.writeText(txt).catch(() => {});
}

function zoomTo(lat, lon, cell) {
  if (S.map) S.map.setView([lat, lon], 14);
  selectCell(cell);
}

async function loadHotspots() {
  const h = await api("/api/hotspots");
  $("tab-hot").innerHTML = `
    <h3>Hotspots right now</h3>
    <p class="muted">Highest estimated PM2.5 (spatially de-duplicated). Drivers are indicators for inspection, not proven sources.</p>
    ${h.map((x, i) => `<div class="card">
      <div class="row"><b>#${i + 1} · ${fmt(x.pm25)} µg/m³</b><span class="pill ${x.confidence}">${x.confidence}</span></div>
      <div class="muted">90%: ${fmt(x.lo)}–${fmt(x.hi)} · road index ${x.road_index} · ${x.facilities} sensitive sites · station ${x.nearest_station_km} km</div>
      <div>Road share ${fmt(x.drivers.road_proximity, 1)} · local ${fmt(x.drivers.local_unexplained, 1)} µg/m³</div>
      <div class="row"><span>Suggested: <b>${esc(x.suggested_action)}</b></span>
        <button class="btn link" onclick="zoomTo(${x.lat},${x.lon},${x.cell})">Show</button></div></div>`).join("")}`;
}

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
        .bindTooltip("Naive pick: highest pollution").addTo(S.planLayer));
    }
    setLayer("unc");
    const better = p.naive_reduction_pct > 0 ? (p.ewu_reduction_pct / p.naive_reduction_pct).toFixed(1) : "∞";
    $("planOut").innerHTML = `
      <div class="compare">
        <div class="stat win"><b>${p.ewu_reduction_pct}%</b>blind-spot risk removed by AeroTwin plan</div>
        <div class="stat"><b>${p.naive_reduction_pct}%</b>by naive "most polluted cells" plan (× on map)</div>
      </div>
      <p><b>${better}×</b> more useful information for the same ${p.K} sensors. Assumed cost ₹${p.cost_inr.toLocaleString("en-IN")}
        (₹${p.unit_cost_assumption_inr.toLocaleString("en-IN")} per node, editable assumption).</p>
      <p class="muted">The map now shows uncertainty <b>after</b> deployment. Compare with the Uncertainty layer before planning.</p>
      ${p.sites.map((s) => `<div class="card"><div class="row"><b>Site ${s.rank}</b><span class="pill high">−${s.gain_pct}%</span></div>
        <div>${esc(s.reason)}</div><div class="row"><span class="muted">${esc(s.status)}</span>
        <button class="btn link" onclick="zoomTo(${s.lat},${s.lon},${s.cell})">Show</button></div></div>`).join("")}
      <button class="btn ghost small" onclick="clearPlan()">Clear plan</button>
      <p class="muted" style="margin-top:8px">Method: ${esc(p.method)}.</p>`;
  } catch (e) {
    $("planOut").innerHTML = `<p class="muted">Couldn't run the planner (${esc(e.message)}). Check the server is running and try again.</p>`;
  } finally { btn.disabled = false; btn.textContent = "Plan sensor sites"; }
}

function clearPlan() {
  S.planRatio = null;
  if (S.planLayer) S.planLayer.remove();
  $("planOut").innerHTML = "";
  render();
}

async function loadModel() {
  const v = await api("/api/validation"), m = S.meta;
  const models = Object.entries(v.loso.models);
  const best = Math.min(...models.map(([, s]) => s.mae));
  const bt = v.backtest;
  const rec = v.simulation_recovery;
  $("tab-model").innerHTML = `
    <h3>Model card</h3>
    <p class="muted">Every number on this page is computed live from the data below. Station data: <b>${m.data_mode}</b>.</p>
    <h4>Data sources</h4>
    <table><tr><th>Source</th><th>Status</th></tr>
      ${Object.values(m.provenance).map((p) => `<tr><td>${esc(p.source)}</td><td>${esc(p.status)}<br><span class="muted">${esc(p.retrieved_at)}</span></td></tr>`).join("")}
      <tr><td>Stations: ${esc(m.providers.join(", "))}</td><td>${m.data_mode}</td></tr></table>
    <h4>Spatial accuracy: hide a station, predict it</h4>
    <table><tr><th>Model</th><th>MAE</th><th>RMSE</th><th>Bias</th></tr>
      ${models.map(([n, s]) => `<tr><td>${esc(n)}</td><td class="${s.mae === best ? "best" : ""}">${s.mae}</td><td>${s.rmse}</td><td>${s.bias}</td></tr>`).join("")}</table>
    <p class="muted">${v.loso.n_predictions} held-out predictions (µg/m³). 90% intervals contained the truth
      <b>${v.loso.interval_coverage_90}%</b> of the time (target 90%).</p>
    <h4>Forecast accuracy by lead time (backtest)</h4>
    <div class="chartbox"><canvas id="btChart"></canvas></div>
    <table><tr><th>Lead</th><th>AeroTwin</th><th>Persistence</th><th>Raw CAMS</th></tr>
      ${bt.map((r) => `<tr><td>${r.horizon}</td><td class="best">${fmt(r.aerotwin_mae, 1)}</td><td>${fmt(r.persistence_mae, 1)}</td><td>${fmt(r.cams_mae, 1)}</td></tr>`).join("")}</table>
    <h4>Fitted model</h4>
    <table>
      <tr><td>Kernel</td><td>${esc(v.gp.kernel)}</td></tr>
      <tr><td>Length scale</td><td>${v.gp.length_scale_km} km (along-wind ×${v.gp.along_wind_stretch})</td></tr>
      <tr><td>Road effect b1</td><td>${m.model.road_effect_b1}${rec ? ` <span class="muted">(simulation truth ${rec.road_effect_true})</span>` : ""}</td></tr>
      <tr><td>Local memory τ</td><td>${v.tau_h} h</td></tr>
      <tr><td>Forecast spread</td><td>${esc(m.model.forecast_sd_source)}</td></tr>
      <tr><td>Selection</td><td>${esc(v.gp.selected_by)}</td></tr></table>
    <h4>Limitations</h4>
    <ul class="lim">
      <li>CAMS is ~45 km resolution; local detail comes from stations and road density. The 1 km grid is display resolution, not validated accuracy.</li>
      <li>Road density is an emissions proxy, not measured traffic. Drivers are indicators for inspection.</li>
      <li>Sub-index uses PM2.5 only; official Indian AQI needs ≥3 pollutants and CPCB completeness rules.</li>
      <li>${m.data_mode === "simulated" ? "Station data are simulated: set OPENAQ_API_KEY to run on real CPCB data." : "Validated over a few days only; seasonal validation is still needed."}</li>
      <li>Sensor sites are candidates: they still need a field check (power, security, siting rules).</li>
    </ul>`;
  if (typeof Chart !== "undefined") {
    new Chart($("btChart"), { type: "bar",
      data: { labels: bt.map((r) => r.horizon), datasets: [
        { label: "AeroTwin", data: bt.map((r) => r.aerotwin_mae), backgroundColor: "#0f766e" },
        { label: "Persistence", data: bt.map((r) => r.persistence_mae), backgroundColor: "#9aa5b1" },
        { label: "Raw CAMS", data: bt.map((r) => r.cams_mae), backgroundColor: "#d6a15a" }] },
      options: { animation: false, maintainAspectRatio: false, scales: { y: { title: { display: true, text: "MAE µg/m³" } } } } });
  }
}

function showTab(name) {
  document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  document.querySelectorAll(".tabbody").forEach((d) => (d.hidden = d.id !== "tab-" + name));
}
function setLayer(l) {
  S.layer = l;
  document.querySelectorAll(".segbtn").forEach((b) => b.classList.toggle("active", b.dataset.layer === l));
  render();
}

document.querySelectorAll(".tab").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));
document.querySelectorAll(".segbtn").forEach((b) => b.addEventListener("click", () => setLayer(b.dataset.layer)));
$("slider").addEventListener("input", (e) => { S.k = +e.target.value; render(); });
$("planBtn").addEventListener("click", runPlan);
[["kInput", "kVal", 0], ["vInput", "vVal", 1], ["pInput", "pVal", 1]].forEach(([i, o, d]) =>
  $(i).addEventListener("input", (e) => ($(o).textContent = (+e.target.value).toFixed(d))));
let timer = null;
$("playBtn").addEventListener("click", () => {
  if (timer) { clearInterval(timer); timer = null; $("playBtn").textContent = "▶"; return; }
  $("playBtn").textContent = "❚❚";
  timer = setInterval(() => { S.k = (S.k + 1) % S.meta.times.length; $("slider").value = S.k; render(); }, 350);
});
$("refreshBtn").addEventListener("click", async () => {
  const b = $("refreshBtn"); b.disabled = true; b.textContent = "Refreshing (≈2 min)…";
  try { await api("/api/refresh", { method: "POST" }); location.reload(); }
  catch (e) { b.textContent = "Refresh failed: using cached data"; }
  finally { b.disabled = false; }
});
init().catch((e) => { document.body.insertAdjacentHTML("afterbegin", `<div class="banner">Couldn't load data from the server (${esc(e.message)}). Start it with run.ps1 and reload.</div>`); });
