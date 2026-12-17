# AeroTwin AI

**Hyperlocal air quality for Bengaluru: an estimate for every 1 km square, a 48-hour forecast, an honest
range on every number, early warnings for schools and hospitals, and a plan for where the city's next
sensors should go.**

Built for the **CODE4CLIMATE** 24-hour hackathon, Problem Statement 08: *Hyperlocal Air Quality
Monitoring, Prediction and Early Warning*.

![The live map in 3D: Bengaluru's 702 squares raised by forecast PM2.5, with one square's 72-hour forecast and its schools and clinics](frontend/img/live-map.webp)

---

## Contents

1. [The problem](#the-problem)
2. [The approach](#the-approach)
3. [What you can do with it](#what-you-can-do-with-it)
4. [System architecture](#system-architecture)
5. [The model](#the-model)
6. [Technology used](#technology-used)
7. [Results](#results)
8. [Run it](#run-it)
9. [Project layout](#project-layout)
10. [How much AI was used](#how-much-ai-was-used)
11. [Limitations and next steps](#limitations-and-next-steps)
12. [Data and attribution](#data-and-attribution)

---

## The problem

**PS 08: Hyperlocal Air Quality Monitoring, Prediction and Early Warning (Bengaluru).** The brief asks
for a system that:

- estimates air quality at a **neighbourhood scale**, not one number per city;
- **forecasts** it far enough ahead to act on;
- issues **early warnings** to the people most exposed; and
- is judged on being **innovative** and **feasible in real life**.

The difficulty is the data. Bengaluru has about **13 official CPCB monitoring stations** for some
**700 km²** of city. In four of every five 1 km squares, no station is close enough to check a
number. Regional models such as Copernicus CAMS cover the whole city, but at about **45 km**
resolution, so a busy junction and a park look the same.

A map that shows one confident colour per square in this situation is misleading. The question we
set ourselves was: **what can be said honestly about every square, how sure can we be, and what
should the city do about the squares we cannot see?**

## The approach

Our answer has five parts. Each runs on open data and in seconds on a laptop.

1. **Correct the regional forecast with local evidence.** Start from CAMS. Pull it toward the 13
   station readings. Add what makes a square different: road density from OpenStreetMap, and the
   hour of day.
2. **Attach a range to every square.** A wind-aware Gaussian process gives each square a 90%
   interval. A square far from any station gets a wide range, and the map fades it, so you see where
   the city is blind.
3. **Forecast 48 hours ahead.** The local correction fades over a fitted 15 hours, and the range
   widens with lead time by the amount a backtest measured.
4. **Warn with two tiers, not one.** Each alert carries the chance, from the forecast and its range,
   that PM2.5 goes above the 60 µg/m³ national 24-hour standard. **WARNING** means likely (50% or
   more); **VERIFY** means possible (5–50%), so send a portable monitor first. The city-wide episode
   uses the same rule, so a city bulletin and its local warnings always agree. Every alert names the
   schools and health sites in its square and comes with advisory text in English and Kannada.
5. **Tell the city where to put its next sensors.** A greedy planner picks the sites that remove
   the most *exposure-weighted* uncertainty. It removes about 5× more than the naive choice of
   "put sensors where pollution is highest".

The full design review, covering what we kept from the original blueprint, what we changed and why,
is in [docs/DESIGN_REVIEW.md](docs/DESIGN_REVIEW.md). The pitch and the demo script are in
[docs/PITCH.md](docs/PITCH.md).

## What you can do with it

| Screen | What you see |
|---|---|
| **Overview page** (`/`) | The story: the problem, the method as a sideways-scrolling reel of five steps, a pinned scroll film of Friday's forecast episode arriving hour by hour, the gap in station coverage, the sensor planner, questions. |
| **Live map, 3D** (`/app.html`) | All 702 squares as columns, each as tall as its PM2.5. The city "rises" on load. Scrub or play 72 hours (24 estimated, 48 forecast) on a timeline that charts the city mean and marks the episode. It opens on a **satellite** basemap; switch to the street map or a flat view at any time. Camera presets fly to the whole city, the forecast peak or the picked square; a demo mode orbits and plays. |
| **Uncertainty layer** | Column height becomes the width of the 90% range: the tallest columns are where the city is blind. |
| **How it works guide** (`/app.html#sim`) | A step-by-step tour that drives the map: the regional forecast alone, busy roads alone, the 13 station squares, how one simulated reading is built (a waterfall of its seven ingredients), what the model sees, and the marking: the hidden rules it recovered and a hide-a-station test you can run on any station. Opened from the "Simulated stations" chip. |
| **Find a place** | Search any school, hospital, clinic or station by name, or share your location, and the map flies to that square. |
| **City card** | The city mean, India's AQI (worst of six pollutants, CPCB method) with its main pollutant at the chosen hour, the wind at that hour, and a countdown to the next city-wide episode. |
| **Location panel** | The estimate, the AQI over the last 24 hours, the worst and cleanest hours ahead with advice for sensitive people, its 90% range, the CPCB AQI band, what drives it (regional, station calibration, roads, local), a 72-hour chart and the schools and clinics in the square. |
| **Warnings** | A city-wide episode bulletin, then one alert per place, in two tiers, with copy-ready advisories in English and Kannada. |
| **Sensor planner** | Shows how far every square is from a station, then picks where K new sensors help most. Pick a goal (balanced, children and patients, dirtiest air, biggest gaps) and a number with a live cost. The result: blind-spot risk removed, squares the map is unsure about before and after, schools and hospitals that gain a nearby sensor, a chart of risk removed for 1 to 15 sensors, map pins on masts that rise from their own square, a before/after histogram of uncertainty, a Before/After switch on the map, the comparison with the most-polluted-squares rule, and each site named after a nearby school or hospital. |
| **Hotspots** | The highest squares, with what drives them and a suggested inspection. |
| **Model card** | Data provenance, hold-out accuracy against two baselines, interval coverage, forecast error by lead time, fitted parameters, limitations. |

![The live map's 3D city at the Friday-morning forecast peak](frontend/img/city-3d.webp)

## The simulation, explained

Without an OpenAQ key, the 13 station readings are **simulated**. Everything else (CAMS, weather, roads,
schools and hospitals) is real. The simulation exists so the model can be marked against a known answer:

1. **Write the answer key first.** Hidden rules, fixed before the model runs: stations read 16% above
   CAMS, busy roads add up to 73%, a smooth random neighbourhood pattern about 6 km across, a rush-hour
   rhythm, slow weather swings, sensor noise and 3% missing hours (`backend/stations.py`, `SIM_TRUTH`).
2. **Make the readings.** At each of the 13 real CPCB station locations, every hour, start from the real
   CAMS value and apply those rules. `/api/simulation` returns each ingredient, so the app draws the
   recipe of any reading as a waterfall.
3. **Hide the key.** The model sees only CAMS, roads, wind and the 13 readings.
4. **Mark it.** Compare the rules it recovers with the key, and hide each station in turn, predict it from
   the other 12 and compare (leave-one-station-out).

The live map's **How it works** guide walks through these steps on the map. With a real key the same
checks run on measured readings, and the answer-key steps drop out of the guide.

## System architecture

```mermaid
flowchart LR
  subgraph Sources["Open data sources"]
    CAMS["Open-Meteo Air Quality<br/>Copernicus CAMS PM2.5, ~45 km"]
    WX["Open-Meteo Forecast<br/>wind speed and direction"]
    OSM["OpenStreetMap via Overpass<br/>roads, schools, hospitals, clinics"]
    AQ["OpenAQ v3<br/>CPCB station readings<br/>(simulated without a key)"]
  end

  subgraph Backend["Python backend (FastAPI + NumPy)"]
    SRC["sources.py<br/>clients, cache, provenance,<br/>offline snapshot"]
    GRID["grid.py<br/>702 x 1 km squares,<br/>road density, exposure weights"]
    ST["stations.py<br/>station histories"]
    ENG["engine.py<br/>trend fit, residual decay tau,<br/>72 frames, backtest"]
    GP["spatial.py<br/>wind-anisotropic<br/>Matern-3/2 kriging"]
    AL["alerts.py<br/>India's AQI, WARNING / VERIFY,<br/>episodes, hotspots"]
    OPT["optimizer.py<br/>greedy variance-reduction<br/>sensor siting"]
    VAL["validation.py<br/>leave-one-station-out,<br/>baselines"]
    API["api.py<br/>REST endpoints +<br/>static front end"]
  end

  subgraph Frontend["Browser (no build step)"]
    LAND["index.html<br/>overview page, sideways reel,<br/>episode scroll film, Lenis"]
    APP["app.html / app.js<br/>MapLibre GL 3D columns,<br/>GSAP motion, Chart.js"]
  end

  CAMS --> SRC
  WX --> SRC
  OSM --> SRC
  AQ --> SRC
  SRC --> GRID
  SRC --> ST
  GRID --> ENG
  ST --> ENG
  ENG <--> GP
  ENG --> AL
  GP --> OPT
  ENG --> VAL
  AL --> API
  OPT --> API
  VAL --> API
  ENG --> API
  API -- JSON --> APP
  API -- static files --> LAND
  TILES["OpenFreeMap<br/>vector basemap"] --> APP
  SAT["Esri World Imagery<br/>satellite tiles"] --> APP
```

### What happens on one request

```mermaid
sequenceDiagram
  autonumber
  participant U as User
  participant B as Browser (app.js)
  participant A as FastAPI (api.py)
  participant E as Engine (in memory)
  U->>B: open /app.html
  B->>A: GET /api/meta, /api/grid, /api/frames
  A->>E: frames already computed at start-up
  E-->>A: 702 squares x 72 hours (median, 90% range, evidence)
  A-->>B: JSON
  B->>B: build 3D columns (MapLibre fill-extrusion, feature-state)
  U->>B: click a square
  B->>A: GET /api/cell/{id}?k=hour
  A-->>B: drivers, AQI band, 72 h series, sensitive sites
  U->>B: Sensor planner, K = 3
  B->>A: POST /api/plan {k, vuln_emphasis, pollution_emphasis}
  A->>E: greedy posterior-variance reduction
  E-->>A: chosen sites, uncertainty after deployment, naive comparison
  A-->>B: JSON, then pins drop and columns fall
```

### Data refresh and offline mode

```mermaid
flowchart TB
  START(["Server start"]) --> SNAP{"data/demo snapshot present?"}
  SNAP -- yes --> LOAD["Load the snapshot<br/>(works with no internet)"]
  SNAP -- no --> FETCH
  REFRESH(["Refresh data button<br/>POST /api/refresh"]) --> FETCH["Fetch CAMS, weather and OSM live<br/>(about 2 minutes: Overpass is slow)"]
  FETCH --> KEY{"OPENAQ_API_KEY set?"}
  KEY -- yes --> REAL["Real CPCB station histories"]
  KEY -- no --> SIM["Simulated station readings<br/>on the real CAMS field,<br/>with a banner in the app"]
  LOAD --> FIT
  REAL --> FIT
  SIM --> FIT
  FIT["Fit trend, GP and tau<br/>validate, build 72 frames"] --> SERVE["Serve the API"]
  SERVE --> HOUR(["Each new hour, a few minutes past"]) --> HOURLY["Fetch CAMS and weather live again<br/>(seconds; roads and places stay cached)"] --> FIT
```

The map runs on the real clock. Once the server is up, it fetches the forecast and the weather again
a few minutes after each hour starts and rebuilds the model in the background. If a fetch fails it
keeps the last data and tries again next hour. The page asks `/api/status` every minute and moves
on to the new hour in place, without a reload. The time strip's "now" marker and the clock beside it
follow the real time. Set `AEROTWIN_LIVE=0` to stay on the cached data, for example to demo offline.

## The model

Everything is modelled in log space, because PM2.5 is positive and its errors are multiplicative.

```
log PM2.5(x, t) = log CAMS(x, t) + b0 + b1 · road(x) + δ(hour) + r(x, t)
```

- **Trend.** `b0`, `b1` and the hour-of-day profile `δ` come from least squares on the station
  readings. `road(x)` is OpenStreetMap road length per km², weighted by road class.
- **Residual field `r`.** This is regression kriging: a Gaussian process with a **Matérn-3/2**
  kernel. Its length scale is stretched along the wind, because pollution spreads further downwind
  than across it. Its hyperparameters are fitted by maximising the marginal likelihood.
- **Range.** The GP's posterior variance gives each square a 90% interval. Back-transforming from
  log space keeps the interval asymmetric, as real PM2.5 errors are.
- **Forecast.** Beyond the last reading, the local correction decays as `exp(−h / τ)`, with
  **τ ≈ 15 h** fitted from the data. The forecast spread at each lead time is taken from a rolling
  backtest, not assumed.
- **Evidence.** Each square's evidence score is how much the stations reduce its variance. Squares
  with little evidence fade on the map and get a wider range, so a forecast there has to be further
  above the standard before its chance passes 50% and it becomes a **WARNING**.
- **Sensor siting.** Each candidate site is scored by how much it would reduce the
  exposure-weighted posterior variance across the city. Each square's weight grows with its
  schools, hospitals and clinics (hospitals count double) and with its forecast PM2.5, and two
  sliders set how much each counts. The planner picks greedily, at least 2 km apart, updating the
  variance after each pick. Variance reduction is submodular, so the greedy choice is near-optimal.
- **AQI.** The panel shows the CPCB AQI band and the PM2.5 sub-index, using CPCB breakpoints. The
  official AQI uses 24-hour averages of several pollutants, so the app says this band uses PM2.5
  alone.

## Technology used

| Layer | Technology | Why |
|---|---|---|
| Language | **Python 3**, **JavaScript** (no framework) | Small, readable, no build step to break during a demo |
| Numerics | **NumPy** | The GP, kriging, fitting and the planner are written directly, about 1,200 lines, with no ML framework |
| API | **FastAPI** + **Uvicorn** | Typed endpoints, and it serves the static front end too |
| Map | **MapLibre GL JS 5** with **OpenFreeMap** vector tiles, **Esri World Imagery** for the satellite view | Open source and needs no API key. Draws 702 squares as 3D `fill-extrusion` columns driven by feature-state, with 3D buildings at street zoom; the satellite raster slots in under the labels and columns |
| Motion | **GSAP 3** | The city rising on load, column height tweens on the timeline, panel entrances, count-ups |
| Scrolling | **Lenis**, a sticky-pinned sideways reel and a pinned scroll film | Smooth scrolling and anchor glides on the overview page; vertical scroll slides the five method steps sideways, then scrubs 19 pre-rendered forecast hours of the live map |
| Charts | **Chart.js 4** | The 72-hour timeline with its 90% band |
| Line figure | **Hairline** (MIT) kernel, with a custom figure | An isometric line drawing of the city's squares on the map's loading screen and empty panel, which answers the pointer |
| Tests | Python **unittest** (28 tests) | AQI breakpoints, kriging, alerts and their tiers, the planner, the simulation, the API |
| Checks | Headless Chrome via **Playwright** | Screenshot checkpoints of the scroll, layout and visual checks |

Data comes from **Open-Meteo** (Copernicus CAMS air quality and the weather forecast),
**OpenStreetMap** (Overpass API) and **OpenAQ v3** (optional, for real station data).

## Results

From the offline snapshot of 16 Dec 2026, using **simulated** stations:

| Check | AeroTwin AI | Baselines |
|---|---|---|
| Hide-a-station error (MAE, µg/m³) | **5.8** | distance weighting 6.7 · raw CAMS 8.3 |
| 90% interval coverage | **86.5%** | target 90% |
| Forecast MAE at 1–6 h / 25–48 h | **4.3 / 6.5** | persistence 11.6 / 18.6 · CAMS 11.9 / 10.2 |
| Uncertainty removed by 3 new sensors | **10.5%** | naive "most polluted" choice 2.0% (about 5× less) |

These numbers come from **simulated** station data. They show the pipeline works end to end; they
are not real-world accuracy. With `OPENAQ_API_KEY` set, the same code reports real numbers.

### Accuracy check against real readings (16 Dec 2026)

The stations here are simulated, so we checked the numbers against public, measured city averages
for the same evening. Those sites (IQAir, aqi.in) mix CPCB and low-cost sensors and report the US AQI
scale, so this is a sanity check, not a validation.

| Time (IST) | Real city average PM2.5 | Simulated stations | AeroTwin map | CAMS alone |
|---|---|---|---|---|
| 17:30 | about 27 (aqi.in's daily low, US AQI 84) | 29.8 | 26.8 | 21.9 |
| 19:30 | 41.5 (IQAir) to 46 (aqi.in) | 36.1 | 33.3 | 25.7 |

In the afternoon the map matched. In the evening it read about 20% low, and CAMS alone about 40%
low. So the station correction does real work, and the evening rise is still under-forecast.
One evening is too little evidence to re-tune the simulation; a free OpenAQ key replaces it with
measured CPCB readings.

### India's AQI, computed the CPCB way

The AQI is the highest sub-index of PM2.5 (this model, 24-hour average) and PM10, NO2, SO2 (CAMS,
24 hours), O3 and CO (CAMS, 8 hours), with the CPCB National AQI breakpoints. CPCB needs at least three
pollutants, one of them PM2.5 or PM10; with PM only (the offline snapshot) the app says the AQI is
incomplete. On 16 Dec 2026 the PM2.5-only figure was 47 (Good), while the full AQI was 106 (Moderately
polluted), set by ozone. The Model tab shows every sub-index. The gases are regional (about 45 km),
and CAMS ozone tends to run high over South Asia.

## Run it

Windows PowerShell, from this folder:

```powershell
.\run.ps1
```

Then open http://127.0.0.1:8000 for the overview page, or http://127.0.0.1:8000/app.html for the
live map. The first run creates `.venv` and installs `numpy`, `fastapi` and `uvicorn`.

On macOS or Linux:

```bash
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python -m uvicorn backend.api:app --host 127.0.0.1 --port 8000
```

**It works offline.** `data/demo/` holds a snapshot of every input, so the demo runs without Wi-Fi;
only the basemap tiles need the internet. **Refresh data** in the app downloads CAMS, weather and
OpenStreetMap data again, which takes about 2 minutes.

**Real station data.** Get a free key at https://explore.openaq.org/register, then:

```powershell
$env:OPENAQ_API_KEY = "your-key"; .\run.ps1
```

Without a key, station readings are **simulated** on top of the real CAMS field and real road
density, and the app shows a banner saying so.

**Tests** (17, about 1 s):

```powershell
.\.venv\Scripts\python -m unittest discover -s tests -v
```

### API

`GET /api/status · /api/meta · /api/grid · /api/frames · /api/stations · /api/cell/{id}?k= · /api/alerts?tier= · /api/hotspots · /api/validation · /api/simulation · /api/search?q=`

`POST /api/plan {k, vuln_emphasis, pollution_emphasis} · POST /api/refresh`

## Project layout

| Path | Role |
|---|---|
| `backend/sources.py` | API clients, caching, provenance, offline fallback |
| `backend/grid.py` | 1 km grid, road density, facility weights, CAMS interpolation |
| `backend/stations.py` | OpenAQ station histories, or a labelled simulation |
| `backend/spatial.py` | Matérn-3/2 GP kriging with wind anisotropy, marginal-likelihood fitting |
| `backend/engine.py` | Trend fit, residual decay τ, backtest, 72 nowcast and forecast frames |
| `backend/alerts.py` | India's AQI (CPCB), WARNING/VERIFY alerts by chance of exceeding, episode detection, hotspots |
| `backend/optimizer.py` | Greedy exposure-weighted variance-reduction sensor siting |
| `backend/validation.py` | Leave-one-station-out validation against distance weighting and raw CAMS |
| `backend/api.py` | FastAPI endpoints (including `/api/simulation` for the guide and `/api/search`) and the static front end |
| `frontend/index.html` | Overview page: static HTML on the `assets/` design kit, sideways reel, episode scroll film, Lenis |
| `frontend/img/episode/` | The 19 live-map frames the episode film scrubs through, rendered from the app headless |
| `frontend/app.html`, `app.js`, `app.css` | The live map: MapLibre 3D, GSAP, Chart.js. The tab, square, hour and basemap are kept in the URL |
| `frontend/hairline/` | The line figure on the loading screen and empty panel (Hairline kernel, MIT) |
| `tests/test_core.py` | Unit tests |
| `docs/` | Design review, pitch and demo script, revised blueprint |

## How much AI was used

AI was used heavily on this project, and I want to be upfront about how.

**What I did.** I chose the problem statement and wrote the original AeroTwin blueprint. I directed
the build at every step. I reviewed what the AI produced and decided what changed: replacing the
flat map with a 3D city, adding the sideways scroll, the episode scroll film, the satellite view and the click feedback, and choosing the design
and motion tools. I ran the app and checked the result in the browser, and I own the decisions in
this README and the pitch.

**What the AI did.** Almost all of the code and written text in this repository was written by
**Claude Code**, Anthropic's AI coding agent, working from my instructions:

| Part | Written by AI | My role |
|---|---|---|
| Problem framing, blueprint | Reviewed and critiqued by AI ([docs/DESIGN_REVIEW.md](docs/DESIGN_REVIEW.md)) | Wrote the original blueprint; accepted or rejected each change |
| Backend model and API (`backend/`) | Yes, almost entirely | Set the goals (honest ranges, two-tier alerts, sensor planning); reviewed it |
| Tests (`tests/`) | Yes | Ran them |
| Front end (`frontend/`) | Yes, almost entirely | Asked for each redesign; judged the result |
| Diagrams and this README | Yes | Asked for the sections; edited and approved them |

**AI tools and add-ons used:**

- **Claude Code** (Anthropic), the coding agent that wrote the code, ran the tests and checked the
  pages in a headless browser.
- **Agent skills** loaded into Claude Code for specialist guidance:
  - *taste-skill*, for the overview page's design system and layout checks;
  - the official **GSAP** skills, for animation and ScrollTrigger practice;
  - the official **MapLibre** skills, for map sources, layers and cartography;
  - *web-design-guidelines* (Vercel), for an accessibility and UX review;
  - *playwright-cli*, for browser automation;
  - a scroll-design skill, for the sideways-reel scroll pattern;
  - **Hairline**'s figure skill, for the isometric line figure.
- No AI model runs **inside** the product. The forecasting is classical statistics (regression
  kriging and a Gaussian process) written in NumPy, so every number on the map can be traced and
  explained.

I think this is the honest way to build in 2026: the AI did most of the typing, and I am
responsible for the problem, the choices, and checking that it is right.

## Limitations and next steps

- **Station data is simulated by default.** Real OpenAQ data is one environment variable away, but
  the accuracy figures above are from simulation.
- **Regional gases.** The AQI uses PM2.5 from the model but PM10, NO2, O3, CO and SO2 from CAMS at
  about 45 km, so the gases show the city, not one street; CAMS ozone tends to run high over South Asia.
- **Station coordinates are approximate** public locations of the CPCB CAAQMS stations.
- **The road proxy is static.** Live traffic, construction and burning events are not modelled.
- **Next:** real OpenAQ histories, low-cost sensor feeds with calibration, SMS/WhatsApp delivery of
  warnings, and a pilot with a handful of schools.

## Data and attribution

- Open-Meteo Air Quality API (Copernicus CAMS) and Forecast API: CC BY 4.0
- OpenStreetMap contributors, via the Overpass API: ODbL (roads, schools and hospitals, and the place names each square is called by)
- OpenFreeMap basemap tiles (OpenMapTiles schema), © OpenStreetMap contributors
- Satellite view: Esri World Imagery (© Esri, Maxar, Earthstar Geographics), credited on the map
- OpenAQ v3 (optional)
- CPCB PM2.5 sub-index breakpoints and the NAAQS 24-hour standard (60 µg/m³)
- Hairline drawing kernel: MIT, © Lucas Markes ([frontend/hairline/NOTICE.md](frontend/hairline/NOTICE.md))
