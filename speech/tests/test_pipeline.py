import json
from pathlib import Path
import tempfile
import unittest
import numpy as np
import soundfile as sf
from bedtime_tts import normalize_text, prepare_reference, split_text, synthesize


class PipelineTests(unittest.TestCase):
    def test_long_turkish_text_is_lossless_and_bounded(self):
        text = "Çığ, ışık ve gökyüzü. " + "Ayşe arkadaşını düşündü " * 35 + "İyi geceler!"
        parts = split_text(text, 80)
        self.assertEqual(" ".join(parts), normalize_text(text))
        self.assertTrue(all(len(x) <= 80 for x in parts))

    def test_empty_and_oversized_word_rejected(self):
        for text in ["  ", "a" * 221]:
            with self.assertRaises(ValueError):
                split_text(text)

    def test_reference_resampling_and_silence_rejection(self):
        with tempfile.TemporaryDirectory() as folder:
            source, out = Path(folder) / "in.wav", Path(folder) / "out.wav"
            tone = 0.15 * np.sin(2 * np.pi * 180 * np.arange(4 * 16000) / 16000)
            sf.write(source, np.column_stack([tone, tone]), 16000)
            info = prepare_reference(source, out)
            audio, sr = sf.read(out)
            self.assertEqual(sr, 24000)
            self.assertEqual(audio.ndim, 1)
            self.assertAlmostEqual(len(audio) / sr, 4)
            self.assertEqual(info["channels"], 2)
            sf.write(source, np.zeros(64000), 16000)
            with self.assertRaises(ValueError):
                prepare_reference(source, out)

    def test_dry_run_and_no_overwrite(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            text = root / "text.txt"
            text.write_text("İyi geceler. Tatlı rüyalar.", encoding="utf-8")
            result = synthesize(text, root / "out", dry_run=True)
            self.assertEqual(result["segment_count"], 2)
            self.assertFalse((root / "out/story.wav").exists())
            self.assertEqual(json.loads((root / "out/manifest.json").read_text(encoding="utf-8"))["status"], "text_prepared")
            with self.assertRaises(ValueError):
                synthesize(text, root / "out", dry_run=True)

    def test_missing_consent_before_model_load(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            text = root / "text.txt"
            text.write_text("İyi geceler.", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "consent"):
                synthesize(text, root / "out", speaker_wav=root / "parent.wav")


if __name__ == "__main__":
    unittest.main()
