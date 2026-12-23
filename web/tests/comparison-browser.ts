/** Real development comparison; consumes CLI quota. Never submits human ratings. */
import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
const base = process.env.LUNA_TEST_URL || "http://localhost:5173";
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1512, height: 982 } });
  const errors: string[] = []; page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`${base}/#comparison`);
  await page.getByRole("heading", { name: "İki yöntemi karşılaştır." }).waitFor();
  await page.getByRole("button", { name: "Okul örneğini doldur" }).click();
  const response = page.waitForResponse((r) => r.url().endsWith("/api/comparisons") && r.request().method() === "POST");
  await page.getByRole("button", { name: "İki yöntemi karşılaştır", exact: true }).click();
  const created = await response; assert.equal(created.status(), 202); const pair = await created.json();
  console.log(`Real comparison started: ${pair.id}`);
  let detail;
  for (let attempt = 0; attempt < 420; attempt++) {
    detail = await (await page.request.get(`${base}/api/comparisons/${pair.id}`)).json();
    if (detail.status !== "running") break;
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  assert.equal(detail.status, "completed", detail.error || "Comparison did not finish");
  assert.equal(detail.runs.direct.emotionReview, undefined); assert.equal(detail.runs.direct.analysis, null);
  assert.equal(detail.runs.direct.writerModel, detail.runs.emotion.writerModel);
  assert.equal(detail.runs.emotion.emotionReview.classifiers.length, 3);
  assert.equal(detail.runs.emotion.emotionReview.judges.every((j: { status: string }) => j.status === "completed"), true);
  assert.equal(detail.runs.direct.generationPrompt.split("INPUT DATA:\n")[0], detail.runs.emotion.generationPrompt.split("INPUT DATA:\n")[0]);
  await page.getByRole("heading", { name: "İki bağımsız değerlendirici", exact: true }).waitFor({ timeout: 15000 });
  await page.locator('[data-testid="comparison-direct"] .comparison-story').waitFor();
  await page.locator('[data-testid="comparison-emotion"] .comparison-story').waitFor();
  for (const rater of ["degerlendirici_1", "degerlendirici_2"]) {
    await page.getByRole("textbox", { name: "Değerlendirici kodu" }).fill(rater);
    const saved = page.waitForResponse((r) => r.url().includes(`/api/comparisons/${pair.id}/reviews`) && r.request().method() === "POST");
    await page.getByRole("button", { name: "Değerlendirici ekle" }).click();
    assert.equal((await saved).status(), 201);
  }
  detail = await (await page.request.get(`${base}/api/comparisons/${pair.id}`)).json();
  assert.equal(detail.reviews.length, 2);
  assert.ok(detail.reviews.every((r: { completed: boolean }) => !r.completed));
  const group = (await (await page.request.get(`${base}/api/comparison-metrics`)).json()).find((g: { promptHash: string }) => g.promptHash === pair.promptHash);
  assert.equal(group.ratedComparisons, 0); assert.equal(group.human.direct.alignment.mean, null); assert.equal(group.difference.alignment.ci95, null);
  const blindPage = await browser.newPage();
  await blindPage.goto(`${base}/#evaluate/${detail.reviews[0].token}`);
  await blindPage.getByRole("heading", { name: "Masalları bağımsız değerlendir." }).waitFor();
  await blindPage.locator(".evaluation-story").first().waitFor();
  assert.equal(await blindPage.locator(".evaluation-story").count(), 2);
  const text = await blindPage.locator("body").innerText();
  for (const label of ["Codex", "Claude", "baseline", "Duygu bağlamlı"]) assert.ok(!text.includes(label), `Method leak: ${label}`);
  for (const select of await blindPage.locator("select").all()) assert.equal(await select.inputValue(), "");
  assert.equal(await blindPage.getByRole("button", { name: "İki masalın değerlendirmesini kaydet" }).isDisabled(), true);
  await mkdir("test-results", { recursive: true });
  await page.screenshot({ path: "test-results/comparison-desktop.png", fullPage: true });
  await blindPage.screenshot({ path: "test-results/human-review-desktop.png", fullPage: true });
  for (const width of [390,720,800,1024,1512]) {
    await page.setViewportSize({ width, height: 982 }); await blindPage.setViewportSize({ width, height: 982 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `Admin overflow ${width}`);
    assert.equal(await blindPage.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `Review overflow ${width}`);
  }
  await page.reload(); await page.locator('[data-testid="comparison-direct"] .comparison-story').waitFor();
  assert.deepEqual(errors, []);
  await writeFile("test-results/comparison-browser-report.json", JSON.stringify({ passed: true, comparisonId: pair.id, writerModel: pair.writerModel, executionOrder: pair.order, stories: Object.fromEntries(["direct", "emotion"].map((s) => [s, { id: detail.runs[s].id, title: detail.runs[s].story.title, words: detail.runs[s].wordCount, elapsedMs: detail.runs[s].elapsedMs }])), humanScoresSubmitted: 0, checks: ["identical common story instructions", "same explicit writer model", "direct has no emotion stage", "treatment 3 classifiers+2 judges", "two blank independent review links", "method names hidden", "quality metrics empty without human scores", "5 viewport widths", "history reload"], errors }, null, 2));
  console.log(JSON.stringify({ passed: true, pair: pair.id, baselineWords: detail.runs.direct.wordCount, methodWords: detail.runs.emotion.wordCount, humanScores: 0 }));
} finally { await browser.close(); }
