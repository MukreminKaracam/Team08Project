import { test } from "node:test";
import assert from "node:assert/strict";
import { runOllama, ollamaIdentity, defaultOllamaSettings } from "../server/ollama";
import type { ModelRequest } from "../server/cli";
import { combineJudges } from "../server/judges";
import { fixtureJudge } from "./emotion-fixtures";
import type { JudgeAssessment, OllamaExecution } from "../src/lib/types";
const request = (): ModelRequest => ({ provider: "ollama", model: "qwen2.5:7b-instruct", prompt: "SOFTWARE FIXTURE ONLY", schema: { type: "object" }, signal: new AbortController().signal, expectedModelDigest: "fixture-digest" });
const tags = { models: [{ name: "qwen2.5:7b-instruct", digest: "fixture-digest", details: { quantization_level: "Q4_K_M" } }] };
function transport(response: unknown, calls: { route: string; body: any }[] = []) {
  return async (route: string, body?: unknown) => { calls.push({ route, body }); return route === "tags" ? tags : route === "version" ? { version: "fixture-version" } : response; };
}
test("Ollama writes JSON with pinned digest and matching recorded sampling options", async () => {
  const calls: { route: string; body: any }[] = []; let trace: OllamaExecution | undefined;
  const output = { title: "SOFTWARE FIXTURE ONLY", paragraphs: ["one", "two"] };
  const value = await runOllama({ ...request(), ollamaSettings: { ...defaultOllamaSettings, seed: 29 }, onExecution: (execution) => { trace = execution; } }, transport({ model: "qwen2.5:7b-instruct", done: true, done_reason: "stop", message: { content: JSON.stringify(output) }, eval_count: 70, total_duration: 3e9 }, calls));
  assert.deepEqual(value, output);
  const payload = calls.find((c) => c.route === "chat")!.body;
  assert.equal(payload.stream, false); assert.deepEqual(payload.format, request().schema);
  assert.equal(payload.options.seed, 29); assert.equal(payload.options.temperature, .7); assert.equal(payload.options.num_predict, 2048); assert.equal(payload.options.num_ctx, 4096);
  assert.equal(trace?.digest, "fixture-digest"); assert.equal(trace?.settings.seed, 29); assert.equal(trace?.totalDurationMs, 3000);
});
test("Missing or changed checkpoints fail before chat; no fallback model is selected", async () => {
  const calls: { route: string; body: any }[] = [];
  await assert.rejects(() => ollamaIdentity("not-installed", transport({}, calls)));
  await assert.rejects(() => runOllama({ ...request(), expectedModelDigest: "changed" }, transport({}, calls)));
  assert.equal(calls.some((c) => c.route === "chat"), false);
});
test("Truncated, unfinished and malformed Ollama responses are not completed stories", async () => {
  for (const response of [
    { done: true, done_reason: "length", message: { content: '{"ok":true}' } },
    { done: false, message: { content: '{"ok":true}' } },
    { done: true, message: { content: "Not JSON" } },
    { done: true, model: "wrong-model", message: { content: '{"ok":true}' } },
  ]) await assert.rejects(() => runOllama(request(), transport(response)));
  const controller = new AbortController(); controller.abort();
  const calls: { route: string; body: any }[] = [];
  await assert.rejects(() => runOllama({ ...request(), signal: controller.signal }, transport({}, calls)), { name: "AbortError" });
  assert.equal(calls.length, 0);
});
test("A local writer keeps both CLI judges and uses the documented Codex context source", () => {
  const judges: JudgeAssessment[] = (["codex", "claude"] as const).map((provider) => ({ provider, providerVersion: "fixture", status: "completed", candidateOrder: [], result: { ...fixtureJudge, theme: provider }, elapsedMs: 1, error: null }));
  const result = combineJudges(judges, "ollama");
  assert.equal(result.analysis.theme, "codex"); assert.equal(result.consensus.status, "agreement");
});
