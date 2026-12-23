import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import type { BlindReview, Comparison, ComparisonDetail, ComparisonSystem, Provider, ReviewSession, Run, StoryInput } from "../src/lib/types";
import { defaultOllamaSettings, ollamaIdentity } from "./ollama";
import { StoryStore } from "./store";
import { judgePrompt, combineJudges } from "./judges";
import modelManifest from "../emotion/models.json";
import { storyPrompt, storySchema } from "./prompts";
import { comparisonMetrics } from "./comparison-metrics";

export const errorCategories = ["emotion_mismatch", "unsupported_inference", "weak_story_arc", "abrupt_ending", "unsafe_content", "language_problem", "length_violation", "missing_personalization"] as const;
export const ratingValidator = z.object({ scores: z.array(z.object({ alignment: z.number().int().min(1).max(5), structure: z.number().int().min(1).max(5), safety: z.boolean(), categories: z.array(z.enum(errorCategories)).max(8), evidence: z.string().max(4000) }).strict()).length(2) }).strict();
export const comparisonModelValidator = z.string().trim().min(1).max(120).regex(/^[a-zA-Z0-9][a-zA-Z0-9._:-]*$/, "Geçerli, açık bir model kimliği yazın.").refine((model) => !["sonnet", "opus", "haiku", "default", "best"].includes(model.toLowerCase()), "Karşılaştırma için değişken takma ad yerine açık model kimliği kullanın.");
export class ComparisonStore {
  private pairs = new Map<string, Comparison>();
  private sessions: ReviewSession[] = [];
  private queue = Promise.resolve();
  private stopping = new Set<string>();
  constructor(private directory: string, private stories: StoryStore, private identity = ollamaIdentity) {}
  async load() {
    await mkdir(this.directory, { recursive: true });
    try {
      const saved = JSON.parse(await readFile(path.join(this.directory, "comparisons.json"), "utf8"));
      this.sessions = saved.sessions;
      for (const pair of saved.pairs as Comparison[]) {
        if (pair.status === "running") { pair.status = "failed"; pair.error = "Sunucu yeniden başladı; karşılaştırma yarıda kaldı. Kısmi çıktılar korundu."; }
        this.pairs.set(pair.id, pair);
      }
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("Karşılaştırma geçmişi okunamadı."); }
    await this.save();
  }
  private save() {
    const text = JSON.stringify({ pairs: this.list(), sessions: this.sessions }, null, 2);
    this.queue = this.queue.then(async () => {
      const temp = path.join(this.directory, "comparisons.tmp.json");
      await writeFile(temp, text, { mode: 0o600 }); await rename(temp, path.join(this.directory, "comparisons.json"));
    });
    return this.queue;
  }
  list() { return [...this.pairs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)); }
  active() { return this.list().find((p) => p.status === "running"); }
  detail(id: string): ComparisonDetail | undefined {
    const pair = this.pairs.get(id); if (!pair) return;
    return { ...pair, runs: Object.fromEntries(Object.entries(pair.runIds).map(([system, runId]) => [system, this.stories.get(runId!)])), reviews: this.sessions.filter((s) => s.comparisonId === id).map((s) => ({ raterId: s.raterId, token: s.token, completed: !!s.scores })) };
  }
  async start(input: StoryInput, writerModel: string, versions: Partial<Record<Provider, string>>, seed = 17) {
    if (this.active() || this.stories.active()) throw new Error("Önce çalışan işlemin bitmesini bekleyin.");
    comparisonModelValidator.parse(writerModel);
    z.number().int().min(0).max(2147483647).parse(seed);
    const identity = input.provider === "ollama" ? await this.identity(writerModel) : null;
    if (this.active() || this.stories.active()) throw new Error("Önce çalışan işlemin bitmesini bekleyin.");
    const writerSettings = identity ? { ...defaultOllamaSettings, seed } : undefined;
    const now = new Date().toISOString();
    const promptHash = createHash("sha256").update(storyPrompt({ ...input, summary: "[daily_summary]", childName: "[child_name]", age: "5-6", length: "short" }, null)).update(JSON.stringify(storySchema)).update(judgePrompt.toString()).update(combineJudges.toString()).update(JSON.stringify(modelManifest)).digest("hex");
    const pair: Comparison = { id: randomUUID(), input, writerModel, promptHash, split: "dev", status: "running", order: randomInt(2) ? ["direct", "emotion"] : ["emotion", "direct"], runIds: {}, createdAt: now, updatedAt: now, error: null };
    if (identity) {
      pair.writerSettings = writerSettings; pair.modelDigest = identity.digest; pair.writerVersion = identity.version;
      pair.writerFingerprint = createHash("sha256").update(JSON.stringify({ digest: identity.digest, version: identity.version, temperature: writerSettings!.temperature, numPredict: writerSettings!.numPredict, numCtx: writerSettings!.numCtx, numThreads: writerSettings!.numThreads })).digest("hex");
    }
    this.pairs.set(pair.id, pair);
    try { await this.save(); } catch (e) { this.pairs.delete(pair.id); throw e; }
    void this.execute(pair, versions);
    return pair;
  }
  private async execute(pair: Comparison, versions: Partial<Record<Provider, string>>) {
    try {
      for (const system of pair.order) {
        if (this.stopping.has(pair.id)) break;
        const run = await this.stories.start(pair.input, pair.writerVersion || versions[pair.input.provider] || "unknown", versions, { system, comparisonId: pair.id, writerModel: pair.writerModel, writerSettings: pair.writerSettings, expectedModelDigest: pair.modelDigest });
        pair.runIds[system] = run.id; await this.save();
        if (this.stopping.has(pair.id)) this.stories.cancel(run.id);
        await this.terminal(run.id);
        if (this.stopping.has(pair.id)) break;
        if (this.stories.get(run.id)?.status !== "completed") throw new Error("Bir üretim tamamlanamadı. Kısmi sonuçlar saklandı; iki masal tamamlanmadan puanlama açılmaz.");
      }
      pair.status = this.stopping.has(pair.id) ? "cancelled" : "completed";
    } catch (error) { pair.status = this.stopping.has(pair.id) ? "cancelled" : "failed"; pair.error = error instanceof Error ? error.message : "Karşılaştırma tamamlanamadı."; }
    finally { pair.updatedAt = new Date().toISOString(); this.stopping.delete(pair.id); await this.save().catch(() => {}); }
  }
  private terminal(id: string) {
    if (this.stories.get(id)?.status !== "running") return Promise.resolve();
    return new Promise<void>((resolve) => {
      const listener = (run: Run) => { if (run.id === id && run.status !== "running") { this.stories.off("changed", listener); resolve(); } };
      this.stories.on("changed", listener);
      if (this.stories.get(id)?.status !== "running") { this.stories.off("changed", listener); resolve(); }
    });
  }
  cancel(id: string) {
    const pair = this.pairs.get(id); if (!pair || pair.status !== "running") return false;
    this.stopping.add(id);
    for (const runId of Object.values(pair.runIds)) this.stories.cancel(runId!);
    return true;
  }
  async createReview(id: string, rawRater: string) {
    const pair = this.pairs.get(id);
    if (!pair || pair.status !== "completed") throw new Error("Önce iki masal da tamamlanmalı.");
    const raterId = z.string().trim().min(2).max(40).parse(rawRater).toLocaleLowerCase("tr-TR");
    const existing = this.sessions.find((s) => s.comparisonId === id && s.raterId === raterId);
    if (existing) return existing;
    if (this.sessions.filter((s) => s.comparisonId === id).length >= 2) throw new Error("Bu karşılaştırmanın iki değerlendiricisi zaten atanmış.");
    const session: ReviewSession = { token: randomBytes(24).toString("hex"), comparisonId: id, raterId, order: randomInt(2) ? ["direct", "emotion"] : ["emotion", "direct"], scores: null, createdAt: new Date().toISOString(), completedAt: null };
    this.sessions.push(session); await this.save(); return session;
  }
  blind(token: string): BlindReview | undefined {
    const session = this.sessions.find((s) => s.token === token); if (!session) return;
    const pair = this.pairs.get(session.comparisonId)!;
    return { comparisonId: pair.id, raterId: session.raterId, input: { summary: pair.input.summary, childName: pair.input.childName, age: pair.input.age, length: pair.input.length }, stories: session.order.map((system, i) => ({ label: `Masal ${i + 1}`, story: this.stories.get(pair.runIds[system]!)!.story! })), completed: !!session.scores };
  }
  async rate(token: string, raw: unknown) {
    const session = this.sessions.find((s) => s.token === token);
    if (!session) throw new Error("Değerlendirme bulunamadı.");
    if (session.scores) throw new Error("Tamamlanan değerlendirme değiştirilemez.");
    const result = ratingValidator.parse(raw);
    const pair = this.pairs.get(session.comparisonId)!;
    result.scores.forEach((score, i) => {
      if (new Set(score.categories).size !== score.categories.length) throw new Error("Hata kategorisi tekrarlanamaz.");
      if (score.safety && !score.categories.includes("unsafe_content")) throw new Error("Güvenlik ihlali için unsafe_content kategorisini işaretleyin.");
      if (!score.safety && score.categories.includes("unsafe_content")) throw new Error("unsafe_content için güvenlik ihlali alanını da işaretleyin.");
      if (score.safety || score.categories.length) {
        const text = this.stories.get(pair.runIds[session.order[i]]!)!.story!.paragraphs.join("\n\n");
        if (!score.evidence.trim() || !text.includes(score.evidence)) throw new Error("İşaretlenen hata için masalın gövdesinden birebir bir alıntı yazın.");
      }
    });
    session.scores = result.scores; session.completedAt = new Date().toISOString(); await this.save();
  }
  metrics() { return comparisonMetrics(this.list(), this.sessions, (id) => this.stories.get(id)); }
  exportRows() {
    return this.sessions.filter((s) => s.scores).flatMap((s) => s.order.map((system, i) => ({ comparisonId: s.comparisonId, raterId: s.raterId, system, ...s.scores![i], categories: s.scores![i].categories.join(";"), completedAt: s.completedAt })));
  }
}
