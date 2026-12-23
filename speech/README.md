# Speech: XTTS-v2 narration and Whisper check

## Set up (Windows, Python 3.12)

```powershell
./setup.ps1        # NVIDIA GPU; add -Cpu for CPU only
.venv/Scripts/python.exe -m pip install -r requirements-whisper.txt
```

## Narrate a story

Put a clean 6–15 second WAV recording of one speaker in `input/parent.wav`. Use only a voice whose owner has agreed.

```powershell
.venv/Scripts/python.exe -X utf8 bedtime_tts.py --text-file examples/qwen7b_full_story.txt --speaker-wav input/parent.wav --output-dir output/audio/run01 --device cuda --consent --accept-model-license
```

`--consent` declares the voice owner's permission. `--accept-model-license` accepts the XTTS-v2 licence. For the standard voice, replace `--speaker-wav ... --consent` with `--demo-speaker "Ana Florence"`.

## Check the speech with Whisper

```powershell
.venv/Scripts/python.exe -X utf8 whisper_check.py --tts-dir output/audio/run01 --device cuda
```

## Saved results (one pilot story, 219 words)

| Voice | Word error rate | Character error rate | Folder |
| --- | --- | --- | --- |
| Standard | 2.28% | 0.40% | `results/standard_voice` |
| Cloned, raw 16 s sample | 14.61% | 4.92% | `results/cloned_voice_raw` |
| Cloned, less bass | 8.68% | 2.29% | `results/cloned_voice_less_bass` |

The bass was reduced after seeing the first cloned result. Voice similarity and listening quality were not rated. Audio files are not included.
