# AeroTwin AI

**Hyperlocal air quality for Bengaluru: estimate every 1 km square, forecast 48 hours, show how
sure we are, warn schools and hospitals, and tell the city where its next sensors should go.**

CODE4CLIMATE 24-hour hackathon · Problem Statement 08 (Hyperlocal Air Quality Monitoring,
Prediction and Early Warning).

- Design review of the original blueprint and what changed: [docs/DESIGN_REVIEW.md](docs/DESIGN_REVIEW.md)
- Pitch, demo script and judge Q&A: [docs/PITCH.md](docs/PITCH.md)
- Revised blueprint (Word): [docs/AeroTwin_AI_Blueprint_v2.docx](docs/AeroTwin_AI_Blueprint_v2.docx)

## Run it

Windows PowerShell, from this folder:

```powershell
.\run.ps1
```

Then open http://127.0.0.1:8000 for the overview page, or http://127.0.0.1:8000/app.html for the live map. The first run creates `.venv` and installs `numpy`, `fastapi` and `uvicorn`.

It works **offline**: `data/demo/` holds a snapshot of every input, so the demo runs without Wi-Fi
(only the basemap tiles need internet). **Refresh data** in the app re-downloads live CAMS, weather and
OpenStreetMap data, which takes about 2 minutes because the public Overpass server is slow.

**Real station data:** get a free key at https://explore.openaq.org/register, then:

```powershell
$env:OPENAQ_API_KEY = "your-key"; .\run.ps1
```

Without a key, station readings are **simulated** on top of the real CAMS field and real road
density, and the app shows a banner saying so.

Tests (17, about 1 s):

```powershell
.\.venv\Scripts\python -m unittest discover -s tests -v
```

## What it does

| Screen | What you see |
|---|---|
| **Map + timeline** | PM2.5 for 702 one-km squares, from 24 h ago to 48 h ahead. Squares fade where there is little local evidence. |
| **Uncertainty layer** | Where the city is blind: 82% of squares have little or no nearby station evidence. |
| **Location** | Estimate, 90% range, indicative PM2.5 sub-index, what drives it (regional / calibration / roads / local), 72 h chart, schools and hospitals in the square. |
| **Warnings** | A city-wide episode bulletin, then one alert per location. **WARNING** = likely above 60 µg/m³ with evidence; **VERIFY** = only possible, so send a portable monitor first. Advisory text in English and Kannada, ready to copy. |
| **Sensor planner** | Choose K sensors. It picks the sites that remove the most exposure-weighted uncertainty, then shows the map after deployment and compares the result with the naive "most polluted cells" choice. |
| **Hotspots** | Highest-estimate squares with driver indicators and a suggested inspection action. |
| **Model card** | Data provenance, leave-one-station-out accuracy against baselines, interval coverage, forecast backtest by lead time, fitted parameters, limitations. |

## How it works

```
Open-Meteo CAMS (PM2.5, ~45 km) ─┐
Open-Meteo weather (wind) ───────┤
OSM roads → road density/km² ────┼─►  log PM2.5 = log CAMS + b0 + b1·road + δ(hour) + r(x,t)
OSM schools/hospitals/clinics ───┤        r(x,t): wind-anisotropic Gaussian-process kriging
Stations (OpenAQ v3 | simulated)─┘        forecast: r decays as exp(−h/τ); spread from backtest
                                          │
              ┌───────────────────────────┼───────────────────────────┐
         estimate + 90% band       early warnings (2 tiers)     sensor planner
                                                               (posterior-variance reduction)
```

| File | Role |
|---|---|
| `backend/sources.py` | API clients, caching, provenance, offline fallback |
| `backend/grid.py` | 1 km grid, road density, facility weights, CAMS interpolation |
| `backend/stations.py` | OpenAQ station histories, or a labelled simulation |
| `backend/spatial.py` | Matérn-3/2 GP kriging with wind anisotropy, marginal-likelihood fitting |
| `backend/engine.py` | Trend fit, residual decay τ, backtest, 72 nowcast/forecast frames |
| `backend/alerts.py` | CPCB PM2.5 sub-index, WARNING/VERIFY alerts, episode detection, hotspots |
| `backend/optimizer.py` | Greedy exposure-weighted variance-reduction sensor siting |
| `backend/validation.py` | Leave-one-station-out validation against IDW and raw CAMS |
| `backend/api.py` | FastAPI endpoints and static front end |
| `frontend/index.html` | Overview page (static HTML on the `assets/` design kit, no build step) |
| `frontend/app.html`, `app.js`, `app.css` | The live map: Leaflet + Chart.js, no build step; tab, square and hour are kept in the URL |

## Current results (offline snapshot, 16 Dec 2026, simulated stations)

| Check | AeroTwin | Baselines |
|---|---|---|
| Hide-a-station MAE (µg/m³) | **5.8** | IDW 6.7 · raw CAMS 8.3 |
| 90% interval coverage | **86.5%** | target 90% |
| Forecast MAE 1–6 h / 25–48 h | **4.3 / 6.5** | persistence 11.6 / 18.6 · CAMS 11.9 / 10.2 |
| Uncertainty removed by 3 sensors | **10.5%** | naive "most polluted" 2.0% (5×) |

These numbers come from **simulated** station data: they show the pipeline works, not real-world
accuracy. With `OPENAQ_API_KEY` set, the same code reports real numbers.

## Data and attribution

- Open-Meteo Air Quality API (Copernicus CAMS) and Forecast API: CC BY 4.0
- OpenStreetMap contributors via Overpass API: ODbL
- OpenAQ v3 (optional)
- CPCB PM2.5 sub-index breakpoints and the NAAQS 24-h standard (60 µg/m³)
- Station coordinates are **approximate** public locations of CPCB CAAQMS stations

## API

`GET /api/meta · /api/grid · /api/frames · /api/stations · /api/cell/{id}?k= · /api/alerts · /api/hotspots · /api/validation`
`POST /api/plan {k, vuln_emphasis, pollution_emphasis} · POST /api/refresh`
