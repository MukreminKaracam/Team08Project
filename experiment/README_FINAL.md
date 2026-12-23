# Luna · Team 08 final experiment

## Scope and data

This package runs a local text experiment. It uses Qwen 2.5 7B Instruct (Q4_K_M) through Ollama 0.6.8 and Python 3.12.15 (standard library only). The exact model digest and all experimental choices are in `protocol.final.json`. No weights, input datasets, story outputs, or human rating forms are distributed in this code ZIP.

The final dataset contains 30 Turkish daily summaries generated with Codex on 23 December 2026. The persons and events are fictional. The original project contains a separate set of 20 AI-assisted development inputs. Train / development / test counts for the final experiment are 0 / 20 / 30. For the matching dataset and access terms, request the exact JSONL from Team 08 and compare its SHA-256 against the freeze manifest. No public distribution licence has been assigned to the test summaries. Team 08 retains the raw generation logs and human ratings separately. The two raters supply their own ratings.

## Set up and generate

1. Set up Python 3.12 and Ollama 0.6.8. Install `qwen2.5:7b-instruct` and run Ollama locally. Run `python3 -m bedtime_story doctor` and check the digest against the protocol before generating.
2. Copy the locally supplied JSONL inputs to the indicated paths. The usage below assumes the preserved test file, development file and the current source tree.
3. The final session uses generation seed 17, temperature 0.7, context 4096, up to 2048 writer tokens, up to 512 analysis tokens, and 4 CPU threads. It rotates the three systems across input rows. For paired intervals, the fixed bootstrap seed is 2026 with 10,000 replicates, clustering by daily summary.

```sh
python3 -m bedtime_story validate data/test_synthetic_2026-12-23.jsonl
python3 -m bedtime_story freeze --data data/test_synthetic_2026-12-23.jsonl --dev-data data/dev_draft.jsonl --protocol protocol.final.json --output runs/final_freeze.json
python3 -m bedtime_story run --data data/test_synthetic_2026-12-23.jsonl --protocol protocol.final.json --freeze runs/final_freeze.json --model qwen2.5:7b-instruct --output runs/final_generations.jsonl
python3 -m bedtime_story export-ratings --runs runs/final_generations.jsonl --rater rater_1 --shuffle-seed 2026 --output ratings/final_rater_1.csv
python3 -m bedtime_story export-ratings --runs runs/final_generations.jsonl --rater rater_2 --shuffle-seed 2027 --output ratings/final_rater_2.csv
```

The generation command resumes from completed attempts. It preserves model failures and does not generate replacement stories after a failed attempt. The two exported CSVs must be completed independently. See [REVIEW_GUIDE.md](REVIEW_GUIDE.md). Recreating the manifest with the same dataset and source reproduces its verification digests. The original freeze timestamp is kept in the supplied manifest.

## Reproduce the main results numbers

With the original generation records and two independently completed rating CSVs, run this command from the package root.

```sh
python3 -m bedtime_story report --runs runs/final_generations.jsonl --ratings ratings/final_rater_1.csv ratings/final_rater_2.csv --output runs/final_results.json
```

The verified JSON provides per-system means and 95% bootstrap intervals, failure and safety counts, the paired contrasts, and evidence-backed baseline error candidates requiring adjudication. The structured prompt with and without emotion context is the ablation. The minimal prompt is the separate zero-shot comparison. Paired quality contrasts use inputs with all planned successful outputs for the two systems. Failure counts are reported for the full panel.

The script computes numbers. Team 08 writes its own paper, tables, figures, and discussion. Code tests use synthetic software fixtures independent from the experiment.

```sh
python3 -m unittest discover -s tests -p "test_final_experiment.py" -v
```

For staggered blind review, run `python3 -m tools.export_review_batches` during generation. It writes different files for each permanent input batch, and preserves existing forms. If rating batches instead of the full forms, pass all completed batch CSVs to `--ratings` (for example `--ratings ratings/filled/*.puanli.csv`). Use one approach for the same stories.

Save only completed batch forms in `ratings/filled/`. The error review export in REVIEW_GUIDE.md collects all three systems' error candidates after both rating sets are complete. The team confirms each error and supplies the evidence used in the paper.
