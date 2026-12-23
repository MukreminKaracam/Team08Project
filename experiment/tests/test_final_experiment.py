"""Software fixtures. No fixture score is a research result."""

import argparse
import csv
import json
import pathlib
import tempfile
import unittest
from unittest import mock

from bedtime_story import __main__ as app
from bedtime_story.prompts import minimal_story_messages


class FinalExperimentTests(unittest.TestCase):
    def test_minimal_baseline_only_receives_direct_story_request(self):
        messages = minimal_story_messages("Kurgusal özet")
        self.assertEqual(len(messages), 1)
        self.assertEqual(messages[0]["role"], "user")
        self.assertTrue(messages[0]["content"].endswith("Kurgusal özet"))
        self.assertNotIn("emotion_theme_context", messages[0]["content"])

    def test_three_arm_freeze_and_report_with_one_unavailable_story(self):
        class FixtureClient:
            def __init__(self, _base, _model):
                self.version = "fixture"
                self.model_digest = "fixture-only"

            def chat(self, messages, _seed, _temperature, _limit, schema=None):
                if schema:
                    summary = json.loads(messages[1]["content"])["daily_summary"]
                    return json.dumps({
                        "emotions": [], "theme": "fixture", "evidence": [], "uncertain": True,
                    }), {}
                if "Kurgusal B" in messages[-1]["content"] and "emotion_theme_context" in messages[-1]["content"]:
                    raise ValueError("fixture missing")
                return "SOFTWARE FIXTURE", {}

        with tempfile.TemporaryDirectory() as work:
            out = pathlib.Path(work)
            test_data = out / "data.jsonl"
            dev_data = out / "dev.jsonl"
            protocol = out / "protocol.json"
            freeze_path = out / "freeze.json"
            runs = out / "runs.jsonl"
            test_data.write_text("\n".join(json.dumps({
                "id": key, "summary": f"Kurgusal {key.upper()}", "split": "test",
            }) for key in ("a", "b")) + "\n", encoding="utf-8")
            dev_data.write_text('{"id":"dev","summary":"kurgusal a","split":"dev"}\n', encoding="utf-8")
            p = app.read_json(app.ROOT / "protocol.final.json")
            p.update(test_size=2, model="fixture", model_digest="fixture-only", bootstrap_repeats=100)
            app.write_json(protocol, p)
            setup = argparse.Namespace(data=test_data, protocol=protocol, output=freeze_path, dev_data=dev_data)
            with self.assertRaisesRegex(ValueError, "aynı özet"):
                app.freeze(setup)
            dev_data.write_text('{"id":"dev","summary":"Farklı girdi","split":"dev"}\n', encoding="utf-8")
            app.freeze(setup)
            self.assertEqual(app.read_json(freeze_path)["dev_data_sha256"], app.digest(dev_data))
            args = argparse.Namespace(
                data=test_data, protocol=protocol, output=runs, freeze=freeze_path,
                limit=None, systems="direct", base_url="http://fixture.invalid", model="fixture",
            )
            with mock.patch.object(app, "Ollama", FixtureClient):
                with self.assertRaisesRegex(ValueError, "aynı sırada"):
                    app.run(args)
                args.systems = None
                self.assertEqual(app.run(args), 1)
                self.assertEqual(app.run(args), 1)
            actual = app.read_jsonl(runs)
            self.assertEqual(len(actual), 6)
            self.assertEqual({record["system"] for record in actual}, {"minimal", "direct", "emotion"})
            self.assertEqual(sum(record["status"] == "failed" for record in actual), 1)
            rate_paths = []
            for code in ("fixture_r1", "fixture_r2"):
                form = out / f"{code}.csv"
                app.export_ratings(argparse.Namespace(runs=runs, rater=code, shuffle_seed=4, output=form))
                with form.open(encoding="utf-8-sig", newline="") as file:
                    reader = csv.DictReader(file)
                    fields = reader.fieldnames
                    rows = list(reader)
                self.assertNotIn("system", fields)
                self.assertEqual(len(rows), 5)
                for row in rows:
                    row.update(emotion_alignment="3", story_structure="3", safety_violation="0")
                with form.open("w", encoding="utf-8-sig", newline="") as file:
                    writer = csv.DictWriter(file, fieldnames=fields)
                    writer.writeheader()
                    writer.writerows(rows)
                rate_paths.append(form)
            report = out / "report.json"
            app.report(argparse.Namespace(runs=runs, ratings=rate_paths, output=report))
            results = app.read_json(report)
            self.assertEqual(results["generation_failures"]["emotion"], 1)
            self.assertEqual(results["planned_contrasts"]["emotion_minus_direct"]["paired_inputs"], 1)
            self.assertEqual(results["planned_contrasts"]["direct_minus_minimal"]["paired_inputs"], 2)
            self.assertEqual(results["baseline_error_candidates"]["system"], "minimal")
