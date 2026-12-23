"""Turkish XTTS-v2 narration; no training, no LLM or Whisper calls."""
from __future__ import annotations

import argparse
import hashlib
import importlib.metadata
import json
import os
from pathlib import Path
import platform
import random
import re
import time
import unicodedata

ROOT = Path(__file__).resolve().parent
MODEL = "tts_models/multilingual/multi-dataset/xtts_v2"


def normalize_text(text: str) -> str:
    text = unicodedata.normalize("NFC", text).replace("\ufeff", "")
    return re.sub(r"\s+", " ", text).strip()


def split_text(text: str, max_chars: int = 180) -> list[str]:
    """Preserve every word; split long sentences only at whitespace."""
    if not 40 <= max_chars <= 220:
        raise ValueError("max_chars must be between 40 and 220")
    text = normalize_text(text)
    if not text:
        raise ValueError("Hikâye metni boş.")
    chunks = []
    for sentence in re.split(r'(?<=[.!?…])\s+', text):
        current = ""
        for word in sentence.split():
            if len(word) > max_chars:
                raise ValueError("Tek bir sözcük sınırı aşıyor; metni kontrol edin.")
            candidate = (current + " " + word).strip()
            if len(candidate) > max_chars:
                chunks.append(current)
                current = word
            else:
                current = candidate
        if current:
            chunks.append(current)
    assert " ".join(chunks) == text
    return chunks


def file_hash(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(block)
    return h.hexdigest()


def write_json(path: Path, data: dict):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def prepare_reference(path: Path, destination: Path) -> dict:
    import numpy as np
    import soundfile as sf
    from scipy.signal import resample_poly
    from math import gcd

    audio, sr = sf.read(path, dtype="float32", always_2d=True)
    if not len(audio) or not np.isfinite(audio).all():
        raise ValueError("Referans ses boş veya geçersiz.")
    duration = len(audio) / sr
    if not 3 <= duration <= 60:
        raise ValueError("Referans 3–60 saniye olmalı; temiz 6–15 saniye önerilir.")
    peak = float(np.max(np.abs(audio)))
    rms = float(np.sqrt(np.mean(audio ** 2)))
    clipping = float(np.mean(np.abs(audio) >= 0.999))
    if rms < 0.0001:
        raise ValueError("Referans sessiz veya çok düşük seviyeli.")
    if clipping > 0.01:
        raise ValueError("Referansın yüzde birinden fazlası kırpılmış; yeniden kaydedin.")
    mono = audio.mean(axis=1)
    if float(np.sqrt(np.mean(mono ** 2))) < 0.0001:
        raise ValueError("Stereo kanallar mono dönüşümünde birbirini söndürüyor.")
    target = 24000
    if sr != target:
        divisor = gcd(sr, target)
        mono = resample_poly(mono, target // divisor, sr // divisor).astype("float32")
    # Limit peaks only; do not amplify noise or claim a loudness normalization.
    mono /= max(1.0, float(np.max(np.abs(mono))) / 0.95)
    sf.write(destination, mono, target, subtype="PCM_16")
    return {"sha256": file_hash(path), "duration_s": duration, "sample_rate": sr,
            "channels": int(audio.shape[1]), "peak": peak, "rms": rms,
            "clipping_fraction": clipping, "prepared_path": str(destination.resolve()),
            "note": "Signal checks only; speaker identity, noise and consent are not verified."}


def synthesize(text_file: Path, output_dir: Path, *, speaker_wav=None,
               demo_speaker=None, device="auto", seed=42, max_chars=180,
               pause_ms=300, speed=0.95, consent=False, accept_model_license=False,
               dry_run=False) -> dict:
    if not 0 <= pause_ms <= 3000 or not 0.8 <= speed <= 1.2:
        raise ValueError("pause_ms: 0–3000; speed: 0.8–1.2 olmalı.")
    text = normalize_text(Path(text_file).read_text(encoding="utf-8-sig"))
    chunks = split_text(text, max_chars)
    output_dir = Path(output_dir).resolve()
    if output_dir.exists() and any(output_dir.iterdir()):
        raise ValueError("Çıktı klasörü dolu; yeni bir klasör seçin.")
    if not dry_run:
        if bool(speaker_wav) == bool(demo_speaker):
            raise ValueError("Bir ebeveyn kaydı veya demo konuşmacısı seçin.")
        if speaker_wav and not consent:
            raise ValueError("Ebeveyn kaydı için kullanım iznini --consent ile belirtin.")
        if not accept_model_license:
            raise ValueError("XTTS CPML koşullarını okuyup --accept-model-license kullanın.")
        if speaker_wav and not Path(speaker_wav).is_file():
            raise ValueError("Referans ses dosyası bulunamadı.")
    output_dir.mkdir(parents=True, exist_ok=True)
    manifest = {"schema_version": 1, "status": "text_prepared" if dry_run else "running",
                "model": MODEL, "language": "tr", "seed": seed, "speed": speed,
                "pause_ms": pause_ms, "text_sha256": hashlib.sha256(text.encode()).hexdigest(),
                "text_characters": len(text), "text_words": len(text.split()),
                "segment_count": len(chunks), "segments": [],
                "voice_mode": "parent_reference" if speaker_wav else "stock_demo",
                "speaker_consent_declared": consent, "parent_listening_approval": "pending",
                "whisper_status": "not_run", "python": platform.python_version()}
    (output_dir / "story.txt").write_text(text, encoding="utf-8")
    manifest["segments"] = [{"id": i, "text": part} for i, part in enumerate(chunks)]
    write_json(output_dir / "manifest.json", manifest)
    if dry_run:
        return manifest
    try:
        # All caches stay local to this project. No parent audio is uploaded.
        for key, folder in [("TTS_HOME", "tts"), ("HF_HOME", "huggingface"),
                            ("TORCH_HOME", "torch"), ("NUMBA_CACHE_DIR", "numba")]:
            os.environ.setdefault(key, str(ROOT / ".cache" / folder))
        os.environ["COQUI_TOS_AGREED"] = "1"
        import numpy as np
        import soundfile as sf
        import torch
        from TTS.api import TTS
        random.seed(seed)
        np.random.seed(seed)
        torch.manual_seed(seed)
        if device == "auto":
            device = "cuda" if torch.cuda.is_available() else "cpu"
        if device == "cuda" and not torch.cuda.is_available():
            raise ValueError("CUDA kullanılamıyor; --device cpu deneyin.")
        manifest["device"] = device
        manifest["hardware"] = torch.cuda.get_device_name(0) if device == "cuda" else platform.processor()
        manifest["versions"] = {name: importlib.metadata.version(name)
                                for name in ["coqui-tts", "torch", "torchaudio", "transformers", "soundfile", "numpy"]}
        started = time.perf_counter()
        reference = None
        if speaker_wav:
            reference = output_dir / "reference_prepared.wav"
            manifest["reference"] = prepare_reference(Path(speaker_wav), reference)
        t0 = time.perf_counter()
        engine = TTS(MODEL).to(device)
        model = engine.synthesizer.tts_model
        sr = int(model.config.audio.output_sample_rate)
        manifest["model_load_s"] = time.perf_counter() - t0
        t0 = time.perf_counter()
        if reference:
            latent, embedding = model.get_conditioning_latents(audio_path=[str(reference)])
        else:
            speakers = model.speaker_manager.speakers
            if demo_speaker not in speakers:
                raise ValueError("Bilinmeyen demo konuşmacısı: " + str(demo_speaker))
            latent = speakers[demo_speaker]["gpt_cond_latent"]
            embedding = speakers[demo_speaker]["speaker_embedding"]
            manifest["demo_speaker"] = demo_speaker
        if device == "cuda":
            torch.cuda.synchronize()
        manifest["conditioning_s"] = time.perf_counter() - t0
        pieces = []
        position = 0
        synthesis_s = 0.0
        for entry in manifest["segments"]:
            t0 = time.perf_counter()
            with torch.inference_mode():
                result = model.inference(entry["text"], "tr", latent, embedding,
                                         speed=speed, enable_text_splitting=False)
            if device == "cuda":
                torch.cuda.synchronize()
            elapsed = time.perf_counter() - t0
            samples = np.asarray(result["wav"], dtype=np.float32).reshape(-1)
            if not len(samples) or not np.isfinite(samples).all():
                raise ValueError("Model boş/geçersiz ses üretti.")
            samples /= max(1.0, float(np.max(np.abs(samples))) / 0.98)
            filename = f"segment_{entry['id']:03d}.wav"
            sf.write(output_dir / filename, samples, sr, subtype="PCM_16")
            entry.update(audio_path=str(output_dir / filename), start_s=position / sr,
                         end_s=(position + len(samples)) / sr, synthesis_s=elapsed)
            pieces.append(samples)
            position += len(samples)
            synthesis_s += elapsed
            if entry["id"] < len(chunks) - 1:
                silence = np.zeros(round(sr * pause_ms / 1000), dtype=np.float32)
                pieces.append(silence)
                position += len(silence)
            print(f"Segment {entry['id'] + 1}/{len(chunks)}: {elapsed:.2f}s", flush=True)
            write_json(output_dir / "manifest.json", manifest)
        combined = np.concatenate(pieces)
        final_path = output_dir / "story.wav"
        sf.write(final_path, combined, sr, subtype="PCM_16")
        duration = len(combined) / sr
        manifest.update(status="complete", sample_rate=sr, audio_path=str(final_path),
                        audio_sha256=file_hash(final_path), audio_duration_s=duration,
                        synthesis_s=synthesis_s, synthesis_rtf=synthesis_s / duration,
                        total_pipeline_s=time.perf_counter() - started,
                        target_3_to_5_min_met=180 <= duration <= 300)
        write_json(output_dir / "manifest.json", manifest)
        return manifest
    except Exception as exc:
        manifest.update(status="failed", error=f"{type(exc).__name__}: {exc}")
        write_json(output_dir / "manifest.json", manifest)
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--text-file", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    voice = parser.add_mutually_exclusive_group()
    voice.add_argument("--speaker-wav", type=Path)
    voice.add_argument("--demo-speaker", help="Only a stock voice demo; never label as parent voice")
    parser.add_argument("--device", choices=["auto", "cuda", "cpu"], default="auto")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--max-chars", type=int, default=180)
    parser.add_argument("--pause-ms", type=int, default=300)
    parser.add_argument("--speed", type=float, default=0.95)
    parser.add_argument("--consent", action="store_true")
    parser.add_argument("--accept-model-license", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    try:
        result = synthesize(**vars(args))
    except Exception as exc:
        parser.exit(1, f"Hata: {exc}\n")
    print(json.dumps({k: v for k, v in result.items() if k != "segments"}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
