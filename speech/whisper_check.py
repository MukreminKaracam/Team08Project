"""Whisper transcript check for XTTS output (Team 8, Senanur's component).

Reads a completed bedtime_tts.py output folder (manifest.json + segment WAVs),
transcribes every segment with Whisper in Turkish, compares the transcript with
the text that was sent to TTS, and writes whisper_results.json next to it.

The TTS manifest is never modified. A transcript difference can be an ASR error
as well as a TTS error, so flagged segments mean "listen to this", not "broken".
Whisper agreement says nothing about similarity to the parent's voice.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import platform
import re
import sys
import time
import unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DEFAULT_MODEL = "openai/whisper-large-v3-turbo"
WHISPER_SR = 16000
SCHEMA_VERSION = 1

# --------------------------------------------------------------------------- text

_APOSTROPHES = "'’‘`´ʼ"
_KEEP = re.compile(r"[^0-9a-zçğıöşü ]+")


def turkish_lower(text: str) -> str:
    """Lowercase with Turkish dotted/dotless i rules (I→ı, İ→i)."""
    text = unicodedata.normalize("NFC", text)
    return text.replace("I", "ı").replace("İ", "i").lower().replace("i̇", "i")


def normalize_for_scoring(text: str) -> str:
    """Normalization applied to both reference and hypothesis before WER/CER.

    Turkish lowercase, apostrophes removed (Deniz'ın == Denizın), other
    punctuation replaced by spaces, whitespace collapsed. Numbers are NOT
    spelled out: write numbers as words in the story (see README).
    """
    text = turkish_lower(text).translate(str.maketrans("âîû", "aiu"))  # kâğıt == kağıt
    for mark in _APOSTROPHES:
        text = text.replace(mark, "")
    text = text.replace("-", " ")
    text = _KEEP.sub(" ", text)
    return " ".join(text.split())


def align(ref: list, hyp: list) -> list[tuple[str, object, object]]:
    """Levenshtein alignment. Returns ops: ('ok'|'sub'|'del'|'ins', ref_item, hyp_item)."""
    n, m = len(ref), len(hyp)
    dist = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(n + 1):
        dist[i][0] = i
    for j in range(m + 1):
        dist[0][j] = j
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            cost = 0 if ref[i - 1] == hyp[j - 1] else 1
            dist[i][j] = min(dist[i - 1][j - 1] + cost, dist[i - 1][j] + 1, dist[i][j - 1] + 1)
    ops, i, j = [], n, m
    while i > 0 or j > 0:
        if i > 0 and j > 0 and dist[i][j] == dist[i - 1][j - 1] + (ref[i - 1] != hyp[j - 1]):
            ops.append(("ok" if ref[i - 1] == hyp[j - 1] else "sub", ref[i - 1], hyp[j - 1]))
            i, j = i - 1, j - 1
        elif i > 0 and dist[i][j] == dist[i - 1][j] + 1:
            ops.append(("del", ref[i - 1], None))
            i -= 1
        else:
            ops.append(("ins", None, hyp[j - 1]))
            j -= 1
    return ops[::-1]


def error_counts(ref: list, hyp: list) -> dict:
    ops = align(ref, hyp)
    counts = {k: sum(1 for op in ops if op[0] == k) for k in ("sub", "del", "ins")}
    counts["errors"] = counts["sub"] + counts["del"] + counts["ins"]
    counts["ref_len"] = len(ref)
    counts["ops"] = ops
    return counts


def rate(errors: int, ref_len: int) -> float | None:
    return None if ref_len == 0 else errors / ref_len


def repeated_ngram(words: list[str], n: int = 2) -> str | None:
    """Return an n-gram repeated back-to-back (e.g. 'iyi geceler iyi geceler')."""
    for size in range(n, 6):
        for start in range(0, len(words) - 2 * size + 1):
            if words[start:start + size] == words[start + size:start + 2 * size]:
                return " ".join(words[start:start + size])
    return None


def score_segment(reference: str, hypothesis: str, wer_threshold: float) -> dict:
    ref_n, hyp_n = normalize_for_scoring(reference), normalize_for_scoring(hypothesis)
    ref_w, hyp_w = ref_n.split(), hyp_n.split()
    words = error_counts(ref_w, hyp_w)
    chars = error_counts(list(ref_n), list(hyp_n))
    wer, cer = rate(words["errors"], words["ref_len"]), rate(chars["errors"], chars["ref_len"])
    flags = []
    if wer is not None and wer > wer_threshold:
        flags.append("wer_above_threshold")
    if not hyp_w and ref_w:
        flags.append("empty_transcript")
    ratio = len(hyp_w) / len(ref_w) if ref_w else None
    if ratio is not None and ratio > 1.5:
        flags.append("possible_repetition_or_hallucination")
    if ratio is not None and ratio < 0.5 and hyp_w:
        flags.append("possible_truncation")
    hyp_rep, ref_rep = repeated_ngram(hyp_w), repeated_ngram(ref_w)
    if hyp_rep and hyp_rep != ref_rep:
        flags.append("repeated_phrase")
    ops = words["ops"]
    return {
        "reference": reference,
        "hypothesis": hypothesis,
        "reference_normalized": ref_n,
        "hypothesis_normalized": hyp_n,
        "wer": wer,
        "cer": cer,
        "word_errors": {k: words[k] for k in ("sub", "del", "ins", "errors", "ref_len")},
        "char_errors": {k: chars[k] for k in ("errors", "ref_len")},
        "deleted_words": [r for op, r, _ in ops if op == "del"],
        "inserted_words": [h for op, _, h in ops if op == "ins"],
        "substitutions": [[r, h] for op, r, h in ops if op == "sub"],
        "repeated_phrase": hyp_rep if "repeated_phrase" in flags else None,
        "flags": flags,
        "needs_listening_review": bool(flags),
    }


def summarize(segments: list[dict]) -> dict:
    w_err = sum(s["word_errors"]["errors"] for s in segments)
    w_ref = sum(s["word_errors"]["ref_len"] for s in segments)
    c_err = sum(s["char_errors"]["errors"] for s in segments)
    c_ref = sum(s["char_errors"]["ref_len"] for s in segments)
    flagged = [s["id"] for s in segments if s["needs_listening_review"]]
    return {
        "segment_count": len(segments),
        "reference_words": w_ref,
        "corpus_wer": rate(w_err, w_ref),
        "corpus_cer": rate(c_err, c_ref),
        "word_substitutions": sum(s["word_errors"]["sub"] for s in segments),
        "word_deletions": sum(s["word_errors"]["del"] for s in segments),
        "word_insertions": sum(s["word_errors"]["ins"] for s in segments),
        "segments_with_zero_word_errors": sum(1 for s in segments if s["word_errors"]["errors"] == 0),
        "flagged_segment_ids": flagged,
        "flagged_segment_count": len(flagged),
    }


# --------------------------------------------------------------------------- audio / model

def file_hash(path: Path) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def load_audio_16k(path: Path):
    import numpy as np
    import soundfile as sf
    import torch
    import torchaudio.functional as F

    audio, sr = sf.read(str(path), dtype="float32", always_2d=True)
    audio = audio.mean(axis=1)
    if sr != WHISPER_SR:
        audio = F.resample(torch.from_numpy(audio), sr, WHISPER_SR).numpy()
    return np.ascontiguousarray(audio, dtype="float32")


class WhisperTranscriber:
    """Greedy, temperature-0 Turkish transcription with Hugging Face transformers."""

    def __init__(self, model_id: str, device: str = "auto"):
        for key, folder in [("HF_HOME", "huggingface")]:
            os.environ.setdefault(key, str(ROOT / ".cache" / folder))
        import torch
        from transformers import AutoModelForSpeechSeq2Seq, AutoProcessor, pipeline

        if device == "auto":
            device = "cuda" if torch.cuda.is_available() else "cpu"
        if device == "cuda" and not torch.cuda.is_available():
            raise RuntimeError("CUDA requested but not available; use --device cpu")
        self.device = device
        self.dtype = torch.float16 if device == "cuda" else torch.float32
        start = time.perf_counter()
        model = AutoModelForSpeechSeq2Seq.from_pretrained(model_id, dtype=self.dtype, low_cpu_mem_usage=True)
        model.to(device)
        processor = AutoProcessor.from_pretrained(model_id)
        self.pipe = pipeline("automatic-speech-recognition", model=model, tokenizer=processor.tokenizer,
                             feature_extractor=processor.feature_extractor, dtype=self.dtype, device=device)
        self.load_s = time.perf_counter() - start
        self.model_id = model_id
        self.revision = getattr(model.config, "_commit_hash", None)
        if not self.revision:
            try:
                from huggingface_hub import snapshot_download
                self.revision = Path(snapshot_download(model_id, local_files_only=True)).name
            except Exception:  # offline/local folder: leave unknown rather than guess
                self.revision = None
        self.hardware = torch.cuda.get_device_name(0) if device == "cuda" else platform.processor()
        self.generate_kwargs = {"language": "turkish", "task": "transcribe", "num_beams": 1, "do_sample": False}

    def __call__(self, audio, long_form: bool = False) -> str:
        kwargs = {"generate_kwargs": self.generate_kwargs}
        if long_form:
            # Whisper's own sequential long-form decoding. The chunked pipeline
            # (chunk_length_s=30) silently dropped ~70 words in the middle of a
            # 119 s story while every segment was recognised correctly.
            kwargs.update(return_timestamps=True)
        result = self.pipe({"raw": audio, "sampling_rate": WHISPER_SR}, **kwargs)
        return result["text"].strip()


# --------------------------------------------------------------------------- main flow

def check(manifest_dir: Path, transcriber, *, wer_threshold: float = 0.15, full_story: bool = True,
          output: Path | None = None, overwrite: bool = False) -> dict:
    manifest_path = manifest_dir / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if manifest.get("status") != "complete":
        raise ValueError(f"manifest status is {manifest.get('status')!r}; only 'complete' runs are checked")
    output = output or manifest_dir / "whisper_results.json"
    if output.exists() and not overwrite:
        raise ValueError(f"{output} already exists; choose another --output or pass --overwrite")

    def local(path_str: str) -> Path:
        path = Path(path_str)
        return path if path.exists() else manifest_dir / path.name  # folder may have moved

    segments, asr_s, audio_s = [], 0.0, 0.0
    for seg in manifest["segments"]:
        wav = local(seg["audio_path"])
        audio = load_audio_16k(wav)
        start = time.perf_counter()
        hypothesis = transcriber(audio)
        asr_s += time.perf_counter() - start
        audio_s += len(audio) / WHISPER_SR
        scored = score_segment(seg["text"], hypothesis, wer_threshold)
        segments.append({"id": seg["id"], "start_s": seg.get("start_s"), "end_s": seg.get("end_s"),
                         "audio_path": str(wav), **scored})
        status = "REVIEW " + ",".join(scored["flags"]) if scored["flags"] else "ok"
        print(f"[{seg['id']:03d}] WER={scored['wer']:.3f} {status}", flush=True)

    result = {
        "schema_version": SCHEMA_VERSION,
        "status": "complete",
        "tts_manifest": str(manifest_path),
        "tts_text_sha256": manifest.get("text_sha256"),
        "tts_audio_sha256": manifest.get("audio_sha256"),
        "tts_voice_mode": manifest.get("voice_mode"),
        "asr": {
            "model": getattr(transcriber, "model_id", None),
            "revision": getattr(transcriber, "revision", None),
            "language": "tr",
            "decoding": "greedy, temperature 0, num_beams 1",
            "device": getattr(transcriber, "device", None),
            "hardware": getattr(transcriber, "hardware", None),
            "dtype": str(getattr(transcriber, "dtype", "")).replace("torch.", ""),
        },
        "scoring": {
            "unit": "TTS segment text from manifest vs Whisper transcript of that segment WAV",
            "normalization": "NFC; Turkish lowercase (I→ı, İ→i); â/î/û → a/i/u; apostrophes removed; other punctuation → space; "
                             "whitespace collapsed; numbers not spelled out",
            "wer_definition": "(substitutions + deletions + insertions) / reference words, summed over segments",
            "cer_definition": "character edit distance / reference characters (spaces included), summed over segments",
            "flag_rules": {
                "wer_above_threshold": f"segment WER > {wer_threshold} (provisional; tune on dev runs)",
                "empty_transcript": "no words recognised",
                "possible_repetition_or_hallucination": "transcript words > 1.5 × reference words",
                "possible_truncation": "transcript words < 0.5 × reference words",
                "repeated_phrase": "back-to-back repeated 2–5 word phrase not present in the reference",
            },
            "wer_threshold": wer_threshold,
        },
        "summary": summarize(segments),
        "timing": {
            "asr_model_load_s": getattr(transcriber, "load_s", None),
            "segment_asr_s": asr_s,
            "segment_audio_s": audio_s,
            "segment_asr_rtf": asr_s / audio_s if audio_s else None,
        },
        "segments": segments,
        "interpretation": [
            "A transcript difference can be an ASR error, a normalization artefact or a real TTS error; listen before regenerating.",
            "WER/CER measure intelligibility to one ASR model, not similarity to the parent's voice or suitability for children.",
            "The threshold is provisional and must be fixed on development runs before test audio is scored.",
        ],
        "versions": {"python": sys.version.split()[0]},
    }
    try:
        import torch, transformers  # noqa: E401
        result["versions"].update(torch=torch.__version__, transformers=transformers.__version__)
    except ImportError:
        pass

    if full_story and manifest.get("audio_path"):
        wav = local(manifest["audio_path"])
        audio = load_audio_16k(wav)
        start = time.perf_counter()
        hypothesis = transcriber(audio, long_form=True)
        elapsed = time.perf_counter() - start
        reference = " ".join(seg["text"] for seg in manifest["segments"])
        full = score_segment(reference, hypothesis, wer_threshold)
        result["full_story"] = {
            "audio_path": str(wav),
            "audio_s": len(audio) / WHISPER_SR,
            "asr_s": elapsed,
            "wer": full["wer"],
            "cer": full["cer"],
            "word_errors": full["word_errors"],
            "hypothesis": hypothesis,
            "note": "Sequential long-form decoding of the joined story.wav; segment-level scores are the primary measure.",
        }

    output.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--tts-dir", type=Path, required=True, help="bedtime_tts.py output folder with manifest.json")
    parser.add_argument("--model", default=DEFAULT_MODEL)
    parser.add_argument("--device", choices=["auto", "cuda", "cpu"], default="auto")
    parser.add_argument("--wer-threshold", type=float, default=0.15)
    parser.add_argument("--no-full-story", action="store_true", help="skip long-form check of story.wav")
    parser.add_argument("--output", type=Path)
    parser.add_argument("--overwrite", action="store_true")
    args = parser.parse_args()

    transcriber = WhisperTranscriber(args.model, args.device)
    result = check(args.tts_dir, transcriber, wer_threshold=args.wer_threshold,
                   full_story=not args.no_full_story, output=args.output, overwrite=args.overwrite)
    s = result["summary"]
    print(json.dumps({"corpus_wer": s["corpus_wer"], "corpus_cer": s["corpus_cer"],
                      "flagged_segment_ids": s["flagged_segment_ids"],
                      "full_story_wer": result.get("full_story", {}).get("wer"),
                      "output": str(args.output or args.tts_dir / "whisper_results.json")}, ensure_ascii=False))


if __name__ == "__main__":
    main()
