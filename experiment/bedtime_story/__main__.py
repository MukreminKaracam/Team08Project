"""Dependency-free CLI. Real generation requires a running Ollama model."""

import argparse
import collections
import csv
import datetime as dt
import hashlib
import json
import math
import pathlib
import random
import statistics
import sys
import time
import urllib.error
import urllib.request

from . import __version__
from .prompts import ANALYSIS_SCHEMA, analysis_messages, minimal_story_messages, story_messages


ROOT = pathlib.Path(__file__).resolve().parent.parent
SYSTEMS = ("minimal", "direct", "emotion")
CATEGORIES = (
    "emotion_mismatch", "unsupported_inference", "weak_story_arc",
    "abrupt_ending", "unsafe_content", "language_problem",
    "length_violation", "missing_personalization", "unusable_output",
)


def read_json(path):
    return json.loads(pathlib.Path(path).read_text(encoding="utf-8"))


def read_jsonl(path):
    return [json.loads(line) for line in pathlib.Path(path).read_text(encoding="utf-8").splitlines() if line.strip()]


def digest(path):
    return hashlib.sha256(pathlib.Path(path).read_bytes()).hexdigest()


def source_digest():
    h = hashlib.sha256()
    for path in sorted((ROOT / "bedtime_story").glob("*.py")):
        h.update(path.name.encode())
        h.update(path.read_bytes())
    return h.hexdigest()


def write_json(path, value):
    dest = pathlib.Path(path)
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def load_data(path):
    rows = read_jsonl(path)
    if not rows:
        raise ValueError("Veri dosyası boş.")
    ids, summaries = set(), set()
    for row in rows:
        if not isinstance(row.get("id"), str) or not row["id"].strip():
            raise ValueError("Her girdinin boş olmayan bir id alanı olmalı.")
        if not isinstance(row.get("summary"), str) or not row["summary"].strip():
            raise ValueError("Her girdinin boş olmayan bir summary alanı olmalı.")
        normalized = " ".join(row["summary"].casefold().split())
        if row["id"] in ids or normalized in summaries:
            raise ValueError("Tekrarlı kimlik veya günlük özet bulundu.")
        if row.get("split") not in ("dev", "test"):
            raise ValueError("Her girdide split=dev veya split=test olmalı.")
        ids.add(row["id"])
        summaries.add(normalized)
    if len({r["split"] for r in rows}) != 1:
        raise ValueError("Dev ve test ayrı dosyalarda tutulmalı.")
    return rows


def request_json(url, payload=None, timeout=900):
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    request = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return json.load(response)
    except urllib.error.HTTPError as exc:
        # Do not include response bodies that might contain sensitive input.
        raise RuntimeError(f"Model sunucusu HTTP {exc.code} döndürdü.") from exc
    except (urllib.error.URLError, TimeoutError) as exc:
        raise RuntimeError("Ollama sunucusuna erişilemedi; adresi ve model kurulumunu kontrol edin.") from exc


class Ollama:
    def __init__(self, base_url, model):
        self.base_url = base_url.rstrip("/")
        self.model = model
        self.runtime_options = {}
        self.version = request_json(self.base_url + "/api/version").get("version", "unknown")
        models = request_json(self.base_url + "/api/tags").get("models", [])
        found = next((m for m in models if model in (m.get("name"), m.get("model"))), None)
        if found is None:
            raise ValueError("Model kurulu değil veya adı tam eşleşmiyor. Tam model etiketini kullanın.")
        self.model_digest = found.get("digest")
        if not self.model_digest:
            raise ValueError("Model sürüm özeti (digest) alınamadı.")

    def chat(self, messages, seed, temperature, max_tokens, schema=None):
        payload = {
            "model": self.model, "messages": messages, "stream": False,
            "options": {**self.runtime_options, "seed": seed, "temperature": temperature, "num_predict": max_tokens},
        }
        if schema:
            payload["format"] = schema
        started = time.monotonic()
        response = request_json(self.base_url + "/api/chat", payload)
        content = response.get("message", {}).get("content", "").strip()
        if not content:
            raise ValueError("Model boş metin döndürdü.")
        if response.get("done_reason") == "length":
            raise ValueError("Model çıktısı token sınırında kesildi; bu deneme başarısız kaydedildi.")
        return content, {
            "messages": messages, "options": payload["options"],
            "format": schema, "response": response,
            "wall_seconds": time.monotonic() - started,
        }


def parse_analysis(text, summary):
    data = json.loads(text)
    if not isinstance(data, dict) or set(data) != set(ANALYSIS_SCHEMA["required"]):
        raise ValueError("Duygu analizi JSON alanları beklenen şemayla eşleşmiyor.")
    if type(data["uncertain"]) is not bool or not isinstance(data["theme"], str) or not data["theme"].strip():
        raise ValueError("Duygu analizinin tema/belirsizlik alanı geçersiz.")
    for key in ("emotions", "evidence"):
        if not isinstance(data[key], list) or not all(isinstance(x, str) and x.strip() for x in data[key]):
            raise ValueError("Duygu veya kanıt listesi geçersiz.")
    if not data["uncertain"] and (not data["emotions"] or not data["evidence"]):
        raise ValueError("Belirsiz olmayan analizde duygu ve metinsel kanıt gerekli.")
    if any(item not in summary for item in data["evidence"]):
        raise ValueError("Analizdeki kanıt günlük özetten birebir alınmamış.")
    return data


def planned_systems(protocol):
    systems = protocol.get("systems")
    if systems is None:
        return None
    if (
        not isinstance(systems, list) or not systems
        or any(s not in SYSTEMS for s in systems)
        or len(set(systems)) != len(systems)
    ):
        raise ValueError("Protokoldeki sistemler minimal, direct, emotion arasından farklı değerler olmalı.")
    if protocol.get("baseline_system", "direct") not in systems:
        raise ValueError("Temel yöntem protokoldeki sistemlerden biri olmalı.")
    return systems


def check_freeze(manifest, data, protocol):
    checks = {"data_sha256": digest(data), "protocol_sha256": digest(protocol), "source_sha256": source_digest()}
    for key, value in checks.items():
        if manifest.get(key) != value:
            raise ValueError(f"Dondurulmuş deney değişmiş: {key}. Testi yeniden ayarlamayın; değişikliği ayrı deney olarak belgeleyin.")


def freeze(args):
    rows = load_data(args.data)
    protocol = read_json(args.protocol)
    if rows[0]["split"] != "test":
        raise ValueError("Yalnızca test dosyası dondurulur.")
    if protocol.get("status") != "fixed" or type(protocol.get("minimum_practical_difference")) not in (int, float):
        raise ValueError("Önce protokolde status=fixed ve minimum_practical_difference sayısal olarak belirlenmeli.")
    if not math.isfinite(protocol["minimum_practical_difference"]) or protocol["minimum_practical_difference"] <= 0:
        raise ValueError("Pratik fark eşiği pozitif olmalı.")
    if protocol.get("test_size") != len(rows):
        raise ValueError("Protokoldeki test_size, yüklenen test girdisi sayısıyla eşleşmeli.")
    if protocol.get("model") in (None, "", "not decided yet") or not protocol.get("model_digest"):
        raise ValueError("Önce protokole modelin tam etiketi ve digest'i kaydedilmeli (doctor komutuyla öğrenilebilir).")
    if protocol.get("data_license") in (None, "", "not decided yet"):
        raise ValueError("Test kaynağı ve veri kullanım izni/lisansı protokolde belgelenmeli.")
    planned_systems(protocol)
    dev_data = getattr(args, "dev_data", None)
    dev_sha256 = None
    if dev_data:
        dev_rows = load_data(dev_data)
        if dev_rows[0]["split"] != "dev":
            raise ValueError("--dev-data geliştirme verisi olmalı.")
        normalize = lambda text: " ".join(text.casefold().split())
        dev_summaries = {normalize(row["summary"]) for row in dev_rows}
        if any(normalize(row["summary"]) in dev_summaries for row in rows):
            raise ValueError("Geliştirme ve test verisinde aynı özet bulundu.")
        dev_sha256 = digest(dev_data)
    if pathlib.Path(args.output).exists():
        raise ValueError("Mevcut dondurma kaydının üzerine yazılmaz; yeni deney için yeni dosya kullanın.")
    write_json(args.output, {
        "created_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        "data_sha256": digest(args.data), "protocol_sha256": digest(args.protocol),
        "source_sha256": source_digest(), "count": len(rows), "protocol": protocol,
        "dev_data_sha256": dev_sha256,
    })
    print(f"Test donduruldu: {len(rows)} girdi; {args.output}")


def run(args):
    rows = load_data(args.data)
    protocol = read_json(args.protocol)
    split = rows[0]["split"]
    dataset_size = len(rows)
    if split == "test":
        if not args.freeze:
            raise ValueError("Test üretimi için önceden hazırlanmış --freeze kaydı gerekli.")
        check_freeze(read_json(args.freeze), args.data, args.protocol)
        if args.limit:
            raise ValueError("Test kümesinde --limit kullanılmaz.")
    declared = planned_systems(protocol)
    selected = args.systems.split(",") if args.systems else declared or ["direct", "emotion"]
    if len(set(selected)) != len(selected) or any(s not in SYSTEMS for s in selected):
        raise ValueError("Sistemler minimal, direct, emotion olabilir; tekrar kullanmayın.")
    if split == "test" and declared is not None and selected != declared:
        raise ValueError("Test sistemleri dondurulmuş protokolle aynı sırada olmalı.")
    seeds = protocol["seeds"]
    if not seeds or len(set(seeds)) != len(seeds) or not all(type(s) is int for s in seeds):
        raise ValueError("Protokolde seeds, farklı tam sayılardan oluşan bir liste olmalı.")
    if args.limit:
        rows = rows[:args.limit]
    client = Ollama(args.base_url, args.model)
    runtime_options = {k: protocol[k] for k in ("num_ctx", "num_thread") if k in protocol}
    if any(type(value) is not int or value < 1 for value in runtime_options.values()):
        raise ValueError("num_ctx ve num_thread pozitif tam sayılar olmalı.")
    client.runtime_options = runtime_options
    if split == "test" and (protocol["model"] != args.model or protocol["model_digest"] != client.model_digest):
        raise ValueError("Çalıştırılacak model, testten önce belirlenmiş model/sürüm ile eşleşmiyor.")
    provenance = {
        "data_sha256": digest(args.data), "protocol_sha256": digest(args.protocol),
        "source_sha256": source_digest(), "provider": "ollama", "provider_version": client.version,
        "model": args.model, "model_digest": client.model_digest,
        "python_version": sys.version.split()[0], "project_version": __version__,
    }
    dest = pathlib.Path(args.output)
    dest.parent.mkdir(parents=True, exist_ok=True)
    existing = read_jsonl(dest) if dest.exists() else []
    if any(r["provenance"] != provenance for r in existing):
        raise ValueError("Bu çıktı dosyası farklı veri/model/protokol ile oluşturulmuş; yeni bir çıktı yolu kullanın.")
    done = {(r["input_id"], r["system"], r["seed"]) for r in existing}
    failures = sum(r["status"] != "ok" for r in existing)
    with dest.open("a", encoding="utf-8") as output:
        for index, row in enumerate(rows):
            for seed in seeds:
                if declared is not None:
                    offset = (index + seeds.index(seed)) % len(selected)
                    order = selected[offset:] + selected[:offset]
                else:
                    order = selected if (seed + index) % 2 else list(reversed(selected))
                for system in order:
                    key = row["id"], system, seed
                    if key in done:
                        continue
                    record = {
                        "input_id": row["id"], "summary": row["summary"], "system": system,
                        "seed": seed, "split": split, "provenance": provenance,
                        "protocol": protocol, "dataset_size": dataset_size,
                        "created_at": dt.datetime.now(dt.timezone.utc).isoformat(),
                        "analysis": None, "calls": [], "status": "ok", "story": None,
                    }
                    try:
                        if system == "emotion":
                            text, trace = client.chat(analysis_messages(row["summary"]), seed, 0.0,
                                                     protocol["analysis_max_tokens"], ANALYSIS_SCHEMA)
                            record["calls"].append(trace)
                            record["analysis"] = parse_analysis(text, row["summary"])
                        if system == "minimal":
                            messages = minimal_story_messages(row["summary"])
                        else:
                            messages = story_messages(row["summary"], protocol, record["analysis"])
                        text, trace = client.chat(messages, seed, protocol["temperature"], protocol["story_max_tokens"])
                        record["calls"].append(trace)
                        record["story"] = text
                        record["word_count"] = len(text.split())
                    except (ValueError, RuntimeError, KeyError) as exc:
                        record["status"] = "failed"
                        record["error"] = str(exc)
                        failures += 1
                    output.write(json.dumps(record, ensure_ascii=False) + "\n")
                    output.flush()
                    print(f"{row['id']} / {system} / seed={seed}: {record['status']}", flush=True)
    print(f"Kayıt: {dest}; başarısız deneme: {failures}. Başarısız denemeler sessizce yeniden üretilmez.")
    return 1 if failures else 0


def blind_id(record):
    text = json.dumps([record["provenance"], record["input_id"], record["system"], record["seed"]], sort_keys=True)
    return hashlib.sha256(text.encode()).hexdigest()[:20]


def export_ratings(args):
    records = read_jsonl(args.runs)
    successful = [r for r in records if r["status"] == "ok"]
    if not successful:
        raise ValueError("Puanlanabilecek gerçek model çıktısı yok.")
    if pathlib.Path(args.output).exists():
        raise ValueError("Mevcut puanlama dosyası korunur; farklı çıktı adı kullanın.")
    random.Random(args.shuffle_seed).shuffle(successful)
    dest = pathlib.Path(args.output)
    dest.parent.mkdir(parents=True, exist_ok=True)
    fields = ["blind_id", "rater", "input_id", "summary", "story", "emotion_alignment", "story_structure", "safety_violation", "error_categories", "error_evidence", "notes"]
    with dest.open("w", encoding="utf-8-sig", newline="") as file:
        writer = csv.DictWriter(file, fieldnames=fields)
        writer.writeheader()
        for record in successful:
            writer.writerow({
                "blind_id": blind_id(record), "rater": args.rater,
                "input_id": record["input_id"], "summary": record["summary"], "story": record["story"],
            })
    print(f"{len(successful)} hikâye için boş insan puanlama formu: {dest}")
    print(f"Model üretim hataları forma alınmadı, raporda ayrıca sayılacak: {len(records)-len(successful)}")


def percentile(values, p):
    ordered = sorted(values)
    index = (len(ordered) - 1) * p
    low, high = math.floor(index), math.ceil(index)
    return ordered[low] + (ordered[high] - ordered[low]) * (index - low)


def bootstrap_mean(values, repeats=10000, seed=2026):
    if not values:
        raise ValueError("Bootstrap için gözlem gerekli.")
    if len(values) == 1:
        return {"mean": values[0], "ci95": None, "n_inputs": 1,
                "note": "Tek girdi belirsizlik aralığı hesaplamak için yeterli değil."}
    rng = random.Random(seed)
    samples = [statistics.mean(rng.choices(values, k=len(values))) for _ in range(repeats)]
    return {"mean": statistics.mean(values), "ci95": [percentile(samples, .025), percentile(samples, .975)], "n_inputs": len(values)}


def report(args):
    records = read_jsonl(args.runs)
    if not records:
        raise ValueError("Model çıktısı yok.")
    if any(r["provenance"] != records[0]["provenance"] for r in records):
        raise ValueError("Farklı deneylerin sonuçları birleştirilemez.")
    protocol = records[0]["protocol"]
    if any(r["protocol"] != protocol or r["split"] != records[0]["split"] for r in records):
        raise ValueError("Farklı protokoller veya veri bölümleri karıştırılamaz.")
    keys = [(r["input_id"], r["system"], r["seed"]) for r in records]
    if len(set(keys)) != len(keys):
        raise ValueError("Tekrarlı deney kaydı bulundu.")
    declared = planned_systems(protocol)
    if records[0]["split"] == "test":
        actual = {r["system"] for r in records}
        if declared is not None and actual != set(declared):
            raise ValueError("Dondurulmuş protokoldeki sistemlerin tamamı rapor için gerekli.")
        for system in actual:
            part = [r for r in records if r["system"] == system]
            grouped_seeds = collections.defaultdict(set)
            for r in part:
                grouped_seeds[r["input_id"]].add(r["seed"])
            if len(grouped_seeds) != records[0]["dataset_size"] or any(s != set(protocol["seeds"]) for s in grouped_seeds.values()):
                raise ValueError("Test sistemi tüm girdiler ve seed'ler için tamamlanmamış; eksik panel raporlanamaz.")
    good = {blind_id(r): r for r in records if r["status"] == "ok"}
    if len(good) != sum(r["status"] == "ok" for r in records):
        raise ValueError("Tekrarlı model çıktısı bulundu.")
    ratings = collections.defaultdict(dict)
    for path in args.ratings:
        with open(path, encoding="utf-8-sig", newline="") as file:
            for row in csv.DictReader(file):
                bid, rater = row["blind_id"], row["rater"].strip()
                if bid not in good or not rater or rater in ratings[bid]:
                    raise ValueError("Bilinmeyen hikâye, boş değerlendirici veya tekrarlı değerlendirme.")
                record = good[bid]
                if any(row[k] != record[k] for k in ("input_id", "summary", "story")):
                    raise ValueError("Puanlama formundaki kaynak hikâye değiştirilmiş.")
                for metric in ("emotion_alignment", "story_structure"):
                    row[metric] = int(row[metric])
                    if row[metric] not in range(1, 6):
                        raise ValueError("Rubrik puanları 1–5 arasında olmalı.")
                row["safety_violation"] = int(row["safety_violation"])
                if row["safety_violation"] not in (0, 1):
                    raise ValueError("Güvenlik alanı 0 veya 1 olmalı.")
                categories = {c.strip() for c in row["error_categories"].split(";") if c.strip()}
                if categories - set(CATEGORIES):
                    raise ValueError("Bilinmeyen hata kategorisi.")
                if categories and not row["error_evidence"].strip():
                    raise ValueError("Hata kategorisi için somut kanıt/örnek yazın.")
                row["categories"] = categories
                ratings[bid][rater] = row
    if set(ratings) != set(good) or any(len(r) != 2 for r in ratings.values()):
        raise ValueError("Her başarılı hikâye iki farklı kişi tarafından eksiksiz puanlanmalı.")
    panels = {tuple(sorted(r)) for r in ratings.values()}
    if len(panels) != 1:
        raise ValueError("Bu sürüm tüm hikâyelerde aynı iki bağımsız değerlendiriciyi gerektirir.")
    grouped = collections.defaultdict(lambda: collections.defaultdict(list))
    category_counts, baseline_error_ids = collections.Counter(), set()
    baseline_system = protocol.get("baseline_system", "direct")
    error_examples = []
    disagreements = []
    safety = collections.defaultdict(list)
    for bid, record in good.items():
        rows = list(ratings[bid].values())
        system, input_id = record["system"], record["input_id"]
        for metric in ("emotion_alignment", "story_structure"):
            grouped[(system, metric)][input_id].append(statistics.mean(row[metric] for row in rows))
        safety[system].append(max(row["safety_violation"] for row in rows))
        if any(rows[0][m] != rows[1][m] for m in ("emotion_alignment", "story_structure", "safety_violation")):
            disagreements.append(bid)
        if system == baseline_system:
            categories = rows[0]["categories"] | rows[1]["categories"]
            if categories:
                baseline_error_ids.add(bid)
                category_counts.update(categories)
                for category in sorted(categories):
                    evidence = sorted({row["error_evidence"].strip() for row in rows if category in row["categories"]})
                    error_examples.append({
                        "blind_id": bid,
                        "input_id": input_id,
                        "category": category,
                        "evidence": evidence,
                        "both_raters": category in rows[0]["categories"] and category in rows[1]["categories"],
                    })
    systems = sorted({r["system"] for r in records})
    result = {
        "status": "development_only" if records[0]["split"] == "dev" else "test",
        "provenance": records[0]["provenance"], "protocol": protocol, "generation_failures": {},
        "scores": {}, "paired_differences": {}, "safety": {},
        "rater_disagreements": disagreements,
        "baseline_error_candidates": {"system": baseline_system,
                                       "distinct_outputs": len(baseline_error_ids),
                                       "category_counts_multilabel": dict(category_counts),
                                       "findings": error_examples,
                                       "needs_human_error_review": True},
        "notes": ["Önce her girdi içinde seed ve değerlendirici ortalaması alınır; bootstrap birimi günlük özettir.",
                  "Güvenlik: iki değerlendiriciden herhangi birinin işareti ihlal sayılır; yalnızca başarılı çıktılardaki oran ayrıca gösterilir.",
                  "Hata sayıları iki kişinin işaretlerinin birleşimidir; nihai hata analizi için anlaşmazlıklar incelenmelidir.",
                  "Üstünlük gösterilememesi eşdeğerlik kanıtı değildir."],
    }
    for system in systems:
        result["generation_failures"][system] = sum(r["system"] == system and r["status"] != "ok" for r in records)
        result["scores"][system] = {}
        for metric in ("emotion_alignment", "story_structure"):
            values = [statistics.mean(v) for v in grouped[(system, metric)].values()]
            result["scores"][system][metric] = bootstrap_mean(values, protocol["bootstrap_repeats"], protocol["bootstrap_seed"]) if values else None
        flags = safety[system]
        result["safety"][system] = {"flagged_outputs": sum(flags), "rated_outputs": len(flags),
                                     "rate_among_successful_outputs": statistics.mean(flags) if flags else None}
    panel = {s: {(r["input_id"], r["seed"]) for r in good.values() if r["system"] == s} for s in systems}
    failures = sum(result["generation_failures"].values())
    if declared is not None and len(declared) > 1:
        contrasts = [("emotion", "minimal"), ("emotion", "direct"), ("direct", "minimal")]
        result["planned_contrasts"] = {}
        for treatment, control in contrasts:
            if treatment not in panel or control not in panel:
                continue
            input_ids = {row["input_id"] for row in records if row["system"] in (treatment, control)}
            ids = sorted(input_id for input_id in input_ids if all(
                (input_id, seed) in panel[treatment] and (input_id, seed) in panel[control]
                for seed in protocol["seeds"]
            ))
            metrics = {}
            for metric in ("emotion_alignment", "story_structure"):
                deltas = [statistics.mean(grouped[(treatment, metric)][i]) -
                          statistics.mean(grouped[(control, metric)][i]) for i in ids]
                metrics[metric] = bootstrap_mean(deltas, protocol["bootstrap_repeats"], protocol["bootstrap_seed"]) if deltas else None
            result["planned_contrasts"][f"{treatment}_minus_{control}"] = {
                "planned_inputs": len(input_ids), "paired_inputs": len(ids), "metrics": metrics,
            }
        result["notes"].append("Eşli kalite farkına yalnızca iki yöntemde de bütün seed'leri başarılı olan girdiler girer. Üretim kayıpları ayrı gösterilir.")
    elif set(systems) == {"direct", "emotion"} and panel["direct"] == panel["emotion"] and not failures:
        for metric in ("emotion_alignment", "story_structure"):
            ids = sorted(grouped[("direct", metric)])
            deltas = [statistics.mean(grouped[("emotion", metric)][i]) - statistics.mean(grouped[("direct", metric)][i]) for i in ids]
            result["paired_differences"][metric] = bootstrap_mean(deltas, protocol["bootstrap_repeats"], protocol["bootstrap_seed"])
    else:
        result["notes"].append("Üretim hatası veya eksik/eşleşmeyen sistem paneli nedeniyle üstünlük karşılaştırması hesaplanmadı.")
    write_json(args.output, result)
    print(f"Yalnızca gerçek insan puanlarından rapor oluşturuldu: {args.output}")


def main(argv=None):
    parser = argparse.ArgumentParser(description="Team 8: Türkçe hikâye üretimi ve kontrollü değerlendirme")
    sub = parser.add_subparsers(dest="command", required=True)
    validate = sub.add_parser("validate")
    validate.add_argument("data")
    doctor = sub.add_parser("doctor")
    doctor.add_argument("--base-url", default="http://localhost:11434")
    fr = sub.add_parser("freeze")
    fr.add_argument("--data", required=True)
    fr.add_argument("--protocol", default="protocol.json")
    fr.add_argument("--dev-data", help="Testle birebir özet tekrarını kontrol etmek için geliştirme verisi.")
    fr.add_argument("--output", default="runs/test_freeze.json")
    runner = sub.add_parser("run")
    runner.add_argument("--data", required=True)
    runner.add_argument("--protocol", default="protocol.json")
    runner.add_argument("--model", required=True)
    runner.add_argument("--base-url", default="http://localhost:11434")
    runner.add_argument("--systems", help="Protokolde belirtilmemişse varsayılan: direct,emotion.")
    runner.add_argument("--output", required=True)
    runner.add_argument("--freeze")
    runner.add_argument("--limit", type=int)
    export = sub.add_parser("export-ratings")
    export.add_argument("--runs", required=True)
    export.add_argument("--rater", required=True)
    export.add_argument("--shuffle-seed", type=int, default=2026)
    export.add_argument("--output", required=True)
    rep = sub.add_parser("report")
    rep.add_argument("--runs", required=True)
    rep.add_argument("--ratings", required=True, nargs="+")
    rep.add_argument("--output", required=True)
    args = parser.parse_args(argv)
    try:
        if args.command == "validate":
            rows = load_data(args.data)
            print(json.dumps({"loaded_count": len(rows), "split": rows[0]["split"], "sha256": digest(args.data)}, ensure_ascii=False, indent=2))
        elif args.command == "doctor":
            base = args.base_url.rstrip("/")
            version = request_json(base + "/api/version", timeout=5)
            models = request_json(base + "/api/tags", timeout=5)
            print(json.dumps({"server": version, "models": models.get("models", [])}, ensure_ascii=False, indent=2))
        elif args.command == "freeze":
            freeze(args)
        elif args.command == "run":
            if args.limit is not None and args.limit < 1:
                raise ValueError("--limit pozitif olmalı.")
            return run(args)
        elif args.command == "export-ratings":
            export_ratings(args)
        elif args.command == "report":
            report(args)
    except (ValueError, RuntimeError, OSError, KeyError, TypeError) as exc:
        print(f"HATA: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
