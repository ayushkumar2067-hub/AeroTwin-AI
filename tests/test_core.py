"""Run:  .venv\\Scripts\\python -m unittest discover -s tests -v"""
import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from backend import alerts, optimizer, sources, validation  # noqa: E402
from backend.engine import Engine  # noqa: E402
from backend.spatial import GPModel, wind_unit  # noqa: E402


class TestAQI(unittest.TestCase):
    def test_breakpoints(self):
        for c, si in [(0, 0), (30, 50), (60, 100), (90, 200), (120, 300), (250, 400), (380, 500), (999, 500)]:
            self.assertEqual(alerts.pm25_subindex(c), si, c)

    def test_interpolation_inside_band(self):
        self.assertEqual(alerts.pm25_subindex(45), 75)

    def test_negative_rejected(self):
        with self.assertRaises(ValueError):
            alerts.pm25_subindex(-1)

    def test_categories(self):
        self.assertEqual(alerts.category(50), "Good")
        self.assertEqual(alerts.category(101), "Moderately polluted")
        self.assertEqual(alerts.category(450), "Severe")

    def test_other_pollutant_breakpoints(self):
        # band edges from the CPCB National AQI table
        for pol, c, si in [("pm10", 100, 100), ("pm10", 250, 200), ("no2", 80, 100), ("no2", 180, 200),
                           ("o3", 100, 100), ("o3", 168, 200), ("co", 2.0, 100), ("co", 10, 200), ("so2", 380, 200)]:
            self.assertEqual(alerts.subindex(pol, c), si, (pol, c))

    def test_aqi_is_the_worst_subindex_and_needs_three(self):
        a = alerts.aqi({"pm25": 47, "pm10": 25, "o3": 106})
        self.assertEqual((a["aqi"], a["main"], a["complete"]), (106, "o3", True))
        self.assertFalse(alerts.aqi({"pm25": 47, "pm10": 25})["complete"])
        self.assertFalse(alerts.aqi({"no2": 30, "o3": 40, "co": 20})["complete"])  # needs PM2.5 or PM10

    def test_windows(self):
        self.assertEqual(alerts._windows([0, 1, 1, 0, 1]), [(1, 2), (4, 4)])


class TestGP(unittest.TestCase):
    def setUp(self):
        self.xy = np.array([[0, 0], [5, 0], [0, 5], [5, 5]], float)
        self.r = np.array([0.2, -0.1, 0.0, 0.3])
        self.gp = GPModel(ell=4.0, eta=0.01, sigma2=0.05)

    def test_interpolates_at_stations(self):
        m, v = self.gp.predict(self.xy, self.r, None, self.xy)
        np.testing.assert_allclose(m, self.r, atol=0.02)

    def test_uncertainty_grows_with_distance(self):
        _, v = self.gp.predict(self.xy, self.r, None, np.array([[0.2, 0.2], [20, 20]]))
        self.assertLess(v[0], v[1])
        self.assertLessEqual(v[1], self.gp.sigma2 * 1.6)

    def test_wind_anisotropy_stretches_along_wind(self):
        g = GPModel(ell=3.0, aniso=2.5)
        w = wind_unit(270, 4.0)  # wind from west -> transport toward east
        a = np.array([[0.0, 0.0]])
        east, north = np.array([[4.0, 0.0]]), np.array([[0.0, 4.0]])
        self.assertGreater(g.corr(a, east, w)[0, 0], g.corr(a, north, w)[0, 0])

    def test_calm_is_isotropic(self):
        self.assertIsNone(wind_unit(90, 0.3))

    def test_fit_selects_candidate(self):
        rng = np.random.default_rng(0)
        slices = [(self.xy, rng.normal(0, 0.2, 4), None) for _ in range(10)]
        g = GPModel().fit(slices)
        self.assertIn(g.ell, GPModel.ELLS)
        self.assertTrue(np.isfinite(g.loglik))


class TestPipeline(unittest.TestCase):
    """End-to-end on the committed offline snapshot (no network needed)."""

    @classmethod
    def setUpClass(cls):
        raw, prov = sources.load_all(refresh=False, log=lambda *a: None)
        cls.E = Engine(raw, prov)

    def test_frames_are_ordered_and_finite(self):
        E = self.E
        self.assertEqual(E.f_med.shape[1], E.grid.n)
        for a in (E.f_med, E.f_lo, E.f_hi, E.f_evid):
            self.assertTrue(np.isfinite(a).all())
        self.assertTrue((E.f_lo <= E.f_med + 1e-9).all() and (E.f_med <= E.f_hi + 1e-9).all())
        self.assertTrue((E.f_med > 0).all())

    def test_stale_snapshot_keeps_forecast(self):
        from backend.stations import now_index
        times = [f"2026-01-0{d}T{h:02d}:00" for d in range(1, 6) for h in range(24)]
        self.assertEqual(times[now_index(times, "2026-01-02T05:30:00+00:00")], "2026-01-02T05:00")

    def test_no_future_observations(self):
        E = self.E
        self.assertTrue(np.isnan(E.st["obs"][:, E.i0 + 1:]).all())

    def test_forecast_uncertainty_non_decreasing(self):
        self.assertTrue((np.diff(self.E.sd_h[1:]) >= -1e-12).all())

    def test_loso_beats_regional_and_is_calibrated(self):
        v = validation.loso(self.E)
        m = v["models"]
        self.assertLess(m["AeroTwin (trend + wind-aware GP)"]["mae"], m["Raw CAMS regional"]["mae"])
        self.assertGreater(v["interval_coverage_90"], 75)
        self.assertLessEqual(v["interval_coverage_90"], 100)

    def test_planner_beats_naive(self):
        p = optimizer.plan(self.E, K=3)
        self.assertEqual(len(p["sites"]), 3)
        self.assertGreaterEqual(p["ewu_reduction_pct"], p["naive_reduction_pct"])
        gains = [s["gain_pct"] for s in p["sites"]]
        self.assertTrue(all(g > 0 for g in gains))
        self.assertTrue(all(r <= 1.0 + 1e-6 for r in p["sd_ratio_after"]))  # sensors never add uncertainty
        c = p["curve"]["plan"]
        self.assertEqual(len(c), 15)
        self.assertAlmostEqual(c[2], p["ewu_reduction_pct"], delta=0.15)  # the curve's 3rd point is this plan
        self.assertTrue(all(b >= a for a, b in zip(c, c[1:])))             # more sensors never remove less

    def test_alerts_structure(self):
        a = alerts.build_alerts(self.E)
        cells = [x["cell"] for x in a["alerts"]]
        self.assertEqual(len(cells), len(set(cells)), "one alert per location")
        for x in a["alerts"][:20]:
            self.assertIn(x["tier"], ("WARNING", "VERIFY"))
            self.assertGreater(x["lead_h"], 0)
            self.assertTrue(x["advisory"]["en"] and x["advisory"]["kn"])

    def test_warning_tiers_follow_the_chance_and_agree_with_the_episode(self):
        a = alerts.build_alerts(self.E)
        for x in a["alerts"]:
            if x["tier"] == "WARNING":
                self.assertGreaterEqual(x["chance"], 0.5)
                self.assertGreater(x["peak"], 60)
            else:
                self.assertTrue(0.05 <= x["chance"] < 0.5)
        if a["episode"]:  # most of the city likely above 60 -> the schools there must be warned too
            self.assertGreater(a["counts"]["WARNING"], 0)

    def test_measured_mode_keeps_no_readings_after_the_issue_hour(self):
        from backend import stations as ST
        E = self.E
        times = E.times
        i0 = ST.now_index(times, (E.prov.get("cams") or {}).get("retrieved_at"))
        lats = [12.91, 12.95, 12.98, 13.03, 12.94, 13.00]
        lons = [77.60, 77.54, 77.57, 77.59, 77.68, 77.66]
        real = []
        for j, (la, lo) in enumerate(zip(lats, lons)):
            # only the first station reports in the last three hours, so the issue hour moves back
            last = i0 if j == 0 else i0 - 3
            real.append({"name": f"S{j}", "lat": la, "lon": lo, "provider": "test",
                         "series": {times[t]: 30.0 + j for t in range(i0 - 72, last + 1)}})
        cams_at = lambda la, lo: np.full((len(np.atleast_1d(la)), len(times)), 20.0)
        st = ST.build({"openaq": {"stations": real}}, E.grid, cams_at, times,
                      (E.prov.get("cams") or {}).get("retrieved_at"))
        self.assertEqual(st["mode"], "measured")
        self.assertEqual(st["i0"], i0 - 3)
        self.assertTrue(np.isnan(st["obs"][:, st["i0"] + 1:]).all())

    def test_simulation_recipe_adds_up(self):
        from backend.stations import recipe
        E = self.E
        if E.st["mode"] != "simulated":
            self.skipTest("real station data")
        for s in range(len(E.st["names"])):
            t = max(t for t in range(E.i0 + 1) if not np.isnan(E.st["obs"][s, t]))
            steps, total = recipe(E.st["sim"], s, t)
            self.assertAlmostEqual(sum(x["ug"] for x in steps), total, delta=0.05)
            self.assertAlmostEqual(total, E.st["obs"][s, t], delta=0.06)  # the reading is rounded to 0.1

    def test_loso_trace_matches_mae(self):
        v = validation.loso(self.E)
        for p in v["per_station"]:
            if p["n"]:
                mae = np.mean([abs(r[2] - r[1]) for r in p["trace"]])
                self.assertAlmostEqual(mae, p["mae"], delta=0.1)
                self.assertTrue(all(r[3] <= r[2] <= r[4] for r in p["trace"]))


class TestApi(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from backend import api
        api.rebuild(refresh=False)
        cls.api = api

    def test_search_finds_a_station(self):
        hits = self.api.search("silk")
        self.assertTrue(hits and hits[0]["kind"] == "station" and hits[0]["name"] == "Silk Board")
        self.assertEqual(self.api.search("a"), [])

    def test_every_square_has_a_place_name(self):
        e = self.api.E()
        self.assertEqual(len(e.cell_where), e.grid.n)
        self.assertTrue(all(w["label"] for w in e.cell_where))
        if e.places:
            self.assertGreater(len({w["label"] for w in e.cell_where}), e.grid.n // 3)  # names differ across the city
        g = self.api.grid()
        self.assertEqual(len(g["names"]), e.grid.n)

    def test_search_finds_an_area(self):
        if not self.api.E().places:
            self.skipTest("no place names")
        hits = self.api.search("indiranagar")
        self.assertTrue(any(h["kind"] == "area" for h in hits))

    def test_simulation_payload(self):
        s = self.api.simulation()
        self.assertEqual(len(s["stations"]), 13)
        self.assertEqual(len(s["cams_now"]), self.api.E().grid.n)
        if s["mode"] == "simulated":
            self.assertIn("road_effect_b1", s["truth"])
            self.assertNotIn("seed", s["truth"])

    def test_cell_24h_index_follows_the_hour(self):
        e = self.api.E()
        c = self.api.cell(300, k=e.k0)
        self.assertAlmostEqual(c["pm25_24h"], float(e.f_med[e.k0 - 23:e.k0 + 1, 300].mean()), delta=0.06)


if __name__ == "__main__":
    unittest.main()
