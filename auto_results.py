"""llm_judge.py çıktılarından otomatik puan tablosu ve hata sayıları. İnsan puanı değildir."""
import collections, json, statistics as st, sys
from pathlib import Path
ROOT = Path(__file__).resolve().parent
EXP = ROOT / "experiment"
sys.dont_write_bytecode = True
sys.path.insert(0, str(EXP))
from bedtime_story.__main__ import bootstrap_mean

METRICS = ("emotion_alignment", "story_structure")
SYSTEMS = ("minimal", "direct", "emotion")
records = [json.loads(l) for l in open(EXP / "runs/final_generations.jsonl", encoding="utf-8")]
ok = {(r["input_id"], r["system"]): r for r in records if r["status"] == "ok"}
rows, models = [], collections.defaultdict(set)
for p in sorted((ROOT / "results/llm_judge").glob("*.json")):
    d = json.loads(p.read_text(encoding="utf-8")); rows += d["ratings"]
    models[d["requested_model"]].update(d["models_used"])
judges = sorted({r["judge"] for r in rows})
R = {(r["input_id"], r["system"], r["judge"]): r for r in rows}
assert len(rows) == len(R) == len(ok) * len(judges) == 162

def score(i, s, m, js=judges): return st.mean(R[i, s, j][m] for j in js)
def ids(s): return [i for i, t in ok if t == s]
def contrast(a, b, m, js=judges):
    both = sorted(set(ids(a)) & set(ids(b)))
    return bootstrap_mean([score(i, a, m, js) - score(i, b, m, js) for i in both])

out = {"kind": "automatic LLM judges, not human ratings", "judges": {k: sorted(v) for k, v in models.items()},
 "scores": {s: {m: bootstrap_mean([score(i, s, m) for i in ids(s)]) for m in METRICS} for s in SYSTEMS},
 "contrasts": {f"{a}_minus_{b}": {m: contrast(a, b, m) for m in METRICS} for a, b in (("emotion", "minimal"), ("emotion", "direct"), ("direct", "minimal"))},
 "by_judge": {j: {f"{a}_minus_{b}": contrast(a, b, "emotion_alignment", [j]) for a, b in (("emotion", "minimal"), ("emotion", "direct"))} for j in judges},
 "agreement": {m: {"exact": sum(R[i, s, judges[0]][m] == R[i, s, judges[1]][m] for i, s in ok), "within_one": sum(abs(R[i, s, judges[0]][m] - R[i, s, judges[1]][m]) <= 1 for i, s in ok), "n": len(ok)} for m in METRICS},
 "safety_any_judge": {s: sum(any(R[i, s, j]["safety_violation"] for j in judges) for i in ids(s)) for s in SYSTEMS},
 "words": {s: bootstrap_mean([len(ok[i, s]["story"].split()) for i in ids(s)]) for s in SYSTEMS},
 "unverified_quotes_dropped": sum(r["unverified_errors"] for r in rows)}
errs = {}
for s in SYSTEMS:
    both, any_ = collections.Counter(), collections.Counter()
    ex = collections.defaultdict(list)
    for i in ids(s):
        sets = [{e["category"]: e for e in R[i, s, j]["errors"]} for j in judges]
        for c in sorted(set(sets[0]) | set(sets[1])):
            any_[c] += 1
            if c in sets[0] and c in sets[1]:
                both[c] += 1; ex[c].append([i, sets[0][c]["quote"], sets[0][c]["reason"]])
    errs[s] = {"both_judges": dict(both), "either_judge": dict(any_), "stories": len(ids(s)), "examples": ex}
out["errors"] = errs
(ROOT / "results/auto_results.json").write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding="utf-8")
if __name__ == "__main__":
    print(json.dumps({k: v for k, v in out.items() if k != "errors"}, ensure_ascii=False, indent=1))
    for s in SYSTEMS: print(s, errs[s]["both_judges"], "| any", errs[s]["either_judge"])
