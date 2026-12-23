/** Real Qwen7B pair on the same indirect Deniz input; no human ratings are submitted. */
import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
const base = process.env.LUNA_TEST_URL || "http://localhost:5173";
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1512, height: 982 } });
  const errors: string[] = []; page.on("pageerror", (error) => errors.push(error.message));
  const previous = await (await page.request.get(`${base}/api/comparisons/7376cced-c57c-4787-90c9-a9481c71270f`)).json();
  await page.goto(`${base}/#comparison`);
  await page.getByRole("heading", { name: "İki yöntemi karşılaştır." }).waitFor();
  await page.getByRole("combobox", { name: "İki masalın yazarı", exact: true }).selectOption("ollama");
  await page.getByLabel("Kurulu Ollama modeli", { exact: true }).selectOption("qwen2.5:7b-instruct");
  await page.getByRole("textbox", { name: "Karşılaştırma model kimliği" }).fill("qwen2.5:7b-instruct");
  await page.getByLabel("Çocuğun adı", { exact: true }).fill("Deniz");
  await page.getByRole("textbox", { name: "Karşılaştırma günlük özeti" }).fill(previous.input.summary);
  const response = page.waitForResponse((r) => r.url().endsWith("/api/comparisons") && r.request().method() === "POST");
  await page.getByRole("button", { name: "İki yöntemi karşılaştır", exact: true }).click();
  const created = await response; assert.equal(created.status(), 202); const pair = await created.json();
  assert.equal(pair.input.provider, "ollama"); assert.equal(pair.writerSettings.seed, 17); assert.ok(pair.modelDigest);
  console.log(JSON.stringify({ started: true, id: pair.id, order: pair.order, model: pair.writerModel, digest: pair.modelDigest, settings: pair.writerSettings }));
  await mkdir("test-results", { recursive: true });
  await writeFile("test-results/qwen7b-in-progress.json", JSON.stringify({ id: pair.id, originalCodexPair: previous.id }, null, 2));
  let detail: any;
  let last = "";
  for (let i = 0; i < 600; i++) {
    detail = await (await page.request.get(`${base}/api/comparisons/${pair.id}`)).json();
    const state = JSON.stringify(Object.fromEntries(Object.entries(detail.runs).map(([s, r]: [string, any]) => [s, { status: r.status, stage: r.stages.find((v: any) => v.status === "running")?.id }])));
    if (state !== last) { console.log(state); last = state; }
    if (detail.status !== "running") break;
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  assert.equal(detail.status, "completed", detail.error || "Pair did not finish");
  const direct = detail.runs.direct, emotion = detail.runs.emotion;
  for (const run of [direct, emotion]) {
    assert.equal(run.writerModel, "qwen2.5:7b-instruct"); assert.equal(run.writerExecution.digest, pair.modelDigest);
    assert.deepEqual(run.writerExecution.settings, pair.writerSettings); assert.notEqual(run.writerExecution.doneReason, "length");
    assert.ok(run.story.paragraphs.length >= 2);
  }
  assert.equal(direct.analysis, null); assert.equal(direct.emotionReview, undefined);
  assert.equal(emotion.emotionReview.classifiers.length, 3); assert.equal(emotion.emotionReview.judges.filter((j: any) => j.status === "completed").length, 2);
  assert.equal(emotion.analysisContextProvider, "codex");
  assert.equal(direct.generationPrompt.split("INPUT DATA:\n")[0], emotion.generationPrompt.split("INPUT DATA:\n")[0]);
  await page.locator('[data-testid="comparison-direct"] .comparison-story').waitFor({ timeout: 15000 });
  await page.locator('[data-testid="comparison-emotion"] .comparison-story').waitFor();
  await page.locator(".comparison-stories").screenshot({ path: "test-results/qwen7b-stories.png" });
  const groups = await (await page.request.get(`${base}/api/comparison-metrics`)).json();
  const local = groups.find((g: any) => g.provider === "ollama" && g.modelDigest === pair.modelDigest);
  assert.ok(local); assert.equal(local.ratedComparisons, 0); assert.equal(local.human.direct.alignment.mean, null);
  assert.ok(groups.some((g: any) => g.provider === "codex"));
  for (const width of [390, 720, 800, 1024, 1512]) {
    await page.setViewportSize({ width, height: 982 }); assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  }
  await page.reload(); await page.locator('[data-testid="comparison-direct"] .comparison-story').waitFor();
  assert.deepEqual(errors, []);
  await writeFile("test-results/qwen7b-browser-report.json", JSON.stringify({ passed: true, comparisonId: pair.id, previousCodexPair: previous.id, input: pair.input.summary, writerModel: pair.writerModel, modelDigest: pair.modelDigest, writerVersion: pair.writerVersion, settings: pair.writerSettings, order: pair.order, stories: Object.fromEntries(["direct", "emotion"].map((s) => [s, { id: detail.runs[s].id, title: detail.runs[s].story.title, paragraphs: detail.runs[s].story.paragraphs, words: detail.runs[s].wordCount, elapsedMs: detail.runs[s].elapsedMs, execution: detail.runs[s].writerExecution, warnings: detail.runs[s].warnings }])), analysis: emotion.analysis, humanRatingsSubmitted: 0, note: "Single development example: no measured quality advantage asserted. Treatment keeps strong Codex/Claude judges.", pageErrors: errors }, null, 2));
  console.log(JSON.stringify({ passed: true, pair: pair.id, directWords: direct.wordCount, emotionWords: emotion.wordCount, directSeconds: direct.elapsedMs / 1000, emotionSeconds: emotion.elapsedMs / 1000, humanRatings: 0 }));
} finally { await browser.close(); }
