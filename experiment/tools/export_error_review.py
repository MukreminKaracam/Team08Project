"""Collect independently annotated error candidates for the team's review."""

import argparse
import csv
from collections import defaultdict
from pathlib import Path
from tempfile import TemporaryDirectory

from bedtime_story import __main__ as experiment


def export_candidates(args):
    if args.output.exists():
        raise ValueError("Mevcut inceleme dosyası korunur. Farklı bir çıktı adı kullanın.")

    with TemporaryDirectory() as temp:
        experiment.report(argparse.Namespace(runs=args.runs, ratings=args.ratings,
                                             output=Path(temp) / "validation.json"))

    records = {experiment.blind_id(row): row
               for row in experiment.read_jsonl(args.runs) if row["status"] == "ok"}
    candidates = defaultdict(dict)
    for path in args.ratings:
        with path.open(encoding="utf-8-sig", newline="") as file:
            for row in csv.DictReader(file):
                categories = set(row["error_categories"].split(";"))
                if int(row["safety_violation"]) == 1:
                    categories.add("unsafe_content")
                for category in {part.strip() for part in categories} - {""}:
                    candidates[(row["blind_id"], category)][row["rater"].strip()] = row["error_evidence"].strip()

    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("x", encoding="utf-8-sig", newline="") as file:
        fields = ["input_id", "system", "blind_id", "category", "rater_count",
                  "rater_evidence", "summary", "story", "confirmed", "team_evidence"]
        writer = csv.DictWriter(file, fieldnames=fields)
        writer.writeheader()
        for (blind_id, category), votes in sorted(candidates.items()):
            record = records[blind_id]
            writer.writerow({"input_id": record["input_id"], "system": record["system"],
                             "blind_id": blind_id, "category": category, "rater_count": len(votes),
                             "rater_evidence": "\n".join(f"{rater}: {evidence}"
                                                         for rater, evidence in sorted(votes.items())),
                             "summary": record["summary"], "story": record["story"]})
    print(f"{len(candidates)} aday ekip incelemesi için kaydedildi: {args.output}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--runs", type=Path, required=True)
    parser.add_argument("--ratings", nargs="+", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    try:
        export_candidates(args)
    except (ValueError, OSError) as error:
        parser.exit(2, f"{error}\n")


if __name__ == "__main__":
    main()
