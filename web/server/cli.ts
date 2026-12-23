import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { runOllama } from "./ollama";
import type { Provider, ProviderStatus, OllamaSettings, OllamaExecution } from "../src/lib/types";

const execFileAsync = promisify(execFile);
// Windows: npm installs a .cmd wrapper that spawn cannot run without a shell, so call the real program.
const executable = (id: string) => {
  const override = process.env[`LUNA_${id.toUpperCase()}_BIN`];
  if (override) return override;
  if (process.platform === "win32" && process.env.APPDATA) {
    const file = path.join(process.env.APPDATA, "npm/node_modules", id === "claude"
      ? "@anthropic-ai/claude-code/bin/claude.exe"
      : "@openai/codex/node_modules/@openai/codex-win32-x64/vendor/x86_64-pc-windows-msvc/bin/codex.exe");
    if (existsSync(file)) return file;
  }
  return id;
};
export type ModelRequest = { provider: Provider; prompt: string; schema: object; signal: AbortSignal; model?: string; ollamaSettings?: OllamaSettings; expectedModelDigest?: string; onExecution?: (execution: OllamaExecution) => void };
export type ModelRunner = (request: ModelRequest) => Promise<unknown>;

export function parseStructuredOutput(stdout: string, provider: Provider, finalFile = ""): unknown {
  if (finalFile.trim()) return JSON.parse(finalFile);
  if (provider === "claude") {
    const response = JSON.parse(stdout);
    if (response.is_error) throw new Error("Claude isteği tamamlayamadı. Oturumunu ve kullanım limitini kontrol et.");
    if (response.structured_output) return response.structured_output;
    if (typeof response.result === "string") return JSON.parse(response.result);
    throw new Error("Claude beklenen yapılandırılmış yanıtı döndürmedi.");
  }
  let final: string | undefined;
  for (const line of stdout.split("\n").filter(Boolean)) {
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    if (event.type === "turn.failed" || event.type === "error") {
      throw new Error("Codex isteği tamamlayamadı. Oturumunu ve kullanım limitini kontrol et.");
    }
    if (event.type === "item.completed" && event.item?.type === "agent_message") final = event.item.text;
  }
  if (!final) throw new Error("Codex beklenen yanıtı döndürmedi.");
  return JSON.parse(final);
}

let cached: { at: number; items: ProviderStatus[] } | undefined;
export async function providerStatuses(): Promise<ProviderStatus[]> {
  if (cached && Date.now() - cached.at < 15000) return cached.items;
  const items = await Promise.all((["codex", "claude"] as const).map(async (id): Promise<ProviderStatus> => {
    const status: ProviderStatus = { id, label: id === "codex" ? "Codex CLI" : "Claude CLI", installed: false, authenticated: false, version: "" };
    try {
      const version = await execFileAsync(executable(id), ["--version"], { timeout: 8000, maxBuffer: 128000 });
      status.installed = true;
      status.version = version.stdout.trim().slice(0, 100);
      const auth = await execFileAsync(executable(id), id === "codex" ? ["login", "status"] : ["auth", "status"], { timeout: 8000, maxBuffer: 128000 });
      status.authenticated = id === "codex"
        ? /logged in/i.test(auth.stdout + auth.stderr)
        : JSON.parse(auth.stdout).loggedIn === true;
    } catch { /* Return status only; never expose authentication output. */ }
    return status;
  }));
  cached = { at: Date.now(), items };
  return items;
}

export const runModel: ModelRunner = async (request) => {
  if (request.provider === "ollama") return runOllama(request);
  const { provider, prompt, schema, signal } = request;
  // Without this, Codex uses the default in the user's own config, which the account may not support.
  const model = request.model || (provider === "codex" ? process.env.LUNA_CODEX_MODEL : undefined);
  if (signal.aborted) throw new DOMException("İşlem durduruldu.", "AbortError");
  const directory = await mkdtemp(path.join(tmpdir(), "luna-cli-"));
  const workspace = path.join(directory, "workspace");
  const schemaPath = path.join(directory, "schema.json");
  const resultPath = path.join(directory, "result.json");
  await mkdir(workspace);
  await writeFile(schemaPath, JSON.stringify(schema));
  const args = provider === "codex"
    ? ["exec", "--skip-git-repo-check", "--ephemeral", "--sandbox", "read-only", "--json", "--color", "never", "--output-schema", schemaPath, "--output-last-message", resultPath, "-C", workspace, "-c", 'model_reasoning_effort="low"', "-"]
    : ["--safe-mode", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}', "--tools", "", "--no-session-persistence", "--setting-sources", "", "--print", "--output-format", "json", "--json-schema", JSON.stringify(schema)];
  if (model) args.push("--model", model);
  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = spawn(executable(provider), args, { cwd: workspace, shell: false, detached: process.platform !== "win32", stdio: ["pipe", "pipe", "pipe"] });
      let output = "";
      let stopReason: "cancelled" | "timeout" | "size" | null = null;
      let killTimer: ReturnType<typeof setTimeout> | undefined;
      const kill = () => {
        if (child.pid) {
          try { process.platform === "win32" ? child.kill("SIGTERM") : process.kill(-child.pid, "SIGTERM"); } catch { /* already exited */ }
          killTimer = setTimeout(() => {
            try { process.platform === "win32" ? child.kill("SIGKILL") : process.kill(-child.pid!, "SIGKILL"); } catch { /* already exited */ }
          }, 2000).unref();
        }
      };
      const abort = () => { if (!stopReason) { stopReason = "cancelled"; kill(); } };
      const timeout = setTimeout(() => { if (!stopReason) { stopReason = "timeout"; kill(); } }, 240000).unref();
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      child.stdout.on("data", (chunk: Buffer) => {
        output += chunk.toString("utf-8");
        if (output.length > 2_000_000 && !stopReason) { stopReason = "size"; kill(); }
      });
      // Drain stderr without forwarding private CLI diagnostics into the browser.
      child.stderr.on("data", () => {});
      child.stdin.on("error", () => {});
      child.on("error", () => {
        clearTimeout(timeout);
        signal.removeEventListener("abort", abort);
        reject(new Error(`${provider === "codex" ? "Codex" : "Claude"} CLI başlatılamadı. Terminalde kurulumunu kontrol et.`));
      });
      child.on("close", (code) => {
        clearTimeout(timeout);
        clearTimeout(killTimer);
        signal.removeEventListener("abort", abort);
        if (stopReason === "cancelled") reject(new DOMException("İşlem durduruldu.", "AbortError"));
        else if (stopReason === "timeout") reject(new Error("Model dört dakika içinde yanıt vermedi. Oturumunu ve bağlantını kontrol edip yeniden deneyebilirsin."));
        else if (stopReason === "size") reject(new Error("Model beklenenden fazla çıktı döndürdü."));
        else if (code !== 0) reject(new Error(`${provider === "codex" ? "Codex" : "Claude"} yanıt veremedi. Terminalde girişini, bağlantını ve kullanım limitini kontrol et.`));
        else resolve(output);
      });
      child.stdin.end(prompt);
    });
    let final = "";
    if (provider === "codex") {
      try { final = await readFile(resultPath, "utf-8"); } catch { /* Fall back to the documented final message event. */ }
    }
    return parseStructuredOutput(stdout, provider, final);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
};
