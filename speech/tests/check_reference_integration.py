"""Manual GPU integration check with GENERATED audio, never a parent-voice score.

Run from the project root after the short stock-voice demo. This intentionally
does not claim speaker consent or parent similarity for the generated fixture.
"""
import json
import os
from pathlib import Path
import sys
import time

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
for key, folder in [("TTS_HOME", "tts"), ("HF_HOME", "huggingface"),
                    ("TORCH_HOME", "torch"), ("NUMBA_CACHE_DIR", "numba")]:
    os.environ.setdefault(key, str(ROOT / ".cache" / folder))
os.environ["COQUI_TOS_AGREED"] = "1"

import numpy as np
import soundfile as sf
import torch
from TTS.api import TTS
from bedtime_tts import MODEL, prepare_reference

source = ROOT / "output/audio/smoke_demo02/story.wav"
destination = ROOT / "tmp/reference_integration"
destination.mkdir(parents=True, exist_ok=True)
metadata = prepare_reference(source, destination / "reference.wav")
engine = TTS(MODEL).to("cuda")
model = engine.synthesizer.tts_model
start = time.perf_counter()
latent, embedding = model.get_conditioning_latents(audio_path=[str(destination / "reference.wav")])
with torch.inference_mode():
    result = model.inference("Şimdi yumuşacık yastığında dinlenme zamanıydı.", "tr", latent,
                             embedding, speed=0.95, enable_text_splitting=False)
audio = np.asarray(result["wav"])
assert audio.size > 2400 and np.isfinite(audio).all()
sf.write(destination / "synthetic_reference_output.wav", audio, 24000, subtype="PCM_16")
report = {"status": "passed", "reference_kind": "generated_stock_voice_fixture",
          "parent_voice_test": False, "quality_or_similarity_evaluated": False,
          "conditioning_and_synthesis_s": time.perf_counter() - start,
          "audio_duration_s": len(audio) / 24000, "reference": metadata}
(destination / "result.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
print(json.dumps(report, indent=2))
