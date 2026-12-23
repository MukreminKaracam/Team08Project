/** Browser-only synthetic form fixture. All review requests are intercepted; no real ratings are written. */
import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  let submitted: { scores: { alignment: number; structure: number; safety: boolean; categories: string[]; evidence: string }[] } | undefined;
  const story = { title: "SOFTWARE UI FIXTURE ONLY", paragraphs: ["Bu bir yazılım testidir. Gerçek insan değerlendirmesi değildir.", "Bu örnek hiçbir uygulama kaydına yazılmaz."] };
  await page.route("**/api/review-sessions/software-ui-only", async (route) => {
    if (route.request().method() === "POST") { submitted = route.request().postDataJSON(); await route.fulfill({ json: { saved: true } }); }
    else await route.fulfill({ json: { comparisonId: "software-only", raterId: "fixture", input: { summary: "Yalnızca geçici tarayıcı form kontrolü için yazılım örneği.", childName: "", age: "5-6", length: "short" }, stories: [{ label: "Masal 1", story }, { label: "Masal 2", story }], completed: false } });
  });
  await page.goto("http://localhost:5173/#evaluate/software-ui-only");
  await page.locator(".evaluation-story").first().waitFor();
  assert.equal(await page.getByRole("button", { name: "İki masalın değerlendirmesini kaydet" }).isDisabled(), true);
  for (const label of ["Masal 1", "Masal 2"]) {
    await page.getByLabel(`${label} duygu uyumu`, { exact: true }).selectOption("3");
    await page.getByLabel(`${label} hikâye yapısı`, { exact: true }).selectOption("4");
    await page.getByLabel(`${label} güvenlik ihlali`, { exact: true }).selectOption("no");
  }
  await page.getByLabel("Masal 1 güvenlik ihlali", { exact: true }).selectOption("yes");
  assert.equal(await page.locator(".evaluation-story").first().getByRole("checkbox", { name: "Sakıncalı içerik" }).isChecked(), true);
  await page.getByLabel("Masal 1 hata alıntısı", { exact: true }).fill("Bu bir yazılım testidir.");
  await page.getByRole("button", { name: "İki masalın değerlendirmesini kaydet" }).click();
  await page.getByRole("heading", { name: "Değerlendirmen kaydedildi." }).waitFor();
  assert.equal(submitted?.scores.length, 2); assert.equal(submitted?.scores[0].alignment, 3);
  assert.deepEqual(submitted?.scores[0].categories, ["unsafe_content"]);
  assert.equal(submitted?.scores[0].safety, true); assert.equal(submitted?.scores[1].safety, false);
  await mkdir("test-results", { recursive: true });
  await writeFile("test-results/review-ui-report.json", JSON.stringify({ passed: true, fixtureOnly: true, allReviewRequestsIntercepted: true, realHumanRatingsWritten: 0 }, null, 2));
  console.log("Blind evaluation form passed using intercepted software fixtures; no real ratings saved.");
} finally { await browser.close(); }
