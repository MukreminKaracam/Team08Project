import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { StoryStore } from "../server/store";
import { ComparisonStore } from "../server/comparisons";
import { comparisonMetrics } from "../server/comparison-metrics";
import { storyPrompt } from "../server/prompts";
import { judgeSchema } from "../server/judges";
import { fixtureClassifier, fixtureJudge, fixtureSummary } from "./emotion-fixtures";
import type { Comparison, ReviewSession, Run, StoryInput } from "../src/lib/types";

const input: StoryInput = { summary: fixtureSummary, childName: "Ayşe", age: "5-6", length: "short", provider: "codex" };
const story = { title: "SOFTWARE FIXTURE ONLY", paragraphs: ["Bu yalnızca geçici yazılım testidir.", "Puanlar gerçek insan değerlendirmesi değildir."] };
async function waitDone(pairs: ComparisonStore, id: string) {
  for (let i = 0; i < 200; i++) { const row = pairs.detail(id)!; if (row.status !== "running") return row; await new Promise((resolve) => setTimeout(resolve, 10)); }
  throw new Error("Test timed out");
}

test("Direct and treatment use identical story instructions, only treatment adds emotion context", () => {
  const direct = storyPrompt(input, null), method = storyPrompt(input, fixtureJudge);
  const [directRules, directData] = direct.split("INPUT DATA:\n"), [methodRules, methodData] = method.split("INPUT DATA:\n");
  assert.equal(directRules, methodRules);
  assert.equal("emotion_context" in JSON.parse(directData), false);
  const payload = JSON.parse(methodData); delete payload.emotion_context;
  assert.deepEqual(payload, JSON.parse(directData));
});

test("A pair pins one writer model, executes direct once and treatment with 2 judges, restores and blinds ratings", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "luna-comparison-"));
  const calls: { model?: string; prompt: string; judge: boolean }[] = [];
  const store = new StoryStore(directory, async (request) => { calls.push({ model: request.model, prompt: request.prompt, judge: request.schema === judgeSchema }); return request.schema === judgeSchema ? fixtureJudge : story; }, fixtureClassifier);
  const pairs = new ComparisonStore(directory, store);
  try {
    await store.load(); await pairs.load();
    const pair = await pairs.start(input, "test-model-v1", { codex: "fixture", claude: "fixture" });
    const done = await waitDone(pairs, pair.id);
    assert.equal(done.status, "completed"); assert.equal(calls.length, 4);
    assert.equal(done.runs.direct?.emotionReview, undefined); assert.equal(done.runs.direct?.analysis, null);
    assert.equal(done.runs.emotion?.emotionReview?.classifiers.length, 3);
    assert.ok(calls.filter((c) => !c.judge).every((c) => c.model === "test-model-v1"));
    assert.equal(pairs.metrics()[0].human.direct.alignment.mean, null);
    const second = await pairs.start({ ...input, summary: input.summary + " Sonra eve döndü." }, "test-model-v1", { codex: "fixture", claude: "fixture" });
    await waitDone(pairs, second.id);
    assert.equal(pair.promptHash, second.promptHash); // Protocol grouping must not hash the individual input.
    assert.equal(pairs.metrics().length, 1);
    const a = await pairs.createReview(pair.id, "rater_one"), b = await pairs.createReview(pair.id, "rater_two");
    const blind = pairs.blind(a.token)!;
    assert.equal("system" in blind.stories[0], false); assert.equal("writerModel" in blind, false); assert.equal("provider" in blind.input, false);
    assert.equal(blind.completed, false);
    await assert.rejects(() => pairs.createReview(pair.id, "third_rater"));
    const raw = { scores: [1,2].map(() => ({ alignment: 3, structure: 4, safety: false, categories: [], evidence: "" })) };
    await pairs.rate(a.token, raw);
    assert.equal(pairs.metrics()[0].ratedComparisons, 0); // A partially rated pair does not enter either arm.
    await assert.rejects(() => pairs.rate(a.token, raw));
    await assert.rejects(() => pairs.rate(b.token, { scores: raw.scores.map((s) => ({ ...s, safety: true })) }));
    await assert.rejects(() => pairs.rate(b.token, { scores: raw.scores.map((s) => ({ ...s, categories: ["weak_story_arc"], evidence: "Not present in either story" })) }));
    await pairs.rate(b.token, raw);
    const metrics = pairs.metrics()[0]; assert.equal(metrics.ratedComparisons, 1); assert.equal(metrics.independentInputs, 1);
    assert.equal(metrics.human.direct.alignment.mean, 3); assert.equal(metrics.difference.alignment.mean, 0); assert.equal(metrics.difference.alignment.ci95, null);
    assert.equal(metrics.agreement.alignmentExact, 2);
    const restored = new ComparisonStore(directory, store); await restored.load(); assert.equal(restored.metrics()[0].ratedComparisons, 1);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("Repeated inputs are one cluster; paired bootstrap and conservative safety use aligned complete ratings", () => {
  const pairs: Comparison[] = [], sessions: ReviewSession[] = []; const runs = new Map<string, Run>();
  for (let i = 0; i < 3; i++) {
    const pair = { id: `pair${i}`, input: { ...input, summary: i < 2 ? "Repeated source summary" : "A different source summary" }, writerModel: "fixture-model", promptHash: "same-protocol", split: "dev", status: "completed", order: ["direct", "emotion"], runIds: { direct: `d${i}`, emotion: `e${i}` }, createdAt: "", updatedAt: "", error: null } as Comparison;
    pairs.push(pair);
    for (const system of ["direct", "emotion"] as const) runs.set(pair.runIds[system]!, { input: pair.input, status: "completed", elapsedMs: 1000, wordCount: 300 } as Run);
    for (let r = 0; r < 2; r++) {
      const order = r ? ["emotion", "direct"] as const : ["direct", "emotion"] as const;
      sessions.push({ token: `${i}${r}`, comparisonId: pair.id, raterId: `human${r}`, order: [...order], createdAt: "", completedAt: "", scores: order.map((system) => ({ alignment: system === "direct" ? 2 : 4, structure: 3, safety: system === "direct" && r === 1, categories: system === "direct" ? ["weak_story_arc"] : [], evidence: "SOFTWARE FIXTURE" })) });
    }
  }
  const stats = comparisonMetrics(pairs, sessions, (id) => runs.get(id))[0];
  assert.equal(stats.independentInputs, 2); assert.equal(stats.ratedComparisons, 3);
  assert.equal(stats.difference.alignment.mean, 2); assert.deepEqual(stats.difference.alignment.ci95, [2,2]);
  assert.equal(stats.human.direct.safetyFlagged, 3); assert.equal(stats.human.emotion.safetyFlagged, 0);
  assert.equal(stats.baselineErrors.categoryCounts.weak_story_arc, 3);
});

test("A failed arm leaves a failed pair, no evaluation session, and no invented score", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "luna-comparison-fail-"));
  const store = new StoryStore(directory, async () => { throw new Error("Fixture failure"); }, fixtureClassifier);
  const pairs = new ComparisonStore(directory, store);
  try {
    await store.load(); await pairs.load(); const pair = await pairs.start(input, "test-model", {}); const done = await waitDone(pairs, pair.id);
    assert.equal(done.status, "failed"); await assert.rejects(() => pairs.createReview(pair.id, "human"));
    assert.equal(pairs.metrics()[0].human.direct.alignment.mean, null);
  } finally { await rm(directory, { recursive: true, force: true }); }
});


test("Cancelling a pair aborts its owned arm and never starts the other arm", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "luna-comparison-cancel-"));
  const store = new StoryStore(directory, async ({ signal }) => new Promise((_, reject) => {
    const abort = () => reject(new DOMException("cancelled", "AbortError"));
    if (signal.aborted) abort(); else signal.addEventListener("abort", abort, { once: true });
  }), fixtureClassifier);
  const pairs = new ComparisonStore(directory, store);
  try {
    await store.load(); await pairs.load(); const pair = await pairs.start(input, "test-model", {});
    for (let i = 0; i < 100 && !Object.keys(pairs.detail(pair.id)!.runIds).length; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(pairs.cancel(pair.id), true);
    const done = await waitDone(pairs, pair.id);
    assert.equal(done.status, "cancelled"); assert.equal(Object.keys(done.runIds).length, 1);
    assert.equal(store.active(), undefined); assert.equal(pairs.active(), undefined);
    await assert.rejects(() => pairs.createReview(pair.id, "human"));
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("Local paired writers receive identical seed, options and checkpoint metadata", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "luna-local-pair-"));
  const writerCalls: { seed?: number; digest?: string }[] = [];
  const store = new StoryStore(directory, async (r) => { if (r.schema === judgeSchema) return fixtureJudge; writerCalls.push({ seed: r.ollamaSettings?.seed, digest: r.expectedModelDigest }); return story; }, fixtureClassifier);
  let checkpoint = "fixture-digest";
  const pairs = new ComparisonStore(directory, store, async (model) => ({ model, digest: checkpoint, version: "fixture-version", quantization: "fixture" }));
  try {
    await store.load(); await pairs.load();
    const created = await pairs.start({ ...input, provider: "ollama" }, "fixture-local-model", { codex: "fixture", claude: "fixture" }, 29);
    const done = await waitDone(pairs, created.id);
    assert.equal(done.status, "completed"); assert.equal(done.modelDigest, "fixture-digest");
    assert.deepEqual(writerCalls, [{ seed: 29, digest: "fixture-digest" }, { seed: 29, digest: "fixture-digest" }]);
    assert.equal(done.runs.emotion?.analysisContextProvider, "codex");
    assert.equal(pairs.metrics()[0].writerVersion, "fixture-version");
    const repeat = await pairs.start({ ...input, provider: "ollama" }, "fixture-local-model", {}, 43);
    await waitDone(pairs, repeat.id);
    assert.equal(repeat.writerFingerprint, created.writerFingerprint); // Seed repetitions stay in one protocol group.
    checkpoint = "different-checkpoint";
    const changed = await pairs.start({ ...input, provider: "ollama" }, "fixture-local-model", {}, 29);
    await waitDone(pairs, changed.id);
    assert.notEqual(changed.writerFingerprint, created.writerFingerprint);
    assert.equal(pairs.metrics().length, 2); // A changed checkpoint must not pool with previous human results.

  } finally { await rm(directory, { recursive: true, force: true }); }
});
