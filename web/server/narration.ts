import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { chmod, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Router } from "express";
import { z } from "zod";
import type { Narration, NarrationCapabilities } from "../src/lib/narration";

const execute = promisify(execFile);
const worker = fileURLToPath(new URL("../audio/narrate.py", import.meta.url));
const maxReferenceBytes = 5 * 1024 * 1024;

const renderSchema = z.object({
  durationSeconds: z.number().positive(),
  check: z.discriminatedUnion("status", [
    z.object({ status: z.literal("checked"), transcript: z.string(), wordErrorRate: z.number().nonnegative() }),
    z.object({ status: z.literal("unavailable"), message: z.string() }),
  ]),
});

const narrationSchema = renderSchema.extend({
  revision: z.string().uuid(),
  mode: z.enum(["standard", "parent"]),
  approvedAt: z.string().nullable(),
});

const generateSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("standard") }),
  z.object({
    mode: z.literal("parent"),
    consent: z.literal(true),
    reference: z.string().min(48).max(Math.ceil(maxReferenceBytes / 3) * 4).regex(/^[A-Za-z0-9+/]+={0,2}$/),
  }),
]);

const approveSchema = z.object({ revision: z.string().uuid(), listened: z.literal(true) });
const capabilitySchema = z.object({ standard: z.boolean(), parent: z.boolean(), whisper: z.boolean() });

async function capabilities(python: string): Promise<NarrationCapabilities> {
  try {
    const { stdout } = await execute(python, [worker, "--capabilities"], { timeout: 5_000, maxBuffer: 64 * 1024 });
    return capabilitySchema.parse(JSON.parse(stdout));
  } catch {
    return { standard: false, parent: false, whisper: false };
  }
}

async function loadCurrent(directory: string): Promise<Narration | null> {
  try {
    return narrationSchema.parse(JSON.parse(await readFile(path.join(directory, "current.json"), "utf8")));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function saveCurrent(directory: string, narration: Narration) {
  const temporary = path.join(directory, randomUUID() + ".json");
  try {
    await writeFile(temporary, JSON.stringify(narration), { mode: 0o600, flag: "wx" });
    await rename(temporary, path.join(directory, "current.json"));
  } finally {
    await rm(temporary, { force: true });
  }
}

function workerMessage(error: unknown) {
  const failure = error as { killed?: boolean; stderr?: string };
  if (failure.killed) return "Seslendirme süre sınırını aştı.";
  const detail = failure.stderr?.trim().split("\n").at(-1)?.slice(0, 300);
  return detail || "Seslendirme tamamlanamadı. Yerel ses kurulumunu kontrol edin.";
}

export function narrationRouter(dataDirectory: string, storyForRun: (id: string) => string | null) {
  const router = Router({ mergeParams: true });
  const python = process.env.LUNA_AUDIO_PYTHON || "python3";
  let rendering = false;
  const approvalLocks = new Set<string>();
  const root = path.resolve(dataDirectory, "narration");
  const runDirectory = (id: string) => path.join(root, createHash("sha256").update(id).digest("hex"));

  router.use((req, res, next) => {
    const id = req.params.id;
    const story = typeof id === "string" ? storyForRun(id) : null;
    if (typeof id !== "string" || !story) { res.status(404).json({ error: "Seslendirilebilecek masal bulunamadı." }); return; }
    res.locals.story = story;
    res.locals.directory = runDirectory(id);
    next();
  });

  router.get("/", async (_req, res) => {
    const [available, narration] = await Promise.all([capabilities(python), loadCurrent(res.locals.directory)]);
    res.json({ capabilities: available, narration });
  });

  router.post("/generate", async (req, res) => {
    const parsed = generateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Ebeveyn sesi için 5 MB’a kadar WAV kaydı ve ses sahibinin izni gerekir." });
      return;
    }
    const directory: string = res.locals.directory;
    if (rendering || approvalLocks.has(directory)) {
      res.status(409).json({ error: "Bir ses işlemi sürüyor. Tamamlanınca tekrar deneyin." });
      return;
    }
    rendering = true;
    let staging: string | undefined;
    let newAudio: string | undefined;
    let committed = false;
    try {
      const available = await capabilities(python);
      const input = parsed.data;
      if (!available[input.mode]) {
        res.status(503).json({ error: input.mode === "parent" ? "Yerel XTTS-v2 modeli hazır değil." : "Türkçe eSpeak NG hazır değil." });
        return;
      }
      const previous = await loadCurrent(directory);
      await mkdir(directory, { recursive: true, mode: 0o700 });
      staging = await mkdtemp(path.join(directory, "render-"));
      const text = path.join(staging, "story.txt");
      const audio = path.join(staging, "story.wav");
      const result = path.join(staging, "result.json");
      await writeFile(text, res.locals.story, { mode: 0o600 });
      const args = [worker, "--mode", input.mode, "--text", text, "--output", audio, "--result", result];
      if (input.mode === "parent") {
        const reference = path.join(staging, "reference.wav");
        const decoded = Buffer.from(input.reference, "base64");
        if (decoded.length > maxReferenceBytes || decoded.toString("base64") !== input.reference) {
          res.status(400).json({ error: "Geçerli, 5 MB’a kadar bir WAV kaydı seçin." });
          return;
        }
        await writeFile(reference, decoded, { mode: 0o600 });
        args.push("--reference", reference);
      }
      await execute(python, args, { timeout: 20 * 60_000, maxBuffer: 256 * 1024,
        env: { ...process.env, HF_HUB_OFFLINE: "1", TRANSFORMERS_OFFLINE: "1" } });
      const details = renderSchema.parse(JSON.parse(await readFile(result, "utf8")));
      const narration: Narration = { ...details, revision: randomUUID(), mode: input.mode, approvedAt: null };
      newAudio = path.join(directory, narration.revision + ".wav");
      await chmod(audio, 0o600);
      await rename(audio, newAudio);
      await saveCurrent(directory, narration);
      committed = true;
      if (previous) await rm(path.join(directory, previous.revision + ".wav"), { force: true }).catch(() => {});
      res.status(201).json(narration);
    } catch (error) {
      res.status(422).json({ error: workerMessage(error) });
    } finally {
      if (!committed && newAudio) await rm(newAudio, { force: true }).catch(() => {});
      if (staging) await rm(staging, { recursive: true, force: true }).catch(() => {});
      rendering = false;
    }
  });

  router.post("/approve", async (req, res) => {
    const input = approveSchema.safeParse(req.body);
    if (!input.success) { res.status(400).json({ error: "Onaylamak için güncel sesi dinleyin." }); return; }
    const directory: string = res.locals.directory;
    if (rendering || approvalLocks.has(directory)) {
      res.status(409).json({ error: "Bir ses işlemi sürüyor." });
      return;
    }
    approvalLocks.add(directory);
    try {
      const narration = await loadCurrent(directory);
      if (!narration || narration.revision !== input.data.revision) {
        res.status(409).json({ error: "Ses değişti. Güncel sesi tekrar dinleyin." });
        return;
      }
      if (!narration.approvedAt) {
        narration.approvedAt = new Date().toISOString();
        await saveCurrent(directory, narration);
      }
      res.json(narration);
    } finally {
      approvalLocks.delete(directory);
    }
  });

  router.get(["/audio", "/download"], async (req, res) => {
    const narration = await loadCurrent(res.locals.directory);
    if (!narration || req.query.revision !== narration.revision) {
      res.status(404).json({ error: "Güncel ses dosyası bulunamadı." });
      return;
    }
    if (req.path === "/download") {
      if (!narration.approvedAt) { res.status(409).json({ error: "İndirmeden önce sesi onaylayın." }); return; }
      res.attachment("Luna-masal.wav");
    }
    res.type("audio/wav").sendFile(path.join(res.locals.directory, narration.revision + ".wav"));
  });
  return router;
}
