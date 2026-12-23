import json
from pathlib import Path
import tempfile
import unittest
import numpy as np
import soundfile as sf
from whisper_check import check, normalize_for_scoring, score_segment, summarize


class FakeTranscriber:
    """Returns scripted transcripts instead of running Whisper."""
    model_id = "fake"

    def __init__(self, outputs):
        self.all = list(outputs)
        self.outputs = list(outputs)

    def __call__(self, audio, long_form=False):
        return " ".join(self.all) if long_form else self.outputs.pop(0)


def make_run(root: Path, texts, status="complete"):
    segments = []
    for i, text in enumerate(texts):
        wav = root / f"segment_{i:03d}.wav"
        sf.write(wav, np.zeros(24000, dtype="float32"), 24000)
        segments.append({"id": i, "text": text, "audio_path": str(wav), "start_s": i, "end_s": i + 1})
    sf.write(root / "story.wav", np.zeros(24000 * len(texts), dtype="float32"), 24000)
    manifest = {"status": status, "segments": segments, "audio_path": str(root / "story.wav"),
                "text_sha256": "x", "audio_sha256": "y", "voice_mode": "stock_demo"}
    (root / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")


class WhisperCheckTests(unittest.TestCase):
    def test_turkish_normalization(self):
        self.assertEqual(normalize_for_scoring("İyi geceler, IŞIK!"), "iyi geceler ışık")
        self.assertEqual(normalize_for_scoring("Deniz'ın kalemi"), normalize_for_scoring("Denizın Kalemi."))
        self.assertEqual(normalize_for_scoring("“Tamam,” dedi — yarın."), "tamam dedi yarın")
        self.assertEqual(normalize_for_scoring("Kâğıt"), "kağıt")

    def test_wer_counts_and_word_lists(self):
        s = score_segment("Deniz mavi kalemi aldı", "Deniz kalemi aldı", 0.15)
        self.assertEqual(s["word_errors"]["ref_len"], 4)
        self.assertAlmostEqual(s["wer"], 0.25)
        self.assertEqual(s["deleted_words"], ["mavi"])
        self.assertIn("wer_above_threshold", s["flags"])
        s = score_segment("Deniz uyudu", "Deniz yine uyudu", 0.15)
        self.assertEqual(s["inserted_words"], ["yine"])
        s = score_segment("mavi kalem", "mavi kale", 0.15)
        self.assertEqual(s["substitutions"], [["kalem", "kale"]])
        self.assertAlmostEqual(s["cer"], 1 / 10)

    def test_perfect_match_not_flagged_and_corpus_wer(self):
        a = score_segment("İyi geceler.", "iyi geceler", 0.15)
        b = score_segment("Tatlı rüyalar Deniz", "Tatlı rüya Deniz", 0.15)
        self.assertEqual(a["wer"], 0.0)
        self.assertFalse(a["needs_listening_review"])
        a["id"], b["id"] = 0, 1
        summary = summarize([a, b])
        self.assertAlmostEqual(summary["corpus_wer"], 1 / 5)  # summed errors / summed words
        self.assertEqual(summary["flagged_segment_ids"], [1])

    def test_repetition_and_empty_flags(self):
        rep = score_segment("iyi geceler", "iyi geceler iyi geceler iyi geceler", 0.15)
        self.assertIn("possible_repetition_or_hallucination", rep["flags"])
        self.assertIn("repeated_phrase", rep["flags"])
        self.assertIn("empty_transcript", score_segment("iyi geceler", "", 0.15)["flags"])

    def test_check_writes_results_and_refuses_overwrite(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            make_run(root, ["İyi geceler.", "Tatlı rüyalar."])
            result = check(root, FakeTranscriber(["iyi geceler", "tatlı rüyalar"]))
            self.assertEqual(result["summary"]["corpus_wer"], 0.0)
            self.assertEqual(result["full_story"]["wer"], 0.0)
            saved = json.loads((root / "whisper_results.json").read_text(encoding="utf-8"))
            self.assertEqual(saved["summary"]["segment_count"], 2)
            self.assertEqual(json.loads((root / "manifest.json").read_text(encoding="utf-8"))["status"], "complete")
            with self.assertRaises(ValueError):
                check(root, FakeTranscriber(["a", "b"]))

    def test_incomplete_manifest_rejected(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            make_run(root, ["İyi geceler."], status="text_prepared")
            with self.assertRaisesRegex(ValueError, "complete"):
                check(root, FakeTranscriber(["x"]))


if __name__ == "__main__":
    unittest.main()
