"""Render a Luna story locally and optionally compare it with a Whisper transcript."""

import argparse
import ctypes as c
import importlib.util
import json
import os
import re
import sys
import unicodedata
import wave
from pathlib import Path


def model_dir(env, names):
    value = os.getenv(env)
    if value:
        directory = Path(value).expanduser().resolve()
        if all((directory / name).is_file() for name in names):
            return directory
    return None


def xtts_dir():
    return model_dir("LUNA_XTTS_MODEL", ("config.json", "model.pth", "vocab.json", "speakers_xtts.pth"))


def whisper_dir():
    directory = model_dir("LUNA_WHISPER_MODEL", ("config.json", "model.bin", "tokenizer.json"))
    if directory and any((directory / name).is_file() for name in ("vocabulary.txt", "vocabulary.json")):
        return directory
    return None


def capabilities():
    try:
        library = c.CDLL("libespeak-ng.so.1")
        standard = bool(library)
    except OSError:
        standard = False
    return {
        "standard": standard,
        "parent": bool(xtts_dir() and importlib.util.find_spec("TTS")),
        "whisper": bool(whisper_dir() and importlib.util.find_spec("faster_whisper")),
    }


def write_pcm(path, rate, frames):
    if not frames:
        raise ValueError("Ses motoru boş çıktı üretti.")
    with wave.open(str(path), "wb") as output:
        output.setnchannels(1)
        output.setsampwidth(2)
        output.setframerate(rate)
        output.writeframes(frames)


def render_standard(text, destination):
    engine = c.CDLL("libespeak-ng.so.1")
    callback_type = c.CFUNCTYPE(c.c_int, c.POINTER(c.c_short), c.c_int, c.c_void_p)
    engine.espeak_Initialize.argtypes = [c.c_int, c.c_int, c.c_char_p, c.c_int]
    engine.espeak_SetVoiceByName.argtypes = [c.c_char_p]
    engine.espeak_SetParameter.argtypes = [c.c_int, c.c_int, c.c_int]
    engine.espeak_SetSynthCallback.argtypes = [callback_type]
    engine.espeak_Synth.argtypes = [
        c.c_char_p, c.c_size_t, c.c_uint, c.c_int, c.c_uint, c.c_uint, c.c_void_p, c.c_void_p,
    ]
    data_dir = os.getenv("LUNA_ESPEAK_DATA")
    synchronous_output, do_not_exit = 2, 0x8000
    rate = engine.espeak_Initialize(synchronous_output, 0, os.fsencode(data_dir) if data_dir else None, do_not_exit)
    if rate <= 0:
        raise ValueError("eSpeak NG ses verileri açılmadı.")

    frames = bytearray()

    @callback_type
    def receive(samples, count, _events):
        if samples and count > 0:
            frames.extend(c.string_at(samples, count * c.sizeof(c.c_short)))
        return 0

    try:
        rate_parameter, pitch_parameter = 1, 3
        if (engine.espeak_SetVoiceByName(b"tr") != 0
                or engine.espeak_SetParameter(rate_parameter, 142, 0) != 0
                or engine.espeak_SetParameter(pitch_parameter, 44, 0) != 0):
            raise ValueError("Türkçe eSpeak NG sesi yüklenemedi.")
        engine.espeak_SetSynthCallback(receive)
        encoded = text.encode("utf-8")
        character_position, utf8_with_end_pause = 1, 1 | 0x1000
        if engine.espeak_Synth(encoded, len(encoded) + 1, 0, character_position, 0,
                               utf8_with_end_pause, None, None) != 0:
            raise ValueError("eSpeak NG masalı okuyamadı.")
    finally:
        engine.espeak_Terminate()
    write_pcm(destination, rate, frames)


def validate_reference(file):
    try:
        with wave.open(str(file), "rb") as reference:
            rate = reference.getframerate()
            frames = reference.getnframes()
            frame_size = reference.getsampwidth() * reference.getnchannels()
            if (reference.getnchannels() not in (1, 2) or reference.getsampwidth() != 2
                    or not 8_000 <= rate <= 48_000 or not 3 * rate <= frames <= 60 * rate
                    or len(reference.readframes(frames)) != frames * frame_size):
                raise ValueError("3–60 saniyelik, 16 bit PCM WAV ses kaydı seçin.")
    except (wave.Error, EOFError) as error:
        raise ValueError("3–60 saniyelik, 16 bit PCM WAV ses kaydı seçin.") from error


def render_parent(text, destination, reference, directory):
    validate_reference(reference)
    # Only the locally configured, trusted XTTS model is loaded.
    import numpy as np
    import torch
    from TTS.tts.configs.xtts_config import XttsConfig
    from TTS.tts.models.xtts import Xtts

    torch.set_num_threads(2)
    config = XttsConfig()
    config.load_json(str(directory / "config.json"))
    model = Xtts.init_from_config(config)
    model.load_checkpoint(config, checkpoint_dir=str(directory), eval=True, use_deepspeed=False)
    with torch.inference_mode():
        condition, speaker = model.get_conditioning_latents(audio_path=[str(reference)])
        generated = model.inference(text, "tr", condition, speaker, enable_text_splitting=True)
    audio = np.asarray(generated["wav"], dtype=np.float32)
    if audio.ndim != 1 or not len(audio) or not np.isfinite(audio).all():
        raise ValueError("XTTS geçerli bir ses üretemedi.")
    pcm = (np.clip(audio, -1, 1) * 32767).astype("<i2")
    write_pcm(destination, config.audio.output_sample_rate, pcm.tobytes())


def turkish_words(text):
    text = unicodedata.normalize("NFC", text).translate(str.maketrans({"I": "ı", "İ": "i"})).lower()
    return re.findall(r"[^\W_]+", re.sub(r"['’]", "", text), re.UNICODE)


def word_error_rate(expected, actual):
    reference, transcript = turkish_words(expected), turkish_words(actual)
    previous = list(range(len(transcript) + 1))
    for index, word in enumerate(reference, 1):
        current = [index]
        for column, heard in enumerate(transcript, 1):
            current.append(min(previous[column] + 1, current[-1] + 1,
                               previous[column - 1] + (word != heard)))
        previous = current
    return round(previous[-1] / len(reference), 4)


def check_audio(text, audio):
    directory = whisper_dir()
    if not directory or not importlib.util.find_spec("faster_whisper"):
        return {"status": "unavailable", "message": "Yerel Whisper modeli kurulu değil. Sesi dinleyerek kontrol edin."}
    try:
        from faster_whisper import WhisperModel
        model = WhisperModel(str(directory), device="cpu", compute_type="int8",
                             cpu_threads=2, local_files_only=True)
        segments, _ = model.transcribe(str(audio), language="tr", task="transcribe", beam_size=3)
        transcript = " ".join(segment.text.strip() for segment in segments).strip()
    except Exception:
        return {"status": "unavailable", "message": "Whisper kontrolü tamamlanamadı. Sesi dinleyerek kontrol edin."}
    return {"status": "checked", "transcript": transcript, "wordErrorRate": word_error_rate(text, transcript)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--capabilities", action="store_true")
    parser.add_argument("--mode", choices=("standard", "parent"))
    parser.add_argument("--text", type=Path)
    parser.add_argument("--reference", type=Path)
    parser.add_argument("--output", type=Path)
    parser.add_argument("--result", type=Path)
    args = parser.parse_args()
    if args.capabilities:
        print(json.dumps(capabilities()))
        return
    if not all((args.mode, args.text, args.output, args.result)):
        parser.error("mode, text, output and result are required")
    text = args.text.read_text(encoding="utf-8").strip()
    if "\0" in text or len(text) > 10_000 or not turkish_words(text):
        raise ValueError("Seslendirme için 1–10.000 karakterlik masal metni gerekli.")
    if args.mode == "standard":
        render_standard(text, args.output)
    else:
        directory = xtts_dir()
        if not directory or not args.reference:
            raise ValueError("Yerel XTTS modeli ve izinli ebeveyn WAV kaydı gerekli.")
        render_parent(text, args.output, args.reference, directory)
    with wave.open(str(args.output), "rb") as audio:
        seconds = audio.getnframes() / audio.getframerate()
    if seconds < 0.1:
        raise ValueError("Seslendirme tamamlanamadı.")
    result = {"durationSeconds": round(seconds, 2), "check": check_audio(text, args.output)}
    args.result.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, ImportError, RuntimeError) as error:
        sys.exit(str(error))
