# Emotion-aware Turkish bedtime stories

Team 08, CSE 484 / 654 final project: Mükremin Karaçam (research lead), Selen Erdoğan, Senanur Topal.

**Question:** Does an explicit emotion and theme analysis improve emotional alignment and calming structure over direct generation with the same language model?

**Answer:** No, by the rule we fixed in advance. The full method gains 0.40 points out of 5 (95% interval 0.21 to 0.60), below our threshold of 0.5. The analysis alone adds 0.19 (−0.02 to 0.40).

The scores come from two blind LLM judges. The planned human ratings are not complete.

## Reproduce the main results table

Python 3.12, no packages needed. It reads the saved stories and saved judge scores and calls no model.

```
python auto_results.py
```

The output is printed and written to `results/auto_results.json`.

## Folders

| Path | Content |
| --- | --- |
| `experiment/` | Frozen experiment: data, protocol, prompts, code, all 90 generation attempts, blank rating forms |
| `results/` | Judge scores per story and the computed results |
| `llm_judge.py` | Runs the two blind LLM judges (needs a logged-in Claude CLI) |
| `final_results.py` | Computes results from human ratings once they exist |
| `speech/` | XTTS-v2 narration and the Whisper check, with saved results |
| `web/` | Luna, the local web panel |
| `slides/` | Final and mid-project presentations |

## Run the other parts

- **Generate stories:** see `experiment/README_FINAL.md`. Needs Ollama 0.6.8 and `qwen2.5:7b-instruct`. Do not edit files in `experiment/`: the freeze record stores their hashes.
- **Speech:** see `speech/README.md`.
- **Web panel (Windows):** in `web/`, run `npm install`, create `.venv-emotion` from `emotion/requirements.lock.txt`, run `emotion/worker.py --download` with it, then `start-panel.cmd`. It needs logged-in Codex and Claude CLIs. On Linux, see `web/README.md`.

## Tests

```
cd experiment && python -m unittest discover -s tests
cd web && npm test
cd speech && python -m unittest discover -s tests
```

## Data and licences

- The 20 development and 30 test notes are synthetic. They contain no real child data. No public licence is assigned to them: please do not reuse or redistribute them without asking Team 08.
- Voice recordings and generated audio are not included.
- XTTS-v2 uses the Coqui Public Model License (non-commercial). One emotion model in the web panel is CC-BY-NC-4.0. Model weights are not included.

## Contributions and AI use

| Member | Work |
| --- | --- |
| Mükremin Karaçam | Research lead: question, related work, ablation reading; XTTS speech |
| Selen Erdoğan | Text pipeline, emotion classifiers, web panel, frozen test and story generation |
| Senanur Topal | Whisper transcript check and speech error review |

AI tools: Qwen 2.5 7B wrote the stories under study. Codex helped with the synthetic notes, experiment code and web panel. Claude Code helped with the speech and Whisper code, result scripts, error counting, slides and this repository. Claude Opus 5.5 and Sonnet 5.5 scored the 81 test stories.
