import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { access } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import type { ClassifierBundle, ClassifierPrediction } from "../src/lib/types";
import manifest from "../emotion/models.json";

export const emotionLabels = ["mutluluk", "üzüntü", "öfke", "korku", "şaşkınlık", "tiksinti", "sevgi", "nötr", "küçümseme", "engellenmişlik", "minnettarlık"] as const;
const score = z.object({ label: z.enum(emotionLabels), score: z.number().finite().min(0).max(1) });
const prediction = z.object({
  modelId: z.string(), revision: z.string(), name: z.string(), license: z.string(),
  labels: z.array(z.enum(emotionLabels)), topLabel: z.enum(emotionLabels), scores: z.array(score),
  segments: z.array(z.object({ text: z.string().min(1), tokenCount: z.number().int().positive(), topLabel: z.enum(emotionLabels), scores: z.array(score), predictedLabels: z.array(z.enum(emotionLabels)).optional() })).min(1),
  elapsedMs: z.number().nonnegative(), scoreType: z.enum(["uncalibrated_softmax", "uncalibrated_sigmoid"]),
  classificationMode: z.enum(["single_label", "multi_label"]).optional(),
  predictedLabels: z.array(z.enum(emotionLabels)).optional(), decisionThreshold: z.number().min(0).max(1).optional(),
  aggregation: z.string(), maxTokens: z.number().int().positive(), truncated: z.literal(false),
});
const bundleSchema = z.object({ models: z.array(prediction).length(manifest.length), versions: z.record(z.string()), segmentation: z.string() });
export type ClassifierRunner = (summary: string, signal: AbortSignal, onModel?: (model: ClassifierPrediction) => void) => Promise<ClassifierBundle>;

export function validateBundle(value: unknown, summary: string): ClassifierBundle {
  const bundle = bundleSchema.parse(value);
  if (new Set(bundle.models.map((m) => m.modelId)).size !== manifest.length) throw new Error("Üç farklı duygu modeli gerekli.");
  for (const model of bundle.models) {
    const spec = manifest.find((m) => m.id === model.modelId);
    if (!spec || model.revision !== spec.revision) throw new Error("Duygu modeli sürümü beklenen kayıtla eşleşmiyor.");
    const multi = spec.classificationMode === "multi_label";
    if (model.classificationMode !== spec.classificationMode || model.scoreType !== (multi ? "uncalibrated_sigmoid" : "uncalibrated_softmax") || model.maxTokens !== spec.maxTokens || model.decisionThreshold !== spec.decisionThreshold) throw new Error("Duygu modelinin skor yöntemi veya eşiği beklenen ayarla eşleşmiyor.");
    const expected = Object.values(spec.labelMap).filter((label): label is string => typeof label === "string");
    if (JSON.stringify([...model.labels].sort()) !== JSON.stringify([...expected].sort())) throw new Error("Duygu modeli sınıfları eşleşmiyor.");
    for (const distribution of [model.scores, ...model.segments.map((s) => s.scores)]) {
      if (distribution.length !== expected.length || new Set(distribution.map((s) => s.label)).size !== expected.length || distribution.some((s) => !expected.includes(s.label)) || (!multi && Math.abs(distribution.reduce((sum, s) => sum + s.score, 0) - 1) > .001)) throw new Error("Duygu modeli skorları geçersiz.");
    }
    if (model.segments.some((s) => !summary.includes(s.text))) throw new Error("Sınıflandırılan metin, günlük özetiyle eşleşmiyor.");
    for (const item of [model, ...model.segments]) {
      const sorted = [...item.scores].sort((a, b) => b.score - a.score);
      if (item.topLabel !== sorted[0].label) throw new Error("Model etiketi skorlarıyla eşleşmiyor.");
      const picked = multi ? sorted.filter((s) => s.score >= spec.decisionThreshold!).map((s) => s.label) : [item.topLabel];
      if (!item.predictedLabels || JSON.stringify([...item.predictedLabels].sort()) !== JSON.stringify([...picked].sort())) throw new Error("Modelin seçtiği duygu etiketleri skorlarıyla veya eşikle eşleşmiyor.");
    }
  }
  return bundle;
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
type Pending = { resolve: (value: unknown) => void; reject: (error: Error) => void; onModel?: (model: ClassifierPrediction) => void };

export class EmotionModels {
  private child?: ChildProcessWithoutNullStreams;
  private pending = new Map<string, Pending>();
  private startup?: Promise<void>;
  private state: "not_started" | "loading" | "ready" | "error" = "not_started";
  private versions: Record<string, string> = {};

  status() { return { state: this.state, models: manifest.map((m) => ({ id: m.id, name: m.name, revision: m.revision, license: m.license })), versions: this.versions }; }

  async ready() {
    if (this.state === "ready" && this.child) return;
    if (this.startup) return this.startup;
    this.state = "loading";
    const python = process.env.LUNA_EMOTION_PYTHON || path.join(root, ".venv-emotion/bin/python");
    this.startup = (async () => {
      try { await access(python); }
      catch { this.state = "error"; throw new Error("Duygu modelleri kurulu değil. Önce web/emotion/setup.sh çalıştırılmalı."); }
      return new Promise<void>((resolve, reject) => {
      const child = spawn(python, ["-u", path.join(root, "emotion/worker.py")], { cwd: root, shell: false, stdio: ["pipe", "pipe", "pipe"] });
      this.child = child;
      let buffer = "";
      let diagnostic = "";
      let loaded = false;
      const timeout = setTimeout(() => { child.kill("SIGTERM"); reject(new Error("Duygu modelleri zamanında yüklenemedi.")); }, 90000).unref();
      const fail = () => {
        clearTimeout(timeout);
        if (this.child !== child) { if (!loaded) reject(new DOMException("Duygu modeli işlemi durduruldu.", "AbortError")); return; }
        this.state = "error"; this.child = undefined; this.startup = undefined;
        const error = new Error("Duygu modelleri çalıştırılamadı. Model kurulumunu kontrol edip yeniden deneyin.");
        if (!loaded) { if (diagnostic.trim()) console.error("Duygu modeli yükleme:", diagnostic.slice(-2500)); reject(error); }
        for (const task of this.pending.values()) task.reject(error);
        this.pending.clear();
      };
      child.stdout.on("data", (chunk: Buffer) => {
        buffer += chunk.toString("utf-8");
        if (buffer.length > 4_000_000) { child.kill("SIGTERM"); fail(); return; }
        let index;
        while ((index = buffer.indexOf("\n")) !== -1) {
          const line = buffer.slice(0, index); buffer = buffer.slice(index + 1);
          let message;
          try { message = JSON.parse(line); } catch { continue; }
          if (message.type === "ready") { loaded = true; this.state = "ready"; this.versions = message.versions; clearTimeout(timeout); resolve(); }
          if (message.type === "startup_error") { child.kill("SIGTERM"); fail(); }
          const task = this.pending.get(message.requestId);
          if (!task) continue;
          if (message.type === "model_result") {
            const parsed = prediction.safeParse(message.result);
            if (parsed.success) task.onModel?.(parsed.data);
          }
          if (message.type === "result") { this.pending.delete(message.requestId); task.resolve(message.result); }
          if (message.type === "request_error") { this.pending.delete(message.requestId); task.reject(new Error("Duygu sınıflandırıcıları girdiyi işleyemedi.")); }
        }
      });
      child.stderr.on("data", (chunk: Buffer) => { diagnostic = (diagnostic + chunk.toString()).slice(-4000); });
      child.stdin.on("error", () => {});
      child.on("error", fail); child.on("close", fail);
      });
    })();
    try { await this.startup; } catch (error) { this.startup = undefined; throw error; }
  }

  analyze: ClassifierRunner = async (summary, signal, onModel) => {
    if (signal.aborted) throw new DOMException("İşlem durduruldu.", "AbortError");
    await this.ready();
    if (signal.aborted) throw new DOMException("İşlem durduruldu.", "AbortError");
    const value = await new Promise<unknown>((resolve, reject) => {
      const id = randomUUID();
      const abort = () => { cleanup(); this.pending.delete(id); reject(new DOMException("İşlem durduruldu.", "AbortError")); this.stop(); };
      const timer = setTimeout(() => { cleanup(); this.pending.delete(id); reject(new Error("Duygu sınıflandırması zaman aşımına uğradı.")); this.stop(); }, 60000).unref();
      const cleanup = () => { clearTimeout(timer); signal.removeEventListener("abort", abort); };
      this.pending.set(id, { resolve: (data) => { cleanup(); resolve(data); }, reject: (error) => { cleanup(); reject(error); }, onModel });
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) { abort(); return; }
      this.child!.stdin.write(JSON.stringify({ id, text: summary }) + "\n");
    });
    return validateBundle(value, summary);
  };

  stop() {
    const child = this.child;
    this.child = undefined; this.startup = undefined; this.state = "not_started";
    child?.kill("SIGTERM");
    const error = new DOMException("Duygu modeli işlemi durduruldu.", "AbortError");
    for (const task of this.pending.values()) task.reject(error);
    this.pending.clear();
  }
}

export const emotionModels = new EmotionModels();
