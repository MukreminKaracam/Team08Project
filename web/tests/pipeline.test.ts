import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseStructuredOutput } from "../server/cli";
import { inputSchema, validateAnalysis } from "../server/prompts";
import { StoryStore } from "../server/store";
import type { Run, StoryInput } from "../src/lib/types";
import { judgeSchema } from "../server/judges";
import { fixtureClassifier, fixtureJudge } from "./emotion-fixtures";

const input: StoryInput = { summary: "Ayşe bugün okuldan ayrılırken üzüldü ve öğretmeniyle konuşunca rahatladı.", childName: "Ayşe", age: "5-6", length: "short", provider: "codex" };
// Isolated software fixtures; never written into the application's story library.
const analysis = { emotions: [{ label: "Üzüntü", evidence: "üzüldü" }], theme: "Ayrılmak", need: "Destek görmek", storyDirection: "Güven veren bir küçük adım.", uncertain: false };
const story = { title: "Software test fixture", paragraphs: ["Birinci test paragrafı.", "İkinci test paragrafı."] };

function terminal(store: StoryStore, id: string): Promise<Run> {
  const existing = store.get(id)!;
  if (existing.status !== "running") return Promise.resolve(existing);
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { store.off("changed", change); reject(new Error("Test timed out")); }, 5000);
    const change = (run: Run) => {
      if (run.id === id && run.status !== "running") {
        clearTimeout(timeout); store.off("changed", change); resolve(run);
      }
    };
    store.on("changed", change);
  });
}

test("Codex adapter returns only the final structured response, excluding reasoning events", () => {
  const stream = [
    { type: "item.completed", item: { type: "reasoning", text: "PRIVATE FIXTURE — must not appear" } },
    { type: "item.completed", item: { type: "agent_message", text: JSON.stringify({ ok: true }) } },
    { type: "turn.completed" },
  ].map((e) => JSON.stringify(e)).join("\n");
  assert.deepEqual(parseStructuredOutput(stream, "codex"), { ok: true });
  assert.throws(() => parseStructuredOutput('{"type":"turn.failed"}', "codex"));
});

test("Claude adapter accepts structured output and rejects an error result", () => {
  assert.deepEqual(parseStructuredOutput(JSON.stringify({ structured_output: { ok: true } }), "claude"), { ok: true });
  assert.throws(() => parseStructuredOutput(JSON.stringify({ is_error: true, result: "not a story" }), "claude"));
  assert.throws(() => parseStructuredOutput(JSON.stringify({ result: "not JSON" }), "claude"));
});

test("Input rejects arbitrary executable names and analysis rejects invented evidence", () => {
  assert.equal(inputSchema.safeParse(input).success, true);
  assert.equal(inputSchema.safeParse({ ...input, provider: "bash" }).success, false);
  assert.equal(inputSchema.safeParse({ ...input, summary: "tiny" }).success, false);
  assert.deepEqual(validateAnalysis(analysis, input.summary), analysis);
  assert.throws(() => validateAnalysis({ ...analysis, emotions: [{ label: "Korku", evidence: "invented evidence" }] }, input.summary));
});

test("The pipeline exposes completed analysis before story generation, persists the story and restores it", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "luna-test-"));
  const phases: string[] = [];
  let calls = 0;
  const store = new StoryStore(directory, async (request) => { calls++; return request.schema === judgeSchema ? fixtureJudge : story; }, fixtureClassifier);
  store.on("changed", (run: Run) => { if (run.analysis && !run.story) phases.push("analysis-visible"); });
  try {
    await store.load();
    const created = await store.start(input, "fixture");
    const completed = await terminal(store, created.id);
    assert.equal(completed.status, "completed");
    assert.equal(calls, 3);
    assert.ok(phases.includes("analysis-visible"));
    assert.equal(completed.stages.filter((s) => s.status === "completed").length, 5);
    assert.equal(completed.emotionReview?.classifiers.length, 3);
    assert.equal(completed.emotionReview?.judges.filter((j) => j.status === "completed").length, 2);
    assert.equal(completed.story?.title, story.title);
    assert.equal(completed.warnings.length, 1); // The short fixture is honestly flagged.
    const restored = new StoryStore(directory);
    await restored.load();
    assert.deepEqual(restored.get(created.id)?.story, story);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("Invalid analysis fails visibly without calling the story generator", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "luna-test-"));
  let calls = 0;
  const store = new StoryStore(directory, async () => { calls++; return { ...fixtureJudge, emotions: [{ label: "korku", evidence: "not in summary" }] }; }, fixtureClassifier);
  try {
    await store.load();
    const created = await store.start(input, "fixture");
    const failed = await terminal(store, created.id);
    assert.equal(failed.status, "failed");
    assert.equal(calls, 2);
    assert.equal(failed.story, null);
    assert.ok(failed.error);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("Only one job runs at a time and cancellation releases the active job", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "luna-test-"));
  const store = new StoryStore(directory, async ({ signal }) => new Promise((_, reject) => {
    const fail = () => reject(new DOMException("cancelled", "AbortError"));
    if (signal.aborted) fail(); else signal.addEventListener("abort", fail, { once: true });
  }), fixtureClassifier);
  try {
    await store.load();
    const created = await store.start(input, "fixture");
    await assert.rejects(() => store.start(input, "fixture"));
    const done = terminal(store, created.id);
    assert.equal(store.cancel(created.id), true);
    const cancelled = await done;
    assert.equal(cancelled.status, "cancelled");
    assert.equal(cancelled.story, null);
    assert.equal(store.active(), undefined);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
