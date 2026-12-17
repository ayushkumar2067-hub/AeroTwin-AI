# AeroTwin AI: Design Review and Revised Approach (v2)

CODE4CLIMATE · Problem Statement 08: Hyperlocal Air Quality Monitoring, Prediction and Early Warning

This document reviews the original *AeroTwin AI Implementation Blueprint* against the two
criteria the judges will weight most: **innovation** and **real-life feasibility**. It
records what was kept, what was changed and why. The code in this repository implements
the revised version.

---

## 1. What the original blueprint gets right (kept)

| Strength | Why it matters to judges |
|---|---|
| Uncertainty is shown, not hidden | Most AQI apps show one number per area. Showing "we don't know here" is honest and different. |
| Labels for data type (measured / regional model / estimated / forecast / simulated) | Required by the organiser's rule on transparent data use (PDF p.2). |
| Leave-one-station-out validation and real baselines (persistence, raw CAMS, IDW) | This turns "nice map" into "measurable model". |
| Indian AQI methodology with PM2.5 sub-index labelled honestly | Avoids the common mistake of showing US AQI as Indian AQI. |
| Sensitive-facility warnings (schools, hospitals) | Connects the model to a real decision. |
| Offline demo snapshot | Protects the live demo from Wi-Fi failure. |

## 2. Problems found (changed)

### Problem 1: Too much scope for 24 hours
The blueprint lists 11 API endpoints, XGBoost, wind-aware IDW, uncertainty engine,
sensor optimiser, routing, what-if simulator and an LLM assistant. A 24-hour team
cannot build, validate and explain all of these. Judges reward one thing done
convincingly over eight things half-done.

**Change:** cut routing, the what-if simulator and the LLM from the build. They stay in the
roadmap (Section 6). Everything left supports one story (Section 3).

### Problem 2: Uncertainty and sensor placement were two separate heuristics
The blueprint estimates concentration with IDW/XGBoost, then builds a *separate* heuristic
confidence score, then ranks sensor sites with hand-picked weights
(`S = 0.30R + 0.30U + 0.25V + 0.15G`). A judge can fairly ask "why 0.30?", and the
blueprint itself says the weights are assumptions.

**Change:** use **one probabilistic machine-learning model, Gaussian-process regression (kriging)**, that
produces the estimate *and* its uncertainty from the same mathematics:

```
log PM2.5(x,t) = log CAMS(x,t)          regional background (Open-Meteo / CAMS)
               + b0 + b1 * road(x)        station-calibrated local uplift
               + r(x,t)                   GP-kriged local residual (wind-aware kernel)
```

This makes sensor placement principled. A new sensor at site *k* reduces the posterior
variance at every cell *j* by `Σ_jk² / (Σ_kk + σ_n²)`. The optimiser greedily picks the sites
that remove the most **exposure-weighted uncertainty**, where cells with schools and
hospitals and high forecast pollution count more. No arbitrary weights. The gain is a
number we can report ("these 3 sensors remove 31% of the city's blind-spot risk"), and we
can compare it against naive placement (highest-pollution cells).

### Problem 3: The wind-aware IDW formula was ad hoc
`exp(kappa*cos θ)` weighting has no fitted uncertainty and needed hand-tuned κ.

**Change:** wind enters the GP kernel as **anisotropy**: correlation stretches along the
wind's transport direction. The stretch ratio is chosen by maximum marginal likelihood
from the data, not tuned by hand. Calm hours fall back to an isotropic kernel automatically.

### Problem 4: XGBoost on ~13 stations and a few days of data is fragile
Tree models on about 13 points per hour overfit, and the interval coverage cannot be
validated in 24 hours.

**Change:** a 2-parameter trend (log-linear on road density) plus the GP residual. Small
models generalise better with sparse stations and are easier to explain on stage.
XGBoost moves to the roadmap for when a season of data exists.

### Problem 5: 48-hour forecast uncertainty was unvalidated
**Change:** the forecast is `CAMS forecast + learned bias + decaying local residual`.
The residual decay time τ is fitted from station autocorrelation. The forecast error by
horizon is **measured by an in-app backtest** on past days and compared with the
persistence and raw-CAMS baselines. The map's forecast intervals use that measured error,
so the uncertainty is grounded in data and not just a heuristic.

### Problem 6: Real-life feasibility was not argued
The blueprint said what to build, but not who pays, who acts or what it costs.

**Change:** added a deployment-feasibility case (Section 5): it runs on free/open data, needs
a laptop-class CPU, maps to India's National Clean Air Programme (NCAP), which already
funds city monitoring expansion, and gives school administrators a ready-to-send bilingual
(English + Kannada) advisory.

### Problem 7: Data access risk
OpenAQ v3 now requires an API key (verified: unauthenticated request returns HTTP 401).

**Change:** the pipeline uses **real** Open-Meteo CAMS + weather data and **real**
OpenStreetMap roads/schools/hospitals with no key. Station readings come from OpenAQ when
`OPENAQ_API_KEY` is set. Otherwise they are **clearly labelled simulated** readings, generated
from the real CAMS field plus a known local-effect model. The UI shows a banner whenever
simulated data is in use.

## 3. The revised story (one sentence)

> **AeroTwin AI tells a city not only how polluted each neighbourhood will be for the next
> 48 hours, but how sure it is, and exactly where to put the next sensor to protect the
> most schoolchildren and patients.**

Chain shown in the demo: **observe → estimate → quantify uncertainty → forecast →
warn sensitive sites → close the blind spots**.

## 4. What is built (P0, all working in this repo)

| Module | File | What it does |
|---|---|---|
| Data ingestion | `backend/sources.py` | Open-Meteo CAMS (PM2.5, PM10), Open-Meteo weather, OSM Overpass roads + facilities, optional OpenAQ v3. Caches raw responses. |
| Grid + features | `backend/grid.py` | 1 km grid over central Bengaluru, weighted major-road density per cell, facility counts. |
| Spatial model | `backend/spatial.py` | Wind-anisotropic Matérn-3/2 GP regression kriging, hyperparameters by marginal likelihood. |
| Forecast | `backend/forecast.py` | 72 frames (24 h past nowcast + 48 h forecast), residual decay, backtest vs baselines. |
| Sensor planner | `backend/optimizer.py` | Greedy exposure-weighted variance reduction vs naive baseline. |
| Warnings + AQI | `backend/alerts.py` | CPCB PM2.5 sub-index, two-tier alerts (WARNING / VERIFY), bilingual advisory text. |
| Validation | `backend/validation.py` | Leave-one-station-out MAE/RMSE + 90% interval coverage vs CAMS and IDW. |
| API | `backend/api.py` | FastAPI; serves the web app. |
| Web app | `frontend/` | Map with time slider, uncertainty layer, cell drill-down, warnings, sensor planner, model card. |

## 5. Real-life feasibility case

| Question a judge will ask | Answer |
|---|---|
| Does it need new hardware? | No. It runs on existing CPCB/KSPCB stations + free CAMS + OSM. New sensors are optional and the planner says where. |
| What does it cost to run? | Open data + one small server. The model fits in seconds on a laptop CPU. |
| Who would use it? | KSPCB/BBMP environment cells (sensor siting, hotspot inspection), school administrators (outdoor-activity planning), hospitals. |
| Who funds sensors? | NCAP already funds monitoring expansion in non-attainment cities. The planner turns that budget into a ranked, justified site list. |
| Why trust it? | Every number shows its source, interval and validation error. Low-confidence areas produce a "verify" request, not a false warning. |
| Will it scale? | Grid, sources and facilities are parameterised by bounding box. Any Indian city with CAMS coverage and OSM works. |
| What is still required for real deployment? | Station data agreement (OpenAQ key or CPCB feed), seasonal validation, native-speaker review of Kannada text, field check of proposed sensor sites. |

## 6. Roadmap (deliberately not built)

1. Pollution-aware walking routes (OSMnx + exposure-weighted Dijkstra), suppressed when
   route differences are smaller than uncertainty.
2. XGBoost/LightGBM residual model once ≥1 season of station history exists.
3. Grounded LLM explanation layer (Qwen via Ollama) restricted to the evidence JSON.
4. Citizen low-cost sensor ingestion with automatic co-location calibration.
5. WhatsApp/SMS delivery of the advisory through a school or BBMP account.
6. Full Indian AQI (PM10, NO2, O3, CO) when multi-pollutant station data is available.

## 7. Honest limitations (say these on stage)

- CAMS global is about 45 km resolution, so at city scale it is nearly uniform. All local
  structure comes from stations and road density. The 1 km grid is display resolution,
  not validated accuracy.
- Without an OpenAQ key, station readings are simulated, and validation then
  demonstrates the pipeline, not real-world accuracy.
- Road density is an emissions *proxy*, not measured traffic. "Drivers" are indicators,
  not confirmed source attribution.
- The PM2.5 sub-index uses hourly estimates and rolling 24 h means. Official AQI requires
  CPCB completeness rules and at least three pollutants.
