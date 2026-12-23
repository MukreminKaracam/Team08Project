"""Final deney sayıları: üretim denetimi + tamamlanan kör insan puanları.

Selen'in dondurulmuş dosyalarını değiştirmez. Puanlar yarım ise yalnızca iki
değerlendiricinin de bütün hikâyelerini puanladığı özetleri kullanır.
  .venv/Scripts/python.exe -X utf8 final_results.py
"""
import argparse, collections, csv, json, re, statistics, sys, tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
EXP = ROOT / "experiment"
SCORES = ("emotion_alignment", "story_structure", "safety_violation")


def norm(s):
    s = s.replace("‘", "'").replace("’", "'").replace("İ", "i").replace("I", "ı").lower()
    return " ".join(s.split())


def failure_kind(record):
    quotes = json.loads(record["calls"][-1]["response"]["message"]["content"])["evidence"]
    src = record["summary"]
    bad = [q for q in quotes if q not in src]
    if any(norm(q) not in norm(src) for q in bad):
        return "wording"
    straight = src.replace("‘", "'").replace("’", "'")
    return "quote_marks" if all(q in straight for q in bad) else "letter_case"


def generation_audit(records):
    out = {"systems": {}}
    for s in ("minimal", "direct", "emotion"):
        part = [r for r in records if r["system"] == s]
        ok = [r for r in part if r["status"] == "ok"]
        out["systems"][s] = {"attempts": len(part), "stories": len(ok),
            "mean_seconds": statistics.mean(sum(c["wall_seconds"] for c in r["calls"]) for r in ok)}
    ok = [r for r in records if r["status"] == "ok"]
    chinese = [r for r in ok if re.search(r"[\u4e00-\u9fff]", r["story"])]
    words = [r["word_count"] for r in ok if r not in chinese]
    targeted = [r for r in ok if r["system"] != "minimal"]
    out.update(stories=len(ok), chinese_stories=len(chinese), word_min=min(words), word_max=max(words),
        word_median=statistics.median(words), targeted=len(targeted),
        targeted_reaching_300=sum(r["word_count"] >= 300 for r in targeted),
        failure_kinds=dict(collections.Counter(failure_kind(r) for r in records if r["status"] != "ok")))
    return out


def human_results(records, folder):
    """Return (n_inputs, report) for fully double-rated inputs, or (0, None)."""
    sys.path.insert(0, str(EXP))
    from bedtime_story import __main__ as exp
    rows = collections.defaultdict(dict)
    header = None
    for path in sorted(folder.glob("*.csv")):
        with open(path, encoding="utf-8-sig", newline="") as f:
            reader = csv.DictReader(f)
            header = header or reader.fieldnames
            for r in reader:
                if all((r[k] or "").strip() for k in SCORES):
                    if r["rater"] in rows[r["blind_id"]]:
                        raise ValueError(f"Aynı hikâye iki kez puanlanmış: {path.name}")
                    rows[r["blind_id"]][r["rater"]] = r
    ids = []
    for i in sorted({r["input_id"] for r in records}):
        good = [exp.blind_id(r) for r in records if r["input_id"] == i and r["status"] == "ok"]
        if good and all(len(rows.get(b, {})) == 2 for b in good):
            ids.append(i)
    if not ids:
        return 0, None
    keep = [dict(r, dataset_size=len(ids)) for r in records if r["input_id"] in ids]
    blind = {exp.blind_id(r) for r in keep if r["status"] == "ok"}
    with tempfile.TemporaryDirectory() as tmp:
        tmp = Path(tmp)
        (tmp / "runs.jsonl").write_text("".join(json.dumps(r, ensure_ascii=False) + "\n" for r in keep), encoding="utf-8")
        with open(tmp / "ratings.csv", "w", encoding="utf-8-sig", newline="") as f:
            w = csv.DictWriter(f, header)
            w.writeheader()
            for b in blind:
                w.writerows(rows[b].values())
        exp.report(argparse.Namespace(runs=str(tmp / "runs.jsonl"), ratings=[str(tmp / "ratings.csv")], output=str(tmp / "r.json")))
        return len(ids), json.loads((tmp / "r.json").read_text(encoding="utf-8"))


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--ratings", type=Path, default=ROOT / "experiment/ratings/filled")
    p.add_argument("--output", type=Path, default=ROOT / "results/human_results.json")
    a = p.parse_args()
    with open(EXP / "runs/final_generations.jsonl", encoding="utf-8") as f:
        records = [json.loads(line) for line in f]
    n, human = human_results(records, a.ratings)
    result = {"generation": generation_audit(records), "human_inputs": n, "planned_inputs": 30, "human": human}
    a.output.parent.mkdir(parents=True, exist_ok=True)
    a.output.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(result["generation"], ensure_ascii=False, indent=1))
    print(f"İki kişinin de tamamladığı özet: {n} / 30")


if __name__ == "__main__":
    main()
