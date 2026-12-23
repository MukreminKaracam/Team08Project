import { EventEmitter } from "node:events";
import { mkdir, readFile, writeFile, rename } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Run, StoryInput, StageId, Provider, OllamaSettings } from "../src/lib/types";
import { storyPrompt, storySchema, storyValidator } from "./prompts";
import { runModel, type ModelRunner } from "./cli";
import { emotionModels, validateBundle, type ClassifierRunner } from "./emotion-models";
import { combineJudges, judgePrompt, judgeSchema, validateJudge } from "./judges";

export class StoryStore extends EventEmitter {
  private runs = new Map<string, Run>();
  private controllers = new Map<string, AbortController>();
  private writeQueue = Promise.resolve();
  constructor(private directory: string, private runner: ModelRunner = runModel, private classifier: ClassifierRunner = emotionModels.analyze) { super(); }

  async load() {
    await mkdir(this.directory, { recursive: true });
    try {
      const rows: Run[] = JSON.parse(await readFile(path.join(this.directory, "runs.json"), "utf-8"));
      if (!Array.isArray(rows)) throw new Error("Invalid history");
      for (const run of rows) {
        if (run.status === "running") {
          run.status = "failed";
          run.error = "Uygulama yeniden başlatıldığı için işlem yarıda kaldı. Yeniden deneyebilirsin.";
          run.stages.forEach((s) => { if (s.status === "running") s.status = "failed"; });
          run.emotionReview?.judges.forEach((judge) => { if (judge.status === "running") { judge.status = "failed"; judge.error = "Uygulama yeniden başlatıldı."; } });
        }
        this.runs.set(run.id, run);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("Masal geçmişi okunamadı. .data/runs.json dosyasını kontrol edin.");
    }
    await this.persist();
  }

  list() { return [...this.runs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)); }
  get(id: string) { return this.runs.get(id); }
  active() { return this.list().find((r) => r.status === "running"); }

  private persist() {
    const snapshot = JSON.stringify(this.list(), null, 2);
    this.writeQueue = this.writeQueue.then(async () => {
      const temporary = path.join(this.directory, "runs.tmp.json");
      await writeFile(temporary, snapshot, { mode: 0o600 });
      await rename(temporary, path.join(this.directory, "runs.json"));
    });
    return this.writeQueue;
  }

  private async changed(run: Run) {
    run.updatedAt = new Date().toISOString();
    run.elapsedMs = Date.now() - Date.parse(run.createdAt);
    await this.persist();
    this.emit("changed", run);
  }

  private log(run: Run, message: string) { run.logs.push({ at: new Date().toISOString(), message }); }
  private begin(run: Run, id: StageId) {
    const stage = run.stages.find((s) => s.id === id)!;
    stage.status = "running";
    stage.startedAt = new Date().toISOString();
  }
  private finish(run: Run, id: StageId) {
    const stage = run.stages.find((s) => s.id === id)!;
    stage.status = "completed";
    stage.title = { input: "Günlük alındı", models: "Üç model tamamlandı", judges: "Judge değerlendirmesi tamamlandı", analysis: "Duygular anlaşıldı", story: "Masal yazıldı", complete: "Masalın hazır" }[id];
    stage.durationMs = stage.startedAt ? Date.now() - Date.parse(stage.startedAt) : 0;
  }

  async start(input: StoryInput, providerVersion: string, judgeVersions: Partial<Record<Provider, string>> = {}, options: { system?: "direct" | "emotion"; comparisonId?: string; writerModel?: string; writerSettings?: OllamaSettings; expectedModelDigest?: string } = {}) {
    if (this.active()) throw new Error("Bir masal hazırlanıyor. Bitmesini bekleyebilir veya işlemi durdurabilirsin.");
    const now = new Date().toISOString();
    const run: Run = {
      id: randomUUID(), status: "running", input, analysis: null, story: null,
      system: options.system || "emotion", comparisonId: options.comparisonId, writerModel: options.writerModel,
      stages: [
        { id: "input", title: "Günlük alındı", status: "completed", durationMs: 0 },
        { id: "models", title: "Üç duygu modeli", status: "pending" },
        { id: "judges", title: "Codex + Claude judge", status: "pending" },
        { id: "story", title: "Masal yazılıyor", status: "pending" },
        { id: "complete", title: "Masalın hazır", status: "pending" },
      ],
      logs: [], createdAt: now, updatedAt: now, elapsedMs: 0, wordCount: 0,
      warnings: [], error: null, providerVersion,
      emotionReview: {
        version: "three-classifiers-two-judges-v2", classifiers: [], classifierVersions: {},
        segmentation: "", classifierAgreement: null, consensus: null,
        judges: (["codex", "claude"] as const).map((provider) => ({ provider, providerVersion: judgeVersions[provider] || providerVersion, status: "pending", candidateOrder: [], result: null, elapsedMs: 0, error: null })),
      },
    };
    if (run.system === "direct") {
      run.stages = run.stages.filter((stage) => !["models", "judges"].includes(stage.id));
      delete run.emotionReview;
    }
    this.runs.set(run.id, run);
    const controller = new AbortController();
    this.controllers.set(run.id, controller);
    this.begin(run, run.system === "direct" ? "story" : "models");
    this.log(run, "Günlük özet alındı.");
    this.log(run, run.system === "direct" ? "Direct zero-shot baseline: ayrı duygu analizi olmadan aynı ortak talimatlarla yazılıyor." : "İki BERTurk ve TabularisAI ile cümle bazında duygu analizi başladı.");
    try { await this.changed(run); } catch (error) {
      this.runs.delete(run.id); this.controllers.delete(run.id); throw error;
    }
    void this.execute(run, controller, options);
    return run;
  }

  private async execute(run: Run, controller: AbortController, writerOptions: { writerSettings?: OllamaSettings; expectedModelDigest?: string }) {
    try {
      if (run.system !== "direct") {
      const review = run.emotionReview!;
      const output = await this.classifier(run.input.summary, controller.signal, (model) => {
        if (controller.signal.aborted) return;
        review.classifiers = [...review.classifiers.filter((m) => m.modelId !== model.modelId), model];
        this.log(run, `${model.name}: ${model.predictedLabels?.length ? model.predictedLabels.join(", ") : model.classificationMode === "multi_label" ? "eşik üstünde etiket yok" : model.topLabel} tahmini döndü.`);
        void this.changed(run).catch(() => {});
      });
      if (controller.signal.aborted) throw new DOMException("İşlem durduruldu.", "AbortError");
      const bundle = validateBundle(output, run.input.summary);
      review.classifiers = bundle.models;
      review.classifierVersions = bundle.versions;
      review.segmentation = bundle.segmentation;
      const signatures = bundle.models.map((model) => JSON.stringify([...(model.predictedLabels || [model.topLabel])].sort()));
      review.classifierAgreement = signatures.every((labels) => labels === signatures[0]);
      this.finish(run, "models");
      this.begin(run, "judges");
      this.log(run, review.classifierAgreement ? "Sınıflandırıcılar aynı duygu etiketlerini seçti. Bağımsız judge incelemesi başlıyor." : "Sınıflandırıcılar farklı duygu etiketleri seçti. Uyuşmazlık judge incelemesine aktarıldı.");
      await this.changed(run);
      const flip = parseInt(run.id.slice(-1), 16) % 2;
      const results = await Promise.allSettled(review.judges.map(async (judge, index) => {
        const shift = parseInt(run.id.slice(-2), 16) % bundle.models.length;
        const rotated = [...bundle.models.slice(shift), ...bundle.models.slice(0, shift)];
        const candidates = (flip + index) % 2 ? [...rotated].reverse() : rotated;
        judge.candidateOrder = candidates.map((m) => m.modelId);
        judge.status = "running";
        const started = Date.now();
        await this.changed(run);
        try {
          const response = await this.runner({ provider: judge.provider, prompt: judgePrompt(run.input, candidates), schema: judgeSchema, signal: controller.signal });
          if (controller.signal.aborted) throw new DOMException("İşlem durduruldu.", "AbortError");
          judge.result = validateJudge(response, run.input.summary);
          judge.status = "completed";
          this.log(run, `${judge.provider === "codex" ? "Codex" : "Claude"} judge incelemesi tamamlandı.`);
        } catch (error) {
          judge.status = controller.signal.aborted ? "cancelled" : "failed";
          judge.error = controller.signal.aborted ? null : error instanceof Error && error.name !== "ZodError" && error.name !== "SyntaxError" ? error.message : "Judge yanıtı beklenen biçimde değil.";
          throw error;
        } finally { judge.elapsedMs = Date.now() - started; await this.changed(run); }
      }));
      if (controller.signal.aborted) throw new DOMException("İşlem durduruldu.", "AbortError");
      if (results.some((result) => result.status === "rejected")) throw new Error("İki judge incelemesinin tamamı alınamadı. Kısmi sonuçlar panelde korundu; masal üretilmedi.");
      const combined = combineJudges(review.judges, run.input.provider);
      run.analysis = combined.analysis;
      run.analysisContextProvider = run.input.provider === "claude" ? "claude" : "codex";
      review.consensus = combined.consensus;
      if (combined.consensus.status !== "agreement") run.warnings.push("Codex ve Claude duygu etiketlerinde tamamen uzlaşmadı; belirsiz yorumlar ayrıca gösteriliyor.");
      this.finish(run, "judges");
      this.begin(run, "story");
      this.log(run, "İki judge sonucu birleştirildi. Son duygu bağlamıyla masal üretimi başladı.");
      await this.changed(run);
      }
      run.generationPrompt = storyPrompt(run.input, run.analysis);
      const story = await this.runner({ provider: run.input.provider, model: run.writerModel, prompt: run.generationPrompt, schema: storySchema, signal: controller.signal, ollamaSettings: writerOptions.writerSettings, expectedModelDigest: writerOptions.expectedModelDigest, onExecution: (execution) => { run.writerExecution = execution; } });
      if (controller.signal.aborted) throw new DOMException("İşlem durduruldu.", "AbortError");
      const parsedStory = storyValidator.safeParse(story);
      if (!parsedStory.success) {
        run.writerValidationErrors = parsedStory.error.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }));
        throw new Error("Yazar beklenen masal biçimini sağlamadı. Başarısız deneme ve varsa ham model çıktısı kaydedildi.");
      }
      run.story = parsedStory.data;
      run.wordCount = run.story.paragraphs.join(" ").trim().split(/\s+/u).length;
      const [min, max] = run.input.length === "short" ? [250, 350] : [350, 500];
      if (run.wordCount < min || run.wordCount > max) run.warnings.push(`Masal ${run.wordCount} kelime; seçilen ${min}–${max} kelime hedefinin dışında.`);
      this.finish(run, "story");
      this.finish(run, "complete");
      run.status = "completed";
      this.log(run, `Masal tamamlandı ve kitaplığına kaydedildi. ${run.wordCount} kelime.`);
    } catch (error) {
      const cancelled = controller.signal.aborted;
      run.status = cancelled ? "cancelled" : "failed";
      run.error = cancelled ? null : error instanceof Error && error.name !== "ZodError" && error.name !== "SyntaxError"
        ? error.message : "Model yanıtı beklenen biçimde gelmedi. Yeniden deneyebilirsin.";
      const stage = run.stages.find((s) => s.status === "running");
      if (stage) {
        stage.status = cancelled ? "cancelled" : "failed";
        stage.durationMs = stage.startedAt ? Date.now() - Date.parse(stage.startedAt) : 0;
      }
      this.log(run, cancelled ? "İşlem senin isteğinle durduruldu." : run.error!);
    } finally {
      this.controllers.delete(run.id);
      await this.changed(run).catch((error) => console.error("Masal kaydedilemedi:", error instanceof Error ? error.message : "unknown"));
    }
  }

  cancel(id: string) {
    const controller = this.controllers.get(id);
    if (!controller) return false;
    controller.abort();
    return true;
  }
}
