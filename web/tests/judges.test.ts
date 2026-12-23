import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { combineJudges, judgePrompt, validateJudge } from "../server/judges";
import { validateBundle } from "../server/emotion-models";
import type { JudgeAssessment, JudgeOutput, StoryInput, Run } from "../src/lib/types";
import { fixtureBundle, fixtureClassifier, fixtureJudge, fixtureSummary } from "./emotion-fixtures";
import { StoryStore } from "../server/store";

const input: StoryInput = { summary: fixtureSummary, childName: "Ayşe", age: "5-6", length: "short", provider: "codex" };
function assessments(first = fixtureJudge, second = fixtureJudge): JudgeAssessment[] {
  return (["codex", "claude"] as const).map((provider, index) => ({ provider, providerVersion: "software-fixture", status: "completed", candidateOrder: fixtureBundle().models.map((m) => m.modelId), result: index ? second : first, elapsedMs: 1, error: null }));
}

test("Three distinct pinned checkpoints and valid score distributions are required", () => {
  assert.equal(validateBundle(fixtureBundle(), fixtureSummary).models.length, 3);
  const missing = fixtureBundle(); missing.models.pop();
  assert.throws(() => validateBundle(missing, fixtureSummary));
  const same = fixtureBundle(); same.models[1] = same.models[0];
  assert.throws(() => validateBundle(same, fixtureSummary));
  const wrong = fixtureBundle(); wrong.models[0].scores[0].score = .1;
  assert.throws(() => validateBundle(wrong, fixtureSummary));
  const fabricated = fixtureBundle(); fabricated.models[0].segments[0].text = "not in input";
  assert.throws(() => validateBundle(fabricated, fixtureSummary));
});

test("Judge prompts blind candidate names and describe the six-class neutral limitation", () => {
  const prompt = judgePrompt(input, fixtureBundle().models);
  assert.ok(prompt.includes("no neutral/love class"));
  for (const model of fixtureBundle().models) assert.ok(!prompt.includes(model.modelId));
  assert.ok(prompt.includes('"candidate":"A"'));
  assert.ok(prompt.includes('"candidate":"B"'));
  assert.ok(prompt.includes('"candidate":"C"'));
  assert.ok(prompt.includes("independent sigmoid"));
  assert.ok(prompt.includes("NOT neutral"));
});

test("Judge outputs require exact evidence, distinct labels, and a review of all three candidates", () => {
  assert.deepEqual(validateJudge(fixtureJudge, fixtureSummary), fixtureJudge);
  assert.throws(() => validateJudge({ ...fixtureJudge, emotions: [{ label: "korku", evidence: "made up" }] }, fixtureSummary));
  assert.throws(() => validateJudge({ ...fixtureJudge, reviews: [fixtureJudge.reviews[0], fixtureJudge.reviews[0], fixtureJudge.reviews[2]] }, fixtureSummary));
  assert.throws(() => validateJudge({ ...fixtureJudge, reviews: fixtureJudge.reviews.slice(0, 2) }, fixtureSummary));
});

test("Exact judge agreement yields the common label without inventing a confidence value", () => {
  const result = combineJudges(assessments(), "codex");
  assert.equal(result.consensus.status, "agreement");
  assert.deepEqual(result.consensus.agreedLabels, ["üzüntü"]);
  assert.equal(result.analysis.uncertain, false);
  assert.equal("confidence" in result.consensus, false);
});

test("Partial agreement keeps the intersection and records disputed labels and uncertainty", () => {
  const second: JudgeOutput = { ...fixtureJudge, emotions: [...fixtureJudge.emotions, { label: "mutluluk", evidence: "rahatladı" }] };
  const result = combineJudges(assessments(fixtureJudge, second), "claude");
  assert.equal(result.consensus.status, "partial");
  assert.deepEqual(result.analysis.emotions.map((e) => e.label), ["üzüntü"]);
  assert.deepEqual(result.consensus.disputedLabels, ["mutluluk"]);
  assert.equal(result.analysis.uncertain, true);
});

test("Complete disagreement returns tentative alternatives instead of a certain invented winner", () => {
  const second: JudgeOutput = { ...fixtureJudge, emotions: [{ label: "mutluluk", evidence: "rahatladı" }] };
  const result = combineJudges(assessments(fixtureJudge, second), "codex");
  assert.equal(result.consensus.status, "disagreement");
  assert.equal(result.analysis.emotions.length, 2);
  assert.equal(result.analysis.uncertain, true);
  const missing = assessments(); missing[1].status = "failed"; missing[1].result = null;
  assert.throws(() => combineJudges(missing, "codex"));
});

test("A failed judge is preserved, the successful judge remains visible, and no story is generated", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "luna-judge-test-"));
  let calls = 0;
  const store = new StoryStore(directory, async ({ provider }) => { calls++; if (provider === "claude") throw new Error("Fixture judge failure"); return fixtureJudge; }, fixtureClassifier);
  try {
    await store.load();
    const done = new Promise<Run>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("test timeout")), 5000);
      store.on("changed", (run: Run) => { if (run.status !== "running") { clearTimeout(timeout); resolve(run); } });
    });
    await store.start(input, "fixture");
    const failed = await done;
    assert.equal(calls, 2);
    assert.equal(failed.status, "failed");
    assert.equal(failed.story, null);
    assert.equal(failed.emotionReview?.judges.find((j) => j.provider === "codex")?.status, "completed");
    assert.equal(failed.emotionReview?.judges.find((j) => j.provider === "claude")?.status, "failed");
    assert.equal(failed.emotionReview?.consensus, null);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

// Sigmoid label scores are independent: normalizing them would change the task.
test("Multi-label sigmoid scores preserve several labels and accept sums above one", () => {
  const bundle = fixtureBundle();
  const model = bundle.models[2];
  for (const item of [model, ...model.segments]) {
    for (const score of item.scores) score.score = score.label === "üzüntü" ? .9 : score.label === "korku" ? .8 : .1;
    item.predictedLabels = ["üzüntü", "korku"];
  }
  const validated = validateBundle(bundle, fixtureSummary).models[2];
  assert.deepEqual(validated.predictedLabels, ["üzüntü", "korku"]);
  assert.ok(validated.scores.reduce((sum, s) => sum + s.score, 0) > 1);
  model.scoreType = "uncalibrated_softmax";
  assert.throws(() => validateBundle(bundle, fixtureSummary));
});

test("A multi-label model with no scores above threshold does not invent neutral", () => {
  const bundle = fixtureBundle(), model = bundle.models[2];
  for (const item of [model, ...model.segments]) {
    item.scores.forEach((s) => { s.score = s.label === "üzüntü" ? .4 : .1; });
    item.predictedLabels = [];
  }
  assert.deepEqual(validateBundle(bundle, fixtureSummary).models[2].predictedLabels, []);
  model.predictedLabels = ["nötr"];
  assert.throws(() => validateBundle(bundle, fixtureSummary));
});

test("Expanded emotions survive judge validation and consensus without collapsing labels", () => {
  for (const label of ["küçümseme", "engellenmişlik", "minnettarlık"] as const) {
    const output = { ...fixtureJudge, emotions: [{ label, evidence: "üzüldü" }] };
    validateJudge(output, fixtureSummary); // Validates schema/evidence presence, not semantic truth.
    assert.deepEqual(combineJudges(assessments(output, output), "codex").analysis.emotions.map((e) => e.label), [label]);
  }
});
