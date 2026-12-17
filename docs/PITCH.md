# AeroTwin AI: Pitch, Demo Script and Judge Q&A

## 30-second pitch

Our 702 km² study area of central Bengaluru has 13 CPCB PM2.5 stations. Our model measures how
far each station's information reaches, and the answer is about 2 km. So **82% of the city is
a monitoring blind spot**, and every AQI app quietly fills it with a guess.

AeroTwin AI fills it **honestly**. For every 1 km square it gives a 48-hour PM2.5 forecast *with a
range*. It warns schools and hospitals only when the evidence supports it, and when it doesn't, it
asks for a spot check instead of crying wolf. Then it answers the question no AQI app answers:
**where should the city put its next sensors?** On today's data, our three sites remove **5× more
blind-spot risk** than putting sensors where pollution is highest.

It runs on free open data, on a laptop, today.

## Why it is innovative (say these)

1. **Uncertainty is the product, not a footnote.** One machine-learning model (Gaussian-process
   regression, called kriging in geostatistics) gives both the estimate and its error bar, and it is validated: the 90% intervals
   contain the held-out truth 86.5% of the time.
2. **Wind-aware correlation fitted from data.** The correlation can stretch along the wind
   direction, and how much is chosen by maximum likelihood, not hand-tuned. On the saved data
   the likelihood chose no stretch, and we say so rather than force one.
3. **Sensor siting by information gain, weighted by who breathes it.** The planner picks the sites
   that remove the most uncertainty about children and patients, and proves it against the naive rule.
4. **Two-tier warnings.** WARNING when going over the standard is likely; VERIFY when it is only possible.
   That reduces false alarms, the main reason people stop trusting alerts.
5. **Every number is explained.** Drivers (regional, calibration, roads, local), provenance,
   validation and limitations all appear in the app.

## Why it is feasible in real life (say these)

| Question | Answer |
|---|---|
| Hardware? | None needed. It uses existing stations plus free CAMS and OSM data. |
| Cost to run? | One small server; the whole model fits in under a second. |
| Who uses it? | KSPCB/BBMP environment cells, school administrators, hospitals. |
| Who pays for sensors? | NCAP (National Clean Air Programme) already funds city monitoring. We turn that budget into a ranked, justified site list. |
| How does the advisory reach a school? | A copy-ready English and Kannada message; next step is WhatsApp/SMS via a BBMP account. |
| Other cities? | Change one bounding box. Any city with CAMS coverage and OSM data works. |
| Without internet? | The model keeps running on a built-in snapshot of its data. The map itself still needs internet for its tiles. |

## 5-minute demo script

The figures below are from the saved snapshot (16 Dec 2026, issued 11:30 IST); `python -m
backend.report` prints them. The live site moves to a new forecast every hour, so to demo these
exact figures run it locally with `$env:AEROTWIN_LIVE = "0"`.

1. **Open the app (0:00).** "13 dots are stations. Faded squares mean we have little local
   evidence. Look at the tile: **82% blind spot**."
2. **Switch to Uncertainty (0:30).** "This is what other apps hide. Dark purple: no station
   within the 2 km correlation range our model measured."
3. **Click a square near Silk Board (1:00).** "About 50 µg/m³, range 45–57. The bar shows why: regional
   background, plus a road-proximity uplift. These are indicators, not blame. And here is the
   72-hour timeline with its band."
4. **Press play / drag to Friday morning (1:45).** "CAMS sees a regional episode coming. Our
   forecast band widens as lead time grows, because the forecast error is measured, not guessed."
5. **Warnings tab (2:30).** "One city-wide bulletin first, so KSPCB doesn't get 500 alerts. Then
   locations: WARNING versus VERIFY. Copy the Kannada advisory for a school principal."
6. **Sensor planner, K=3, Plan (3:15).** "Three sites remove 10.5% of exposure-weighted
   uncertainty, against 2% for the obvious choice. About 5× better for the same ₹1.8 lakh
   (assumed cost). The map updates to show uncertainty after deployment."
7. **Model card (4:00).** "Hide a station and predict it: we beat IDW and raw CAMS. Backtest by
   lead time: we beat persistence and CAMS. And this banner says the stations are simulated.
   Add an OpenAQ key and the same code runs on real CPCB data."
8. **Close (4:40).** "Observe, estimate, quantify uncertainty, forecast, warn, close the blind
   spots."

## Hard questions and honest answers

**"Where is the AI?"**
In the model. A Gaussian process is a machine-learning model: it learns from the station readings
how pollution is correlated across the city, then predicts every square no station covers, with a
range. The trend, how fast the forecast's local correction fades, and the forecast error at each
lead time are learned from data too, and the model is tested on stations it never saw. The sensor
planner is the active-learning idea: measure where the model is least sure. We chose not to use a
neural network: with 13 stations it would overfit, and it could not give honest ranges.

**"Your stations are simulated, so your accuracy means nothing."**
Correct, and the app says so in a banner. The simulation uses the real CAMS field and real roads
and has known true parameters, so we can check that the model recovers them. It recovers the
calibration offset almost exactly (0.152 vs 0.15) and underestimates the road effect (0.37 vs
0.55), which is the conservative direction. Real accuracy needs the OpenAQ key, and the code path
already exists.

**"CAMS is 45 km. How can you claim 1 km?"**
We don't. The 1 km grid is display resolution. Local detail comes from stations and road
density, and the uncertainty layer shows exactly where that detail is weak.

**"Why not deep learning or XGBoost?"**
With 13 stations, a 2-parameter trend plus a GP generalises better and gives calibrated
intervals. XGBoost is on the roadmap for when a season of data exists.

**"Is road density really traffic?"**
No, it is a proxy. That is why the drivers are labelled "indicators, not confirmed sources", and
the hotspot action is "inspect", not "fine".

**"Why only 10% reduction from 3 sensors?"**
Because pollution decorrelates within about 2 km here, each sensor informs a small area.
That is itself a planning insight: Bengaluru needs a denser low-cost network, and this tool
decides which squares come first.

**"Is the Kannada correct?"**
It is template text and is flagged for native-speaker review before deployment.

## Team split for the remaining hours (suggested)

- Data/ML: get an OpenAQ key, rerun on real data, update the Model card numbers on the slides.
- Frontend: rehearse the demo path; screenshot each step as a backup.
- Pitch: build 5 slides from this file: problem, blind-spot map, innovation, demo, feasibility.
- Everyone: rehearse the hard questions above.
