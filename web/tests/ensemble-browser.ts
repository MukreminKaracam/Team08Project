/** Real three-checkpoint + Codex judge + Claude judge + story generation check. */
import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";

const base = process.env.LUNA_TEST_URL || "http://localhost:5173";
const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1512, height: 982 } });
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
await mkdir("test-results", { recursive: true });
try {
  await page.goto(base);
  await page.getByText("2 CLI bağlı", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Okulda ilk gün", exact: true }).click();
  await page.locator("#length").click();
  await page.getByRole("option", { name: "Kısa · 250–350 kelime", exact: true }).click();
  const response = page.waitForResponse((r) => r.url().endsWith("/api/runs") && r.request().method() === "POST");
  await page.getByRole("button", { name: "Masalımı oluştur", exact: true }).click();
  const created = await response;
  assert.equal(created.status(), 202);
  const start = await created.json();
  console.log(`Real ensemble started: ${start.id}`);
  await page.waitForFunction(() => document.body.innerText.includes("Model tahminleri tamamlandı") || !!document.querySelector(".reader-error"), undefined, { timeout: 120000 });
  if (await page.locator(".reader-error").isVisible()) throw new Error(await page.locator(".reader-error").innerText());
  // Both classifier and judge sections stay visible in the same emotion card.
  const candidates = await (await page.request.get(`${base}/api/runs/${start.id}`)).json();
  assert.equal(candidates.emotionReview.classifiers.length, 3);
  assert.equal(new Set(candidates.emotionReview.classifiers.map((m: { modelId: string }) => m.modelId)).size, 3);
  assert.equal(await page.locator(".emotion-panel .classifier-card").count(), 3);
  assert.equal(await page.locator(".emotion-panel .score-row").count(), 25);
  const tabularis = candidates.emotionReview.classifiers.find((m: { modelId: string }) => m.modelId.startsWith("tabularisai/"));
  assert.ok(tabularis);
  assert.equal(tabularis.scoreType, "uncalibrated_sigmoid");
  assert.equal(tabularis.decisionThreshold, .5);
  assert.equal(tabularis.scores.length, 11);
  assert.deepEqual(tabularis.predictedLabels, tabularis.scores.filter((s: { score: number }) => s.score >= .5).map((s: { label: string }) => s.label));
  await page.locator('[data-testid="classifier-2"]').screenshot({ path: "test-results/tabularis-model.png" });
  await page.screenshot({ path: "test-results/ensemble-models.png", fullPage: true });
  await page.locator('[data-testid="consensus-result"], .reader-error').waitFor({ timeout: 260000 });
  if (await page.locator(".reader-error").isVisible()) throw new Error(await page.locator(".reader-error").innerText());
  await page.screenshot({ path: "test-results/ensemble-judges.png", fullPage: true });
  await page.locator(".story-result, .reader-error").waitFor({ timeout: 260000 });
  if (await page.locator(".reader-error").isVisible()) throw new Error(await page.locator(".reader-error").innerText());
  const final = await (await page.request.get(`${base}/api/runs/${start.id}`)).json();
  assert.equal(final.status, "completed");
  assert.equal(final.emotionReview.judges.filter((j: { status: string }) => j.status === "completed").length, 2);
  assert.deepEqual(final.emotionReview.judges.map((j: { provider: string }) => j.provider).sort(), ["claude", "codex"]);
  assert.equal(final.stages.filter((s: { status: string }) => s.status === "completed").length, 5);
  assert.notDeepEqual(final.emotionReview.judges[0].candidateOrder, final.emotionReview.judges[1].candidateOrder);
  for (const judge of final.emotionReview.judges) {
    assert.equal(judge.result.reviews.length, 3);
    for (const emotion of judge.result.emotions) assert.ok(final.input.summary.includes(emotion.evidence));
  }
  await page.screenshot({ path: "test-results/ensemble-completed.png", fullPage: true });
  await page.reload();
  await page.locator('[data-testid="consensus-result"]').waitFor();
  assert.equal(await page.locator(".story-result h2").innerText(), final.story.title);
  for (const width of [390, 720, 800, 1024, 1512]) {
    await page.setViewportSize({ width, height: 982 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `overflow at ${width}`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: "test-results/ensemble-mobile.png", fullPage: true });
  assert.deepEqual(errors, []);
  await writeFile("test-results/ensemble-browser-report.json", JSON.stringify({ passed: true, realModels: final.emotionReview.classifiers.map((m: { modelId: string; revision: string; topLabel: string; elapsedMs: number }) => ({ id: m.modelId, revision: m.revision, topLabel: m.topLabel, elapsedMs: m.elapsedMs })), judges: final.emotionReview.judges, consensus: final.emotionReview.consensus, finalEmotions: final.analysis.emotions, story: { id: final.id, title: final.story.title, words: final.wordCount }, pageErrors: errors }, null, 2));
  console.log(JSON.stringify({ passed: true, id: final.id, models: final.emotionReview.classifiers.map((m: { topLabel: string }) => m.topLabel), judgeLabels: final.emotionReview.judges.map((j: { provider: string; result: { emotions: { label: string }[] } }) => ({ provider: j.provider, labels: j.result.emotions.map((e) => e.label) })), consensus: final.emotionReview.consensus.status, title: final.story.title, words: final.wordCount }));
} finally { await browser.close(); }
