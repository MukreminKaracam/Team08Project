"""Export disjoint, blinded groups once all planned attempts in a group finish."""

import argparse
import json
from pathlib import Path
from tempfile import TemporaryDirectory

from bedtime_story import __main__ as experiment


def export_ready(data, runs, ratings, batch_size):
    inputs = experiment.load_data(data)
    if not runs.is_file():
        return
    # The generator flushes one newline-terminated record per attempt.
    lines = runs.read_bytes().split(b"\n")[:-1]
    records = [json.loads(line) for line in lines if line.strip()]
    if not records:
        return
    protocol = records[0]["protocol"]
    systems = experiment.planned_systems(protocol)
    if systems is None:
        raise ValueError("Batch export requires a protocol with frozen systems.")
    by_input = {}
    keys = set()
    for row in records:
        if row["protocol"] != protocol or row["provenance"] != records[0]["provenance"]:
            raise ValueError("Generation records come from different experiments.")
        key = (row["input_id"], row["system"], row["seed"])
        if key in keys:
            raise ValueError("Duplicate generation record.")
        keys.add(key)
        by_input.setdefault(row["input_id"], []).append(row)
    ratings.mkdir(parents=True, exist_ok=True)
    for index, start in enumerate(range(0, len(inputs), batch_size), 1):
        ids = [row["id"] for row in inputs[start:start + batch_size]]
        expected = {(input_id, system, seed) for input_id in ids for system in systems for seed in protocol["seeds"]}
        if not expected.issubset(keys):
            continue
        entries = [row for input_id in ids for row in by_input[input_id]]
        if all(row["status"] != "ok" for row in entries):
            print(f"Batch {index:02}: no completed stories.")
            continue
        with TemporaryDirectory() as temp:
            subset = Path(temp) / "batch.jsonl"
            subset.write_text("".join(json.dumps(row, ensure_ascii=False) + "\n" for row in entries), encoding="utf-8")
            for rater, seed in (("rater_1", 2026), ("rater_2", 2027)):
                dest = ratings / f"batch_{index:02}_{rater}.csv"
                if not dest.exists():
                    experiment.export_ratings(argparse.Namespace(runs=subset, rater=rater,
                                                                shuffle_seed=seed + index * 10, output=dest))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, default=Path("data/test_synthetic_2026-12-23.jsonl"))
    parser.add_argument("--runs", type=Path, default=Path("runs/final_generations.jsonl"))
    parser.add_argument("--ratings", type=Path, default=Path("ratings/batches"))
    parser.add_argument("--batch-size", type=int, default=3)
    args = parser.parse_args()
    if args.batch_size < 1:
        parser.error("--batch-size must be positive.")
    export_ready(args.data, args.runs, args.ratings, args.batch_size)


if __name__ == "__main__":
    main()
