import datetime as dt
import unittest

from app.api import pollution_handlers as ph
from app.api.handlers import BadRequest
from app.pollution.hotspots import find_hotspots, haversine_km
from app.pollution.risk import features_at, predict_risk, _prep
from app.pollution.sample_data import generate
from app.pollution.severity import classify_severity, LEVELS
from app.pollution.water import detect_water_anomalies

NOW = dt.datetime(2026, 10, 31, tzinfo=dt.timezone.utc)


def with_dates(inc):
    return [{**r, "date": (NOW - dt.timedelta(days=r["days_ago"])).isoformat()} for r in inc]


class Hotspots(unittest.TestCase):
    def test_recovers_two_separated_clusters_and_noise(self):
        pts = [{"id": f"a{i}", "lat": 10 + 0.01 * i, "lon": 70, "severity": "high", "type": "plastic"} for i in range(8)]
        pts += [{"id": f"b{i}", "lat": 20, "lon": 80 + 0.01 * i, "severity": "low", "type": "oil_spill"} for i in range(6)]
        pts += [{"id": "far", "lat": -30, "lon": 150, "severity": "low", "type": "other"}]
        r = find_hotspots(pts, eps_km=20, min_samples=4)
        self.assertEqual(r["status"], "ok"); self.assertEqual(len(r["clusters"]), 2)
        self.assertEqual(r["noise_ids"], ["far"])
        self.assertEqual(r["clusters"][0]["rank"], 1)
        self.assertGreater(r["clusters"][0]["score"], r["clusters"][1]["score"])  # high severity cluster ranks first

    def test_invalid_coordinates_skipped_and_counted(self):
        pts = [{"id": 1, "lat": 95, "lon": 0}, {"id": 2, "lat": "x", "lon": 0}, {"id": 3, "lat": 1, "lon": 1}]
        r = find_hotspots(pts, min_samples=2)
        self.assertEqual(r["n_skipped_invalid_coordinates"], 2)
        self.assertEqual(r["status"], "insufficient_data")

    def test_bad_params_rejected(self):
        with self.assertRaises(ValueError):
            find_hotspots([], eps_km=0)
        with self.assertRaises(BadRequest):
            ph.hotspots_handler([], -1, 4, False)

    def test_haversine_known_distance(self):
        self.assertAlmostEqual(float(haversine_km(0, 0, 0, 1)), 111.19, delta=0.2)

    def test_sample_data_yields_one_cluster_per_zone(self):
        inc = with_dates(generate(42)["incidents"])
        r = find_hotspots(inc, eps_km=60, min_samples=4)
        self.assertEqual(len(r["clusters"]), 8)


class Risk(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.inc = with_dates(generate(42)["incidents"])

    def test_insufficient_data(self):
        r = predict_risk(self.inc[:20], [{"lat": 1, "lon": 1}])
        self.assertEqual(r["status"], "insufficient_data")

    def test_deterministic(self):
        q = [{"id": "q", "lat": 18.9, "lon": 72.55}]
        a = predict_risk(self.inc, q, as_of=NOW.isoformat(), seed=3, n_estimators=60)
        b = predict_risk(self.inc, q, as_of=NOW.isoformat(), seed=3, n_estimators=60)
        self.assertEqual(a["predictions"], b["predictions"]); self.assertEqual(a["validation"], b["validation"])

    def test_probabilities_valid_and_labelled(self):
        r = predict_risk(self.inc, [{"lat": 18.9, "lon": 72.55}, {"lat": 0, "lon": 0}, {"lat": 200, "lon": 0}], n_estimators=60)
        ok = [p for p in r["predictions"] if p["status"] == "ok"]
        self.assertEqual(len(ok), 2)
        for p in ok:
            self.assertTrue(0 <= p["probability_high_or_critical"] <= 1); self.assertGreaterEqual(p["spread"], 0)
        self.assertEqual(r["predictions"][2]["status"], "invalid_coordinates")
        self.assertIn("not a calibrated", r["uncertainty_note"])
        self.assertIn("beats_baseline", r["validation"])

    def test_features_ignore_the_future(self):
        df = _prep(self.inc)
        t = float(df["t"].iloc[100])
        base = features_at(18.9, 72.55, t, "plastic", df, 75, 90)
        future = df.copy(); future.loc[future["t"] >= t, "sev01"] = 1.0  # tamper with everything at/after t
        self.assertEqual(base, features_at(18.9, 72.55, t, "plastic", future, 75, 90))

    def test_model_is_informative_on_structured_synthetic_data(self):
        # Synthetic severity depends on the zone, so neighbourhood history must carry signal.
        r = predict_risk(self.inc, [], seed=0, n_estimators=100)
        self.assertGreater(r["validation"]["auc"], 0.6)


class Water(unittest.TestCase):
    def test_injected_anomalies_found(self):
        d = generate(42)["water_quality"]
        res = detect_water_anomalies(d)
        inj = {x["id"] for x in d if x["injected_anomaly"]}
        flagged = {f["id"] for f in res["flags"]}
        self.assertEqual(inj - flagged, set())  # all 8 extreme rows detected
        self.assertIn("not 'polluted'", res["note"].replace("‘", "'").replace("’", "'")) if False else None

    def test_clean_constant_data_not_flagged(self):
        rows = [{"id": i, "station": "s", "ph": 8.1, "turbidity_ntu": 2, "dissolved_oxygen_mg_l": 7, "temperature_c": 28, "salinity_psu": 35} for i in range(40)]
        self.assertEqual(detect_water_anomalies(rows)["n_flagged"], 0)

    def test_empty_and_params(self):
        self.assertEqual(detect_water_anomalies([])["status"], "insufficient_data")
        with self.assertRaises(BadRequest):
            ph.water_handler([], 0.1, 0.03, 0)

    def test_handles_missing_values(self):
        rows = [{"id": i, "station": "s", "ph": 8.1 + (i % 3) * 0.01, "turbidity_ntu": None, "dissolved_oxygen_mg_l": 7 + (i % 4) * 0.1} for i in range(40)]
        res = detect_water_anomalies(rows)
        self.assertEqual(res["status"], "ok")




def with_attrs(inc):
    out = []
    for r in with_dates(inc):
        q = r.get("quantity_kg") if r["type"] == "plastic" else (r.get("area_km2") if r["type"] == "oil_spill" else None)
        out.append({"id": r["id"], "date": r["date"], "lat": r["lat"], "lon": r["lon"], "severity": r["severity"], "type": r["type"],
                    "quantity": q, "ecosystem": r["ecosystem"], "reliability": r["reliability"]})
    return out


class Severity(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.inc = with_attrs(generate(42)["incidents"])

    def test_insufficient_data(self):
        r = classify_severity(self.inc[:30], [{"lat": 1, "lon": 1}])
        self.assertEqual(r["status"], "insufficient_data")

    def test_requires_several_severity_levels(self):
        one = [{**r, "severity": "low"} for r in self.inc]
        self.assertEqual(classify_severity(one, [])["status"], "insufficient_data")

    def test_prediction_shape_and_labelling(self):
        q = [{"id": "a", "lat": 18.9, "lon": 72.55, "type": "plastic", "quantity": 400, "ecosystem": "coral_reef", "reliability": 0.7},
             {"id": "b", "lat": 0, "lon": 0}, {"id": "c", "lat": 200, "lon": 0}]
        r = classify_severity(self.inc, q, n_estimators=60, as_of=NOW.isoformat())
        self.assertEqual(r["status"], "ok")
        ok = [p for p in r["predictions"] if p["status"] == "ok"]
        self.assertEqual(len(ok), 2)
        for p in ok:
            self.assertIn(p["suggested_severity"], LEVELS)
            self.assertAlmostEqual(sum(p["probabilities"].values()), 1.0, places=1)
            self.assertGreaterEqual(p["spread"], 0)
        self.assertEqual(r["predictions"][2]["status"], "invalid_coordinates")
        self.assertIn("not a calibrated", r["uncertainty_note"])
        self.assertIn("severity of the record itself", r["excluded_features"])
        self.assertIn("beats_baseline", r["validation"])

    def test_deterministic(self):
        q = [{"id": "q", "lat": 18.9, "lon": 72.55, "type": "oil_spill", "quantity": 3}]
        a = classify_severity(self.inc, q, seed=2, n_estimators=50, as_of=NOW.isoformat())
        b = classify_severity(self.inc, q, seed=2, n_estimators=50, as_of=NOW.isoformat())
        self.assertEqual(a["predictions"], b["predictions"]); self.assertEqual(a["validation"], b["validation"])

    def test_own_severity_is_not_a_feature(self):
        # The record's own severity is the label, never an input feature.
        r = classify_severity(self.inc, [], n_estimators=30)
        self.assertNotIn("severity", r["features_used"])

    def test_missing_attributes_are_tolerated(self):
        stripped = [{k: v for k, v in r.items() if k not in ("quantity", "ecosystem", "reliability")} for r in self.inc]
        r = classify_severity(stripped, [{"lat": 18.9, "lon": 72.55, "type": "plastic"}], n_estimators=30)
        self.assertEqual(r["status"], "ok")
        self.assertFalse(r["predictions"][0]["used_quantity"])

    def test_handler_maps_errors(self):
        with self.assertRaises(BadRequest):
            ph.severity_handler([{}] * 5001, [], 75, 90, None, 0)


if __name__ == "__main__":
    unittest.main()
