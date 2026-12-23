"""Software fixtures only: these are NOT model outputs or research results."""

import argparse
import csv
import json
import pathlib
import tempfile
import unittest
from unittest import mock

from bedtime_story import __main__ as app
from bedtime_story.prompts import story_messages


class ExperimentTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.temp.name)
        self.protocol = app.read_json(app.ROOT / "protocol.json")
        self.protocol["seeds"] = [17, 29]
        self.protocol["bootstrap_repeats"] = 100
        self.protocol_path = self.root / "protocol.json"
        app.write_json(self.protocol_path, self.protocol)
        self.data = self.root / "data.jsonl"
        self.rows = [
            {"id": "a", "summary": "Ayşe bugün üzüldü.", "split": "dev"},
            {"id": "b", "summary": "Deniz bugün sevindi.", "split": "dev"},
        ]
        self.save_data()

    def tearDown(self):
        self.temp.cleanup()

    def save_data(self):
        self.data.write_text("\n".join(json.dumps(r, ensure_ascii=False) for r in self.rows) + "\n", encoding="utf-8")

    def test_draft_dataset_is_loadable_and_is_not_test_data(self):
        rows = app.load_data(app.ROOT / "data/dev_draft.jsonl")
        self.assertEqual(len(rows), 20)
        self.assertTrue(all(r["split"] == "dev" and not r["human_reviewed"] for r in rows))

    def test_duplicate_or_mixed_split_is_rejected(self):
        self.rows[1]["summary"] = "  AYŞE bugün üzüldü. "
        self.save_data()
        with self.assertRaises(ValueError):
            app.load_data(self.data)
        self.rows[1]["summary"] = "Başka bir özet."
        self.rows[1]["split"] = "test"
        self.save_data()
        with self.assertRaises(ValueError):
            app.load_data(self.data)

    def test_primary_generation_instructions_are_identical(self):
        direct = story_messages("Özet", self.protocol)
        conditioned = story_messages("Özet", self.protocol, {"emotions": ["sevinç"]})
        self.assertEqual(direct[0], conditioned[0])
        self.assertEqual(json.loads(direct[1]["content"]), {"daily_summary": "Özet"})
        self.assertEqual(json.loads(conditioned[1]["content"])["daily_summary"], "Özet")

    def test_analysis_does_not_accept_fabricated_evidence(self):
        data = {"emotions": ["üzüntü"], "theme": "günlük deneyim", "evidence": ["üzüldü"], "uncertain": False}
        self.assertEqual(app.parse_analysis(json.dumps(data), "Ayşe bugün üzüldü."), data)
        data["evidence"] = ["annesini özledi"]
        with self.assertRaises(ValueError):
            app.parse_analysis(json.dumps(data), "Ayşe bugün üzüldü.")
        data["evidence"] = []
        with self.assertRaises(ValueError):
            app.parse_analysis(json.dumps(data), "Ayşe bugün üzüldü.")

    def test_test_generation_requires_unchanged_frozen_inputs(self):
        for row in self.rows:
            row["split"] = "test"
        self.save_data()
        output = self.root / "freeze.json"
        args = argparse.Namespace(data=str(self.data), protocol=str(self.protocol_path), output=str(output))
        with self.assertRaises(ValueError):
            app.freeze(args)
        self.protocol.update({"status": "fixed", "minimum_practical_difference": .3,
                              "model": "fixture-model", "model_digest": "fixture-digest",
                              "data_license": "software-test fixture only", "test_size": 2})
        app.write_json(self.protocol_path, self.protocol)
        app.freeze(args)
        manifest = app.read_json(output)
        app.check_freeze(manifest, self.data, self.protocol_path)
        self.rows[0]["summary"] = "Değiştirilen test girdisi."
        self.save_data()
        with self.assertRaises(ValueError):
            app.check_freeze(manifest, self.data, self.protocol_path)

    def test_failed_analysis_is_recorded_and_not_silently_retried(self):
        calls = []

        class BrokenAnalysisClient:
            def __init__(self, base_url, model):
                self.version = "fixture"
                self.model_digest = "fixture-digest"

            def chat(self, *args):
                calls.append(args)
                return 'not JSON', {"fixture": True}

        args = argparse.Namespace(data=str(self.data), protocol=str(self.protocol_path),
                                  freeze=None, limit=1, systems="emotion", base_url="http://fixture.invalid",
                                  model="fixture-model", output=str(self.root / "run.jsonl"))
        with mock.patch.object(app, "Ollama", BrokenAnalysisClient):
            self.assertEqual(app.run(args), 1)
            self.assertEqual(app.run(args), 1)
        self.assertEqual(len(calls), 2)  # One call per seed; resume makes no new calls.
        results = app.read_jsonl(args.output)
        self.assertEqual(len(results), 2)
        self.assertTrue(all(r["status"] == "failed" and r["story"] is None for r in results))

    def test_bootstrap_uses_inputs_and_requires_more_than_one_for_interval(self):
        self.assertIsNone(app.bootstrap_mean([2])["ci95"])
        first = app.bootstrap_mean([1, 3, 5], repeats=100, seed=3)
        self.assertEqual(first, app.bootstrap_mean([1, 3, 5], repeats=100, seed=3))
        self.assertEqual(first["mean"], 3)

    def test_blinded_rating_roundtrip_and_clustered_report(self):
        records = []
        provenance = {"fixture": "software test, not experimental data"}
        for row in self.rows:
            for system in ("direct", "emotion"):
                for seed in self.protocol["seeds"]:
                    records.append({"input_id": row["id"], "summary": row["summary"],
                                    "system": system, "seed": seed, "status": "ok",
                                    "split": "dev", "story": "SOFTWARE FIXTURE ONLY",
                                    "provenance": provenance, "protocol": self.protocol,
                                    "dataset_size": 2})
        runs = self.root / "runs.jsonl"
        runs.write_text("\n".join(json.dumps(r) for r in records), encoding="utf-8")
        ratings_paths = []
        for rater in ("one", "two"):
            dest = self.root / f"{rater}.csv"
            app.export_ratings(argparse.Namespace(runs=str(runs), rater=rater, shuffle_seed=4, output=str(dest)))
            with dest.open(encoding="utf-8-sig", newline="") as file:
                reader = csv.DictReader(file)
                fields = reader.fieldnames
                self.assertNotIn("system", fields)
                self.assertNotIn("seed", fields)
                rows = list(reader)
            for row in rows:
                row.update({"emotion_alignment": "3", "story_structure": "3", "safety_violation": "0"})
            with dest.open("w", encoding="utf-8-sig", newline="") as file:
                writer = csv.DictWriter(file, fieldnames=fields)
                writer.writeheader()
                writer.writerows(rows)
            ratings_paths.append(str(dest))
        out = self.root / "report.json"
        args = argparse.Namespace(runs=str(runs), ratings=ratings_paths, output=str(out))
        app.report(args)
        report = app.read_json(out)
        self.assertEqual(report["paired_differences"]["emotion_alignment"]["n_inputs"], 2)
        self.assertEqual(report["status"], "development_only")
        self.assertEqual(report["baseline_error_candidates"]["distinct_outputs"], 0)
        with self.assertRaises(ValueError):
            app.report(argparse.Namespace(runs=str(runs), ratings=[ratings_paths[0], ratings_paths[0]], output=str(out)))


if __name__ == "__main__":
    unittest.main()
