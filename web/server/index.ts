import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { createServer as createViteServer } from "vite";
import { StoryStore } from "./store";
import { providerStatuses } from "./cli";
import { inputSchema } from "./prompts";
import type { Run } from "../src/lib/types";
import { z } from "zod";
import { defaultOllamaModel, defaultOllamaSettings, ollamaIdentity, ollamaStatus } from "./ollama";
import { ComparisonStore, comparisonModelValidator } from "./comparisons";
import { emotionModels } from "./emotion-models";
import { narrationRouter } from "./narration";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const port = Number(process.env.LUNA_PORT || 5173);
const app = express();
const server = createServer(app);
const dataDirectory = process.env.LUNA_DATA_DIR || path.join(root, ".data");
const store = new StoryStore(dataDirectory);
await store.load();
const comparisons = new ComparisonStore(dataDirectory, store);
await comparisons.load();
app.disable("x-powered-by");
app.use((req, res, next) => {
  try {
    const hostname = new URL(`http://${req.headers.host || ""}`).hostname;
    if (!["localhost", "127.0.0.1", "[::1]"].includes(hostname)) { res.status(403).json({ error: "Bu panel yalnızca yerel adresinden kullanılabilir." }); return; }
    next();
  } catch { res.status(400).json({ error: "Geçersiz sunucu adresi." }); }
});
app.use("/api", (req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  if (!["GET", "HEAD"].includes(req.method)) {
    const origin = req.headers.origin;
    if (origin && new URL(origin).host !== req.headers.host) { res.status(403).json({ error: "Bu istek başka bir siteden gönderilemez." }); return; }
    if (!req.is("application/json")) { res.status(415).json({ error: "JSON istek bekleniyor." }); return; }
  }
  next();
});
app.use("/api/runs/:id/narration/generate", express.json({ limit: "8mb" }));
app.use(express.json({ limit: "64kb" }));
app.use("/api/runs/:id/narration", narrationRouter(dataDirectory, (id) => {
  const story = store.get(id)?.story;
  return story ? [story.title, ...story.paragraphs].join("\n\n") : null;
}));
app.get("/api/providers", async (_req, res) => { res.json(await providerStatuses()); });
app.get("/api/emotion-models", (_req, res) => { res.json(emotionModels.status()); });
app.get("/api/runs", (_req, res) => { res.json(store.list()); });
app.get("/api/runs/:id", (req, res) => {
  const run = store.get(req.params.id);
  if (!run) { res.status(404).json({ error: "Masal bulunamadı." }); return; }
  res.json(run);
});
app.post("/api/runs", async (req, res) => {
  const parsed = inputSchema.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.issues[0].message }); return; }
  if (store.active() || comparisons.active()) { res.status(409).json({ error: "Bir masal hazırlanıyor. Bitmesini bekleyebilir veya işlemi durdurabilirsin." }); return; }
  const providers = await providerStatuses();
  const provider = providers.find((p) => p.id === parsed.data.provider);
  if (parsed.data.provider !== "ollama" && !provider?.authenticated) {
    res.status(503).json({ error: `${provider?.label || "CLI"} oturumu hazır değil. Terminalde ${parsed.data.provider === "codex" ? "codex login" : "claude auth login"} komutuyla giriş yapıp tekrar kontrol et.` }); return;
  }
  const missingJudge = providers.find((p) => !p.authenticated);
  if (missingJudge) { res.status(503).json({ error: `Çift judge için ${missingJudge.label} girişi de gerekli. Terminalde ${missingJudge.id === "codex" ? "codex login" : "claude auth login"} ile giriş yapın.` }); return; }
  try {
    const local = parsed.data.provider === "ollama" ? await ollamaIdentity(defaultOllamaModel) : null;
    res.status(202).json(await store.start(parsed.data, local?.version || provider!.version, Object.fromEntries(providers.map((p) => [p.id, p.version])), local ? { writerModel: local.model, writerSettings: defaultOllamaSettings, expectedModelDigest: local.digest } : {}));
  }
  catch (error) { res.status(409).json({ error: error instanceof Error ? error.message : "İşlem başlatılamadı." }); }
});
app.post("/api/runs/:id/cancel", (req, res) => {
  if (!store.get(req.params.id)) { res.status(404).json({ error: "Masal bulunamadı." }); return; }
  res.json({ cancelled: store.cancel(req.params.id) });
});
app.get("/api/runs/:id/events", (req, res) => {
  if (!store.get(req.params.id)) { res.status(404).json({ error: "Masal bulunamadı." }); return; }
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive", "X-Accel-Buffering": "no" });
  const send = (run: Run) => { if (run.id === req.params.id) res.write(`data: ${JSON.stringify(run)}\n\n`); };
  store.on("changed", send);
  send(store.get(req.params.id)!);
  const heartbeat = setInterval(() => res.write(": heartbeat\n\n"), 15000);
  req.on("close", () => { clearInterval(heartbeat); store.off("changed", send); });
});
app.get("/api/comparison-config", async (_req, res) => res.json({ models: { codex: process.env.LUNA_CODEX_MODEL || "gpt-6.1-sol", claude: process.env.LUNA_CLAUDE_MODEL || "", ollama: defaultOllamaModel }, ollama: await ollamaStatus() }));
app.get("/api/comparisons", (_req, res) => res.json(comparisons.list()));
app.get("/api/comparison-metrics", (_req, res) => res.json(comparisons.metrics()));
app.get("/api/comparison-export", (_req, res) => {
  const rows = comparisons.exportRows();
  const keys = ["comparisonId", "raterId", "system", "alignment", "structure", "safety", "categories", "evidence", "completedAt"] as const;
  const quote = (value: unknown) => { let text = String(value ?? ""); if (/^[\s]*[=+@-]/.test(text)) text = "'" + text; return '"' + text.replaceAll('"', '""') + '"'; };
  res.type("text/csv; charset=utf-8").attachment("human-evaluation.csv").send("\uFEFF" + [keys.join(","), ...rows.map((row) => keys.map((key) => quote(row[key])).join(","))].join("\r\n"));
});
app.get("/api/comparisons/:id", (req, res) => {
  const pair = comparisons.detail(req.params.id); if (!pair) { res.status(404).json({ error: "Karşılaştırma bulunamadı." }); return; } res.json(pair);
});
app.post("/api/comparisons", async (req, res) => {
  const parsed = z.object({ input: inputSchema, writerModel: comparisonModelValidator, seed: z.number().int().min(0).max(2147483647).optional() }).strict().safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.issues[0].message }); return; }
  if (store.active() || comparisons.active()) { res.status(409).json({ error: "Önce çalışan işlemin bitmesini bekleyin." }); return; }
  const providers = await providerStatuses();
  if (providers.some((p) => !p.authenticated)) { res.status(503).json({ error: "Karşılaştırma için Codex ve Claude girişleri gerekli." }); return; }
  try { res.status(202).json(await comparisons.start(parsed.data.input, parsed.data.writerModel, Object.fromEntries(providers.map((p) => [p.id, p.version])), parsed.data.seed ?? 17)); }
  catch (error) { res.status(409).json({ error: error instanceof Error ? error.message : "Başlatılamadı." }); }
});
app.post("/api/comparisons/:id/cancel", (req, res) => res.json({ cancelled: comparisons.cancel(req.params.id) }));
app.post("/api/comparisons/:id/reviews", async (req, res) => {
  const parsed = z.object({ raterId: z.string().trim().min(2).max(40) }).strict().safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "En az iki karakterlik değerlendirici kodu yazın." }); return; }
  try { const session = await comparisons.createReview(req.params.id, parsed.data.raterId); res.status(201).json({ token: session.token, completed: !!session.scores }); }
  catch (error) { res.status(400).json({ error: error instanceof Error ? error.message : "Değerlendirme açılamadı." }); }
});
app.get("/api/review-sessions/:token", (req, res) => {
  const review = comparisons.blind(req.params.token); if (!review) { res.status(404).json({ error: "Değerlendirme bulunamadı." }); return; } res.json(review);
});
app.post("/api/review-sessions/:token", async (req, res) => {
  try { await comparisons.rate(req.params.token, req.body); res.json({ saved: true }); }
  catch (error) { res.status(400).json({ error: error instanceof Error && error.name !== "ZodError" ? error.message : "İki masal için tüm puanları ve güvenlik seçimini doldurun." }); }
});
app.use("/api", (_req, res) => { res.status(404).json({ error: "İstek bulunamadı." }); });
if (process.env.NODE_ENV === "production") {
  app.use(express.static(path.join(root, "dist")));
  app.get("/{*path}", (_req, res) => res.sendFile(path.join(root, "dist/index.html")));
} else {
  const vite = await createViteServer({ root, server: { middlewareMode: true, hmr: { server }, watch: { ignored: ["**/.venv-emotion/**", "**/.data/**"] } }, appType: "spa" });
  app.use(vite.middlewares);
}
app.use((error: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  console.error("İstek tamamlanamadı:", error.name);
  if (!res.headersSent) res.status(400).json({ error: "İstek okunamadı. Girdini kontrol edip yeniden deneyebilirsin." });
});
server.listen(port, "127.0.0.1", () => {
  console.log(`\n  Luna · Masal Atölyesi\n  http://localhost:${port}\n  İki BERTurk + TabularisAI + Codex ve Claude judge\n`);
  void emotionModels.ready().catch((error) => console.error(error.message));
});
server.on("error", (error: NodeJS.ErrnoException) => {
  console.error(error.code === "EADDRINUSE" ? `Port ${port} kullanımda. LUNA_PORT ile boş bir port seçebilirsiniz.` : "Panel başlatılamadı.");
  process.exit(1);
});
const shutdown = () => {
  const pair = comparisons.active();
  if (pair) comparisons.cancel(pair.id);
  const active = store.active();
  if (active) store.cancel(active.id);
  emotionModels.stop();
  server.close();
  setTimeout(() => process.exit(0), 2500).unref();
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
