"""Real, pinned Turkish emotion classifiers. No training or remote model code.

Run --download once to cache the pinned checkpoints. The serving worker is offline.
stdout is a JSON-lines protocol; model-loading diagnostics go to stderr.
"""

import argparse
import hashlib
import json
import os
import pathlib
import re
import sys
import time

ROOT = pathlib.Path(__file__).resolve().parent.parent
os.environ.setdefault("HF_HOME", str(ROOT / ".data" / "huggingface"))
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")
os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
MODELS = json.loads((ROOT / "emotion" / "models.json").read_text(encoding="utf-8"))


def emit(value):
    print(json.dumps(value, ensure_ascii=False), flush=True)


def sentences(text):
    """Lightweight punctuation segmentation; every returned span is exact input."""
    result = []
    start = 0
    for match in re.finditer(r"[.!?…]+(?=\s|$)|\n+", text):
        segment = text[start:match.end()].strip()
        if segment:
            result.append(segment)
        start = match.end()
    tail = text[start:].strip()
    if tail:
        result.append(tail)
    return result or [text.strip()]


def download():
    from huggingface_hub import snapshot_download
    for spec in MODELS:
        emit({"type": "download", "modelId": spec["id"], "revision": spec["revision"]})
        snapshot_download(
            repo_id=spec["id"], revision=spec["revision"],
            allow_patterns=["*.json", "*.safetensors", "vocab.txt", "README.md", "LICENSE*"],
        )
    marker = ROOT / ".data" / "emotion-models-installed.sha256"
    marker.parent.mkdir(parents=True, exist_ok=True)
    marker.write_text(hashlib.sha256((ROOT / "emotion" / "models.json").read_bytes()).hexdigest() + "\n", encoding="utf-8")
    emit({"type": "download_complete", "models": len(MODELS)})


class Classifiers:
    def __init__(self):
        import torch
        import transformers
        from transformers import AutoModelForSequenceClassification, AutoTokenizer

        torch.set_num_threads(min(4, os.cpu_count() or 1))
        self.torch = torch
        self.versions = {"torch": torch.__version__, "transformers": transformers.__version__, "python": sys.version.split()[0]}
        self.models = []
        for spec in MODELS:
            tokenizer = AutoTokenizer.from_pretrained(spec["id"], revision=spec["revision"], local_files_only=True, trust_remote_code=False, use_fast=True)
            model = AutoModelForSequenceClassification.from_pretrained(
                spec["id"], revision=spec["revision"], local_files_only=True,
                trust_remote_code=False, use_safetensors=True,
            ).to("cpu").eval()
            labels = [str(model.config.id2label[i]) for i in range(model.config.num_labels)]
            if set(labels) != set(spec["labelMap"]):
                raise ValueError("Checkpoint label mapping differs from the pinned manifest")
            self.models.append((spec, tokenizer, model, labels))

    def metadata(self):
        return [
            {"modelId": spec["id"], "revision": spec["revision"], "name": spec["name"], "license": spec["license"], "labels": list(spec["labelMap"].values())}
            for spec, *_ in self.models
        ]

    def predict(self, text, request_id):
        results = []
        for spec, tokenizer, model, native_labels in self.models:
            started = time.monotonic()
            encoded_windows, windows = [], []
            for sentence in sentences(text):
                encoded = tokenizer(
                    sentence, max_length=spec["maxTokens"], truncation=True,
                    return_overflowing_tokens=True, return_offsets_mapping=True,
                    padding="max_length", stride=0,
                )
                for index, offsets in enumerate(encoded["offset_mapping"]):
                    content_offsets = [(a, b) for a, b in offsets if b > a]
                    if not content_offsets:
                        continue
                    first, last = content_offsets[0][0], content_offsets[-1][1]
                    span = sentence[first:last]
                    if not span or span not in text:
                        raise ValueError("Invalid source span")
                    windows.append({"text": span, "tokenCount": len(content_offsets)})
                    encoded_windows.append({k: encoded[k][index] for k in ("input_ids", "attention_mask", "token_type_ids") if k in encoded})
            if not windows:
                raise ValueError("No input tokens")
            distributions = []
            with self.torch.inference_mode():
                for start in range(0, len(encoded_windows), 8):
                    batch = encoded_windows[start:start + 8]
                    tensors = {key: self.torch.tensor([item[key] for item in batch], dtype=self.torch.long) for key in batch[0]}
                    logits = model(**tensors).logits
                    activation = self.torch.sigmoid(logits) if spec["classificationMode"] == "multi_label" else self.torch.softmax(logits, dim=-1)
                    distributions.extend(activation.cpu().tolist())

            labels = [spec["labelMap"][label] for label in native_labels]
            def scored(values):
                return sorted([{"label": label, "score": float(value)} for label, value in zip(labels, values)], key=lambda item: -item["score"])

            for window, scores in zip(windows, distributions):
                window["scores"] = scored(scores)
                window["topLabel"] = window["scores"][0]["label"]
                window["predictedLabels"] = [item["label"] for item in window["scores"] if item["score"] >= spec["decisionThreshold"]] if spec["classificationMode"] == "multi_label" else [window["topLabel"]]
            total = sum(window["tokenCount"] for window in windows)
            multilabel = spec["classificationMode"] == "multi_label"
            aggregate = [max(scores[i] for scores in distributions) if multilabel else sum(scores[i] * window["tokenCount"] for window, scores in zip(windows, distributions)) / total for i in range(len(labels))]
            scores = scored(aggregate)
            result = {
                "modelId": spec["id"], "revision": spec["revision"], "name": spec["name"],
                "license": spec["license"], "labels": labels, "topLabel": scores[0]["label"],
                "scores": scores, "segments": windows, "elapsedMs": round((time.monotonic() - started) * 1000),
                "classificationMode": spec["classificationMode"],
                "predictedLabels": [item["label"] for item in scores if item["score"] >= spec["decisionThreshold"]] if multilabel else [scores[0]["label"]],
                "scoreType": "uncalibrated_sigmoid" if multilabel else "uncalibrated_softmax",
                "aggregation": "per_label_max_of_sentence_windows" if multilabel else "token_weighted_mean_of_sentence_windows",
                "maxTokens": spec["maxTokens"], "truncated": False,
            }
            if multilabel:
                result["decisionThreshold"] = spec["decisionThreshold"]
            results.append(result)
            emit({"type": "model_result", "requestId": request_id, "result": result})
        return {"models": results, "versions": self.versions, "segmentation": "punctuation_sentences_then_token_windows_no_dropped_tokens"}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--download", action="store_true")
    args = parser.parse_args()
    if args.download:
        download()
        return
    try:
        models = Classifiers()
    except Exception as error:
        print(f"Emotion classifiers failed to load: {type(error).__name__}: {error}", file=sys.stderr)
        emit({"type": "startup_error"})
        raise SystemExit(1)
    emit({"type": "ready", "models": models.metadata(), "versions": models.versions})
    for line in sys.stdin:
        request_id = None
        try:
            data = json.loads(line)
            request_id = data.get("id")
            text = data.get("text")
            if not isinstance(text, str) or not 20 <= len(text.strip()) <= 3000:
                raise ValueError("Input must be 20–3000 characters")
            result = models.predict(text, request_id)
            emit({"type": "result", "requestId": request_id, "result": result})
        except Exception as error:
            print(f"Emotion inference failed: {type(error).__name__}", file=sys.stderr)
            emit({"type": "request_error", "requestId": request_id})


if __name__ == "__main__":
    main()
