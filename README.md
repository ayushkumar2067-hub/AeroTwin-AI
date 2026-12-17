# AeroTwin AI

**Hyperlocal air quality for Bengaluru.** AeroTwin AI estimates PM2.5 for every 1 km square of the
city, forecasts it 48 hours ahead, puts an honest range on every number, warns the schools and
hospitals in the way of bad air, and tells the city where its next sensors should go.

Built for **CODE4CLIMATE**, theme *Climate change and urban resilience*, Problem Statement 08:
*Hyperlocal Air Quality Monitoring, Prediction and Early Warning*.

### Team 24 · Team Name - Fossil Fools

| Name | Registration number |
|---|---|
| Adwitya Xavier Majhi | 2562003 |
| Atlin Chacko | 2562014 |
| Ayush Kumar | 2562015 |
| Sashanth S R | 2562054 |

**Live:** [aerotwin-ai-murex.vercel.app](https://aerotwin-ai-murex.vercel.app) (overview) ·
[the live map](https://aerotwin-ai-murex.vercel.app/app.html). It runs on live data and moves to a
new forecast every hour. The stations are simulated, and the map says so.

![The AeroTwin AI live map: Bengaluru's 702 squares in 3D over satellite imagery at the Friday-morning forecast peak, with the city card, the time strip, and one square in Madiwala open in the side panel](docs/img/live-map.jpg)

**In one sentence:** a regional forecast covers Bengaluru in blocks about 45 km across and the city
has only a handful of stations. A machine-learning model learns from the stations, road density
and wind to correct that forecast square by square, says how sure it is, and turns that
uncertainty into warnings people can act on and a ranked list of sensor sites.

---

## Contents

1. [The problem](#the-problem)
2. [How we answer each part of PS 08](#how-we-answer-each-part-of-ps-08)
3. [Where the AI is](#where-the-ai-is)
4. [The approach](#the-approach)
5. [What you can do with it](#what-you-can-do-with-it)
6. [The simulation, explained](#the-simulation-explained)
7. [System architecture](#system-architecture)
8. [The model and the algorithms](#the-model-and-the-algorithms)
9. [Results](#results)
10. [Where every number comes from](#where-every-number-comes-from)
11. [Run it](#run-it)
12. [Deploy it on Vercel](#deploy-it-on-vercel)
13. [Technology used](#technology-used)
14. [Project layout](#project-layout)
15. [Limitations and next steps](#limitations-and-next-steps)
16. [Data and attribution](#data-and-attribution)
17. [AI disclosure](#ai-disclosure)

---

## The problem

PS 08 asks for a system that:

- estimates air quality in **areas with no monitor**, at neighbourhood scale;
- finds **hotspots**;
- **forecasts** the AQI up to **48 hours** ahead;
- gives **early warnings** people can act on;
- combines **environmental, meteorological, mobility and sensor** data; and
- is **clear, reliable and actionable** for residents and city planners.

The difficulty is the data. Our study area, central Bengaluru, is **702 km²** (702 squares of 1 km).
It contains the **13 CPCB continuous monitoring stations** we model. The median square is **3.6 km**
from the nearest station, and **80%** of squares are more than 2 km from one. Fitted to the station
readings (simulated for now, see below), the model finds that a station's information reaches
about **2 km**, so **82%** of the squares (576 of 702) have little station evidence: the stations
explain less than a quarter of what happens there. The regional forecast, Copernicus **CAMS**,
covers every square, but on a **0.4° grid (about 45 km)**. One CAMS cell spans about 1,900 of our
squares, so a busy junction and a park get the same number.

A map that shows one confident colour per square in that situation is misleading. So we asked:
**what can honestly be said about every square, how sure can we be, and what should the city do
about the squares it cannot see?**

## How we answer each part of PS 08

| PS 08 asks for | What AeroTwin AI does | Where to see it |
|---|---|---|
| Estimates where there is no monitor | Regression kriging: CAMS, corrected by the 13 stations, road density and the hour of day. Every square gets an estimate and a 90% range | Live map, any square |
| Hotspots | The highest squares, each with what drives it (regional air, station calibration, roads, local) and a suggested inspection | Hotspots tab |
| A 48-hour forecast | Hour by hour for 48 hours, with a range that widens by the amount a backtest measured. India's AQI the CPCB way, from up to six pollutants | Time strip, Location panel |
| Early warnings | Two tiers from the chance of going above 60 µg/m³: **WARNING** (50% or more) and **VERIFY** (5 to 50%: check with a portable monitor first). Each names the schools and clinics in the square, with advisory text in English and Kannada | Warnings tab |
| Environmental, meteorological, mobility and sensor data | CAMS air quality (PM2.5, PM10, NO2, O3, CO, SO2); wind speed and direction; OpenStreetMap road density as the traffic proxy; station readings (OpenAQ, or a labelled simulation) | Model tab, data provenance |
| Clear, reliable, actionable | Uncertain squares fade on the map. Every number has a range and a source. Accuracy is tested against two baselines. A sensor planner turns the blind spots into a plan | Model tab, Sensor planner |

## Where the AI is

The AI in AeroTwin AI is **machine learning**: the model learns from data instead of following rules
we set by hand. It is not a neural network or a chatbot. With 13 stations and a few days of
readings, a neural network would memorise the stations instead of learning the city, and it could
not say how sure it is. So we use a model that learns, predicts the squares it has never seen, and
shows its working.

| What the model learns or does | How | In the code |
|---|---|---|
| How stations differ from the regional forecast, how much busy roads add, the daily rhythm | Regression fitted to the station readings | `engine.py`, `fit_trend` |
| How pollution is correlated across the city, and how far one station's information reaches | **Gaussian-process regression**, a probabilistic machine-learning model (called kriging in geostatistics). Its settings are learned from the data by maximum marginal likelihood, out of 72 candidates | `spatial.py`, `GPModel.fit` |
| The 702 squares, most of which no station covers | The trained model predicts every square, with a 90% range | `spatial.py`, `GPModel.predict` |
| How fast local knowledge fades in a forecast, and how wrong forecasts are at each lead time | Learned from how the station residuals change hour to hour, and from a rolling backtest | `engine.py`, `fit_tau`, `run_backtest` |
| Where to measure next | Picks the sensor sites that would teach the model the most where people are exposed: measure where the model is least sure, the idea behind active learning | `optimizer.py` |
| Whether it works | Tested like any machine-learning model: on stations it never saw (leave-one-station-out) and on past forecasts (backtest), against two baselines | `validation.py`, `engine.py` |

Further reading: Rasmussen and Williams, *Gaussian Processes for Machine Learning* (MIT Press, 2006),
and Krause, Singh and Guestrin, *Near-optimal sensor placements in Gaussian processes* (Journal of
Machine Learning Research, 2008), the idea our sensor planner builds on.

## The approach

Five parts. Each runs on open data, and the whole model builds in under a second on a laptop.

1. **Correct the regional forecast with local evidence.** Start from CAMS. Pull it toward the 13
   station readings. Add what makes a square different: its road density from OpenStreetMap, and
   the hour of day.
2. **Attach a range to every square.** A Gaussian process gives every square a 90% interval. A
   square far from any station gets a wide range and fades on the map, so you can see where the
   city is blind.
3. **Forecast 48 hours ahead.** The local correction fades with lead time at a rate fitted from the
   data (τ = 15 h on the snapshot). The range widens by the error a rolling backtest measured, not
   by a guess.
4. **Warn in two tiers, not one.** Each alert carries the chance that PM2.5 goes above India's
   24-hour standard of 60 µg/m³. **WARNING** means likely (50% or more). **VERIFY** means possible
   (5 to 50%), so a portable monitor should check first. A single rule that warned wherever the top of
   the range crossed 60 would cry wolf wherever the data is thin. The city-wide episode uses the same rule, so a city bulletin and its local
   warnings always agree.
5. **Tell the city where to put its next sensors.** A greedy planner picks the sites that remove
   the most uncertainty where people are most exposed. On the snapshot, three sensors remove
   **10.5%** of that uncertainty; the "most polluted squares" rule removes **2.0%**, about 5× less.

The design review, covering what we kept from our original blueprint, what we changed and why, is
in [docs/DESIGN_REVIEW.md](docs/DESIGN_REVIEW.md). The pitch and the demo script are in
[docs/PITCH.md](docs/PITCH.md).

## What you can do with it

| Screen | What you see |
|---|---|
| **Overview page** (`/`) | The story: the problem, the method as a sideways reel of five steps, a scroll film of Friday's forecast episode arriving hour by hour, the gap in station coverage, the sensor planner, questions. |
| **Live map, 3D** (`/app.html`) | All 702 squares as columns, each as tall as its PM2.5. Scrub or play 72 hours (24 estimated, 48 forecast) on a time strip that charts the city mean and marks the episode. The map runs on the real clock: a live clock, a "now" marker that moves, and a new forecast every hour. Satellite or street basemap, 3D or flat. |
| **Uncertainty layer** | Column height becomes the width of the 90% range: the tallest columns are where the city is blind. |
| **How it works guide** (`/app.html#sim`) | A step-by-step tour that drives the map: CAMS alone, busy roads alone, the 13 station squares, how one simulated reading is built (a waterfall of its seven ingredients), what the model sees, and the marking: the hidden rules it recovers and a hide-a-station test you can run on any station. |
| **Find a place** | Search any school, hospital, clinic, station or area by name, or share your location. |
| **City card** | The city mean, India's AQI with its main pollutant, the wind, and a countdown to the next city-wide episode. |
| **Location panel** | The estimate and its 90% range, the AQI over the last 24 hours, the worst and cleanest hours ahead with advice for sensitive people, what drives the number, a 72-hour chart, and the schools and clinics in the square. |
| **Warnings** | A city-wide episode bulletin, then one alert per place in two tiers, with copy-ready advisories in English and Kannada. |
| **Sensor planner** | Pick a goal (balanced, children and patients, dirtiest air, biggest gaps) and 1 to 15 sensors. See the sites (named by area, with the nearest school or hospital as a landmark), the risk removed, the cost, before and after on the map, and the comparison with the "most polluted squares" rule. |
| **Hotspots** | The highest squares, with what drives them and a suggested inspection. |
| **Model card** | Data provenance, hold-out accuracy against two baselines, interval coverage, forecast error by lead time, fitted parameters, limitations. |

![The live map's 3D city at the Friday-morning forecast peak](frontend/img/city-3d.webp)

## The simulation, explained

OpenAQ's API needs a free key. Without one, the 13 station readings are **simulated**, and the live
map says so with a "Simulated stations" badge in its header. Everything else is real: the CAMS
forecast, the weather, the roads, the schools and hospitals, and the place names. We use the
simulation to mark the model against a known answer:

1. **Write the answer key first.** Hidden rules, fixed before the model runs
   (`backend/stations.py`, `SIM_TRUTH`): stations read 16% above CAMS (b0 = 0.15, and e^0.15 = 1.16),
   the busiest roads add 73% (b1 = 0.55, and e^0.55 = 1.73), a smooth neighbourhood pattern about
   6 km across, a rush-hour rhythm, slow weather drift, sensor noise, and 3% missing hours.
2. **Make the readings.** At each of the 13 real CPCB station locations, every hour, start from the
   real CAMS value and apply those rules. `/api/simulation` returns each ingredient, so the app can
   draw the recipe of any reading.
3. **Hide the key.** The model sees only CAMS, roads, wind and the 13 readings.
4. **Mark it.** Compare the rules it recovers with the key. Then hide each station in turn, predict
   it from the other 12, and compare (leave-one-station-out).

With an OpenAQ key the same code runs on measured CPCB readings, the badge says "Measured
stations", and the answer-key steps drop out of the guide.

## System architecture

```mermaid
flowchart LR
  subgraph Sources["Open data sources"]
    CAMS["Open-Meteo Air Quality<br/>Copernicus CAMS, 0.4° (~45 km)<br/>PM2.5, PM10, NO2, O3, CO, SO2"]
    WX["Open-Meteo Forecast<br/>wind speed and direction"]
    OSM["OpenStreetMap via Overpass<br/>roads, schools, hospitals,<br/>clinics, place names"]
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
    API["api.py<br/>REST endpoints,<br/>hourly refresh, static site"]
  end

  subgraph Frontend["Browser (no build step)"]
    LAND["index.html<br/>overview page"]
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
  A->>E: frames computed when the model was built
  E-->>A: 702 squares x 72 hours (median, 90% range, evidence)
  A-->>B: JSON
  B->>B: build 3D columns (MapLibre fill-extrusion, feature-state)
  U->>B: click a square
  B->>A: GET /api/cell/{id}?k=hour
  A-->>B: drivers, AQI, 72 h series, schools and clinics
  U->>B: Sensor planner, K = 3
  B->>A: POST /api/plan {k, vuln_emphasis, pollution_emphasis}
  A->>E: greedy posterior-variance reduction
  E-->>A: chosen sites, uncertainty after, comparison with the naive rule
  A-->>B: JSON, then pins rise and columns fall
```

### Live data, every hour

```mermaid
flowchart TB
  START(["Server start"]) --> LOAD["Load the cache, or the committed<br/>offline snapshot (data/demo)"]
  LOAD --> FIT["Fit trend, GP and tau,<br/>validate, build 72 frames<br/>(under 1 s)"]
  FIT --> SERVE["Serve the API"]
  SERVE --> REQ(["A request arrives"])
  REQ --> STALE{"Has the hour the model<br/>was issued for passed?"}
  STALE -- no --> SERVE
  STALE -- yes --> FETCH["Fetch CAMS and weather live<br/>(a few seconds; roads and<br/>place names stay cached)"]
  FETCH --> KEY{"OPENAQ_API_KEY set?"}
  KEY -- yes --> REAL["Real station readings"]
  KEY -- no --> SIM["Simulated readings on the<br/>real CAMS field, labelled"]
  REAL --> FIT
  SIM --> FIT
  FETCH -. "fetch fails" .-> KEEP["Keep the last data,<br/>try again in 10 minutes"] --> SERVE
```

The map runs on the real clock. The first request after an hour turns fetches the forecast and the
weather again and rebuilds the model. Doing it on a request rather than in a background thread
means it works the same on a laptop and on a serverless host such as Vercel. The page asks
`/api/status` every minute and moves on to the new hour in place, without reloading. Set
`AEROTWIN_LIVE=0` to stay on the saved data, for example to demo with no internet.

## The model and the algorithms

Everything is modelled in log space, because PM2.5 is always positive and its errors grow with its
level.

```
log PM2.5(x, t) = log CAMS(x, t) + b0 + b1 · road(x) + δ(hour) + r(x, t)
```

**1. Trend (least squares).** `b0` (calibration), `b1` (road effect) and the hour-of-day profile `δ`
are fitted by least squares on the station readings. `road(x)` is a 0–1 index: the length of main roads
in the square from OpenStreetMap (motorway, trunk, primary and secondary, with their links),
weighted by class from 1.0 for a motorway down to 0.5 for a secondary road, and log-compressed
so one flyover does not dominate.

**2. Residual field (regression kriging).** What the trend misses, `r`, is spread between stations
by a Gaussian process with a **Matérn-3/2** kernel. The kernel can stretch along the wind, because
pollution travels further downwind than across it. Its settings are chosen by maximum marginal
likelihood from 72 combinations: a length scale from 2 to 20 km, a wind stretch of 1, 1.5 or 2.5,
and a noise share. On the snapshot the likelihood chose 2 km, the shortest length on offer, and no
wind stretch (1.0). We report that rather than force a stretch.

**3. Range.** The GP's posterior variance gives each square a 90% interval (±1.645 standard
deviations in log space). Turning it back from log space keeps the interval lopsided, as real
PM2.5 errors are: more room above than below.

**4. Forecast (48 h).** Past the last reading, the local correction fades as `exp(−h / τ)`. τ is
fitted to the station residuals: their correlation from one hour to the next, at lags of 1 to 24
hours, is matched to `exp(−lag / τ)` (15 h on the snapshot). The spread at
each lead time comes from a rolling backtest: forecasts issued every 6 hours over the past days,
using only data available at the time, scored against what the stations later read.

**5. Evidence.** A square's evidence is the share of its local variance the stations explain. Below
25% it counts as "little station evidence": it fades on the map and gets a wider range. A wider
range does not move the WARNING line (the chance passes 50% exactly when the median passes 60), but
it means more squares just under 60 have a real chance of going over, and those become VERIFY:
check first.

**6. Warnings.** For each square with a school, hospital or clinic, and each forecast hour, the
chance of exceeding the standard is Φ((ln median − ln 60) / σ), from the forecast and its log-space
spread σ. A chance of 50% or more is a WARNING; 5 to 50% is a VERIFY. A city episode is two or more forecast
hours in a row when at least half of all squares are likely (50% or more) above the standard.

**7. AQI (CPCB).** India's AQI is the highest sub-index of six pollutants: PM2.5 from this model and
PM10, NO2 and SO2 from CAMS (24-hour averages), O3 and CO from CAMS (8-hour averages), using the
CPCB National AQI breakpoints. CPCB needs at least three pollutants, one of them PM2.5 or PM10;
when the data has fewer, the app says the AQI is incomplete.

**8. Sensor siting (greedy).** Each square gets a weight: 1, plus its schools (1 each) and
hospitals and clinics (2 each), times its forecast PM2.5 relative to 60. A goal preset or two sliders set how
much each part counts. The planner adds one site at a time, always the one that most reduces the
weighted sum of posterior variances, keeping sites at least 2 km apart, and updates the variances
after each pick. Picking greedily is the standard method for placing sensors on a
Gaussian process, and for closely related objectives it is provably close to the best possible
choice (Krause, Singh and Guestrin, 2008).

## Results

All figures below come from the committed offline snapshot: CAMS and weather retrieved on
**16 Dec 2026 at 06:59 UTC**, forecast issued for **11:30 IST**, with **simulated** stations. Run
`python -m backend.report` to reproduce every one of them.

| Check | AeroTwin AI | Baselines |
|---|---|---|
| Hide-a-station error, MAE (303 predictions) | **5.8 µg/m³** | distance weighting 6.7 · raw CAMS 8.3 |
| 90% range contains the hidden reading | **86.5%** | target 90% |
| Uncertainty removed by 3 new sensors | **10.5%** | "most polluted squares" rule 2.0% (5.2× less) |
| Uncertainty removed by 15 new sensors | **33.9%** | "most polluted squares" rule 16.6% |

**Forecast error by lead time** (MAE, µg/m³, rolling backtest):

| Lead time | AeroTwin AI | Persistence (last reading) | CAMS alone | Predictions |
|---|---|---|---|---|
| 1–6 h | **4.3** | 11.6 | 11.9 | 1,205 |
| 7–12 h | **5.9** | 20.7 | 12.3 | 1,128 |
| 13–24 h | **6.4** | 19.5 | 11.8 | 2,031 |
| 25–48 h | **6.5** | 18.6 | 10.2 | 3,144 |

**Did the model recover the hidden rules?**

| Rule | True value (answer key) | Recovered |
|---|---|---|
| Stations above CAMS (b0) | 0.15, so +16.2% | 0.152, so +16.4% |
| Busiest roads (b1) | 0.55, so +73.3% | 0.373, so +45.2% |
| Neighbourhood pattern size | 6 km | 2 km |

The calibration is recovered almost exactly. The road effect comes out about a third low, and the
reason is in the data, not the code: at the 13 stations, the simulation's random neighbourhood
pattern happens to be lower near busy roads (correlation −0.48). That cancels part of the road
effect, so the readings themselves only show 0.55 − 0.17 = 0.38, which is what the model found.
With 13 stations a chance pattern like this cannot average out, so the road effect is the least
certain number in the model. The neighbourhood pattern comes out smaller than it is (2 km, the
shortest length the model considers, against 6 km), likely because the readings also carry drift
and noise that differ from station to station. These come from **simulated** stations. They
show that the pipeline works end to end. They are not real-world accuracy. With an OpenAQ key, the
same code reports the same checks on measured readings.

### A one-off check against measured readings (16 Dec 2026 evening)

The stations are simulated, so on the evening of 16 Dec we compared the live app with public,
measured city averages for the same hours. These sites (IQAir, aqi.in) mix CPCB and low-cost
sensors and show live values only, so this check cannot be rerun from the snapshot. It is a sanity
check, not a validation.

| Time (IST) | Measured city average PM2.5 | Simulated stations | AeroTwin map | CAMS alone |
|---|---|---|---|---|
| 17:30 | about 27 (aqi.in's daily low, US AQI 84) | 29.8 | 26.8 | 21.9 |
| 19:30 | 41.5 (IQAir) to 46 (aqi.in) | 36.1 | 33.3 | 25.7 |

In the afternoon the map matched. In the evening it read about 20% low, and CAMS alone about 40%
low. So the station correction does real work, and the evening rise is still under-forecast.

The snapshot holds PM2.5 and PM10 only, so its AQI (47, Good, set by PM2.5) is marked incomplete.
The live data that evening also carried the gases, and the full AQI was 106 (Moderately polluted),
set by ozone. CAMS ozone tends to run high over South Asia, so we treat that figure with care.

## Where every number comes from

Every figure in this README is in one of three groups. The overview page and the pitch use the same
snapshot; their sample warning and demo figures come from the app itself on that snapshot (run it
with `AEROTWIN_LIVE=0` to see them).

**1. Computed by our code from the committed snapshot.** `python -m backend.report` prints all of
them, reading only `data/demo/`, so anyone gets the same values.

| Number | Value | Report section |
|---|---|---|
| Squares, study area | 702 squares, 702 km² | Grid and coverage |
| Stations | 13 | Grid and coverage |
| Schools, hospitals and clinics mapped | 3,561 | Grid and coverage |
| Squares with little station evidence | 576 of 702 (82%) | Grid and coverage |
| Median distance to a station | 3.6 km | Grid and coverage |
| One CAMS cell in 1 km squares | about 1,900 | Grid and coverage |
| Correlation length | 2 km, the shortest of the candidates (2–20 km) | Fitted model |
| Why the road effect comes out low | pattern vs roads: correlation −0.48, so 0.55 − 0.17 = 0.38 | Fitted model |
| Squares more than 2 km from a station | 80% | Grid and coverage |
| τ (how fast the local correction fades) | 15 h | Fitted model |
| b0, b1 and their true values | see the table above | Fitted model |
| Hide-a-station MAE, coverage | 5.8 / 6.7 / 8.3, 86.5% | Hide-a-station test |
| Forecast MAE by lead time | see the table above | Forecast backtest |
| Planner, 3 and 15 sensors | 10.5% vs 2.0%; 33.9% vs 16.6% | Sensor planner |
| Episode and its peak | Fri 18 Dec, 05:30–08:30 IST; city mean peak 99.9 µg/m³ at 07:30 | Warnings and AQI |
| PM2.5-only AQI on the snapshot | 47 (Good) | Warnings and AQI |

**2. Set by us, as assumptions or design choices.** They live in `backend/config.py` and
`backend/stations.py`, and each one says so there.

| Number | Value | Why |
|---|---|---|
| Square size | 1 km | Neighbourhood scale, and small enough to tell a junction from a park |
| Hours shown | 24 past, 48 ahead | 24 h is needed for India's 24-hour AQI; 48 h is what PS 08 asks for |
| Range | 90% (z = 1.645) | A common choice for a forecast interval |
| WARNING / VERIFY | 50% or more / 5–50% | Act when exceeding is likely; check first when it is only possible |
| Sensor spacing | at least 2 km | About the correlation length, so two sensors don't measure the same air |
| Hospital weight | 2× a school | Patients are more sensitive to PM2.5 |
| Sensor cost | ₹60,000 each, installed | Our planning **assumption** for a calibrated low-cost PM2.5 node; edit it in `config.py` |
| Simulation answer key | `SIM_TRUTH` | Chosen to be realistic, and fixed before the model runs |
| Station coordinates | 13 CPCB stations | From public listings; **approximate**, to verify against CPCB |

**3. From outside sources.**

| Number | Value | Source |
|---|---|---|
| India's 24-hour PM2.5 standard | 60 µg/m³ | National Ambient Air Quality Standards, CPCB notification of 18 Nov 2009 |
| AQI breakpoints and the three-pollutant rule | PM2.5 (24-hour, µg/m³): 0–30 Good, 31–60 Satisfactory, 61–90 Moderately polluted, 91–120 Poor, 121–250 Very poor, above 250 Severe | CPCB, *National Air Quality Index* (2014). The breakpoints are in `backend/alerts.py` |
| CAMS resolution | 0.4° (~45 km) | [Open-Meteo Air Quality API docs](https://open-meteo.com/en/docs/air-quality-api) |
| Open-Meteo free use | under 10,000 calls a day, 5,000 an hour, 600 a minute; non-commercial | [Open-Meteo terms](https://open-meteo.com/en/terms) |
| OpenAQ needs a key | yes, for API v3 | [OpenAQ API key docs](https://docs.openaq.org/using-the-api/api-key) |
| Measured evening averages | see the one-off check | IQAir and aqi.in Bengaluru pages, read on 16 Dec 2026 |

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

**The model works without the data feeds.** `data/demo/` holds a snapshot of every input, so the
server builds the model even when CAMS, the weather or OpenStreetMap can't be reached. The browser
still needs internet for the basemap tiles and the map, chart and animation libraries, which load
from public CDNs. With internet, the app moves on to live data on the first request after each hour.
Run with `$env:AEROTWIN_LIVE = "0"` to stay on the snapshot.

**Real station data.** Get a free key at https://explore.openaq.org/register, then:

```powershell
$env:OPENAQ_API_KEY = "your-key"; .\run.ps1
```

**Tests** (28 tests, about 2 s):

```powershell
.\.venv\Scripts\python -m unittest discover -s tests -v
```

**Every number in this README:**

```powershell
.\.venv\Scripts\python -m backend.report
```

### API

`GET /api/status · /api/meta · /api/grid · /api/frames · /api/stations · /api/cell/{id}?k= · /api/alerts?tier= · /api/hotspots · /api/validation · /api/simulation · /api/search?q=`

`POST /api/plan {k, vuln_emphasis, pollution_emphasis} · POST /api/refresh`

## Deploy it on Vercel

The live site, [aerotwin-ai-murex.vercel.app](https://aerotwin-ai-murex.vercel.app), runs this
repository on Vercel. It deploys as it is, with no build settings:

1. On [vercel.com/new](https://vercel.com/new), import this GitHub repository.
2. Leave the defaults and press **Deploy**. Vercel finds `app.py` and `requirements.txt` and runs
   the FastAPI app as a Python function. The overview page and the live map are served from the
   same app.

How the app behaves there:

- `app.py` is the entrypoint. It is the same app as `backend.api:app`.
- `vercel.json` gives the function up to 60 seconds and leaves the tests and docs out of it.
  `.python-version` pins Python 3.12.
- Vercel's file system is read-only except `/tmp`, so the live-data cache goes there
  (`backend/config.py`). A new instance starts from the committed snapshot and fetches the current
  hour on its first request, which takes a few seconds.
- The hourly update runs on requests, not in a background thread, because a serverless function
  only runs while it is answering a request.
- If Open-Meteo refuses a request (its free limits are shared by everyone calling from the same
  address), the app keeps the last data, labels it "Issued …" instead of "Live", and tries again
  10 minutes later.

## Technology used

| Layer | Technology | Why |
|---|---|---|
| Languages | **Python 3** (backend), **JavaScript**, **HTML** and **CSS** (front end, no framework) | Small and readable, with no build step to break during a demo |
| Machine learning | **NumPy** | The Gaussian-process model, the trend fit, the backtest and the planner are written directly, about 1,000 lines, with no ML library, so every step can be read and explained |
| API | **FastAPI** + **Uvicorn** | Typed endpoints, and it serves the static front end too |
| Hosting | **Vercel** (Python function) | One URL for the whole app; see [Deploy it on Vercel](#deploy-it-on-vercel) |
| Map | **MapLibre GL JS 5.24** with **OpenFreeMap** vector tiles and **Esri World Imagery** | Open source, no API key. Draws the 702 squares as 3D `fill-extrusion` columns driven by feature-state |
| Motion | **GSAP 3.15** | The city rising on load, column heights following the time strip, panel entrances |
| Scrolling | **Lenis 1.3** | Smooth scrolling, the sideways method reel and the scroll film on the overview page |
| Charts | **Chart.js 4.4** | The 72-hour chart with its 90% band, and the sensor charts |
| Line figure | **Hairline** kernel (MIT) | The isometric line drawing on the map's loading screen and empty panel |
| Tests | Python **unittest** (28 tests) | AQI breakpoints, kriging, alerts and their tiers, the planner, the simulation, the API |
| Checks | Headless Chrome via **Playwright** | During development: layout, overlap and screenshot checks at four screen widths (these scripts are not in the repository) |

## Project layout

| Path | Role |
|---|---|
| `app.py`, `vercel.json`, `.python-version` | Vercel entrypoint, function settings and Python version |
| `backend/sources.py` | API clients, caching, provenance, offline fallback |
| `backend/grid.py` | 1 km grid, road density, school and hospital weights, CAMS interpolation |
| `backend/stations.py` | OpenAQ station histories, or the labelled simulation and its answer key |
| `backend/spatial.py` | Matérn-3/2 GP kriging with wind anisotropy, marginal-likelihood fitting |
| `backend/engine.py` | Trend fit, residual decay τ, backtest, the 72 hourly frames, India's AQI |
| `backend/alerts.py` | AQI breakpoints, WARNING/VERIFY alerts by chance of exceeding, episodes, hotspots |
| `backend/optimizer.py` | Greedy exposure-weighted variance-reduction sensor siting |
| `backend/validation.py` | Leave-one-station-out test against distance weighting and raw CAMS |
| `backend/report.py` | Prints every number this README quotes, from the snapshot |
| `backend/api.py` | FastAPI endpoints, the hourly refresh and the static front end |
| `backend/config.py` | Study area, time windows, thresholds and assumptions, each labelled |
| `data/demo/` | The offline snapshot of every input (16 Dec 2026) |
| `frontend/index.html` | Overview page |
| `frontend/app.html`, `app.js`, `app.css` | The live map. The tab, square, hour and basemap are kept in the URL |
| `frontend/img/episode/` | The 19 live-map frames the overview's scroll film plays |
| `frontend/hairline/` | The line figure (Hairline kernel, MIT) |
| `tests/test_core.py` | Unit tests |
| `docs/` | Design review, pitch and demo script, and the revised blueprint (v2) |

## Limitations and next steps

- **Station data is simulated without a key.** Real OpenAQ data is one environment variable away,
  but the accuracy figures above come from the simulation.
- **The road effect is the least certain number.** In the simulation the model recovers about two
  thirds of the true road effect, because with 13 stations a chance pattern in the data cancels
  part of it (see the results).
- **Mobility is a proxy.** Road density from OpenStreetMap stands in for traffic. Live traffic,
  construction and burning are not modelled.
- **Regional gases.** PM10, NO2, O3, CO and SO2 come from CAMS at about 45 km, so they show the
  city, not one street. CAMS ozone tends to run high over South Asia.
- **Station coordinates are approximate** public locations of the CPCB stations.
- **Kannada advisories are drafted by machine.** The app marks them for checking by a native speaker
  before use.
- **Free data limits.** Open-Meteo's free tier is for non-commercial use, within daily, hourly and
  per-minute limits. A city deployment would need its paid tier or its own CAMS feed.
- **Next:** measured OpenAQ histories, low-cost sensor feeds with calibration, SMS and WhatsApp
  delivery of warnings, and a pilot with a handful of schools.

## Data and attribution

- Open-Meteo Air Quality API (Copernicus CAMS) and Forecast API: CC BY 4.0
- OpenStreetMap contributors, via the Overpass API: ODbL (roads, schools, hospitals, clinics and
  place names)
- OpenFreeMap basemap tiles (OpenMapTiles schema), © OpenStreetMap contributors
- Satellite view: Esri World Imagery (© Esri, Maxar, Earthstar Geographics), credited on the map
- OpenAQ v3 (optional)
- CPCB: the AQI breakpoints and the 24-hour PM2.5 standard (60 µg/m³)
- Hairline drawing kernel: MIT, © Lucas Markes ([frontend/hairline/NOTICE.md](frontend/hairline/NOTICE.md))

## AI disclosure

**The idea is ours.** We chose Problem Statement 08. We came up with the approach: an honest range on
every square, warnings in two tiers so the city does not cry wolf, and using the same uncertainty
to decide where new sensors go. We wrote the original blueprint (v1), made the
design decisions, and checked the results. The revised blueprint in this repository
([docs/AeroTwin_AI_Blueprint_v2.docx](docs/AeroTwin_AI_Blueprint_v2.docx)) came out of reviewing v1
with AI ([docs/DESIGN_REVIEW.md](docs/DESIGN_REVIEW.md)).

**We used AI to research and to build it.**

- **Research:** to review our blueprint and find its weak points
  ([docs/DESIGN_REVIEW.md](docs/DESIGN_REVIEW.md)), to compare modelling methods, and to look up
  data sources, standards and their limits.
- **Building:** an AI coding assistant, **Claude Code** (Anthropic), wrote most of the code, the tests
  and the documentation, working from our instructions. We reviewed what it produced, ran and
  tested it, and asked for changes until it did what we wanted.

| Part | Ours | Done with AI |
|---|---|---|
| Problem choice, idea and approach | Yes | No |
| Original blueprint (v1) | Yes | Reviewed with AI, which produced v2 |
| Model design (what to estimate, the two-tier warnings, sensor planning) | Yes | Refined with AI |
| Backend code (`backend/`) | Specified and reviewed it | Mostly written by AI |
| Front end (`frontend/`) | Asked for each screen and redesign; judged the result | Mostly written by AI |
| Tests | Ran them | Written by AI |
| README, diagrams and pitch | Decided the content; edited and approved | Drafted by AI |
| The numbers | Checked them with `backend/report.py` | Computed by the code |

**About the name.** The AI in AeroTwin AI is the model itself: machine learning that learns from
the station data and predicts every square it cannot see (see [Where the AI is](#where-the-ai-is)).
It is a model you can explain: every number on the map traces back to the data and the code. The
AI tools listed above helped us build the project; none of them runs inside it.
