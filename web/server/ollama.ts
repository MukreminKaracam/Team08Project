import http from "node:http";
import type { OllamaExecution, OllamaSettings } from "../src/lib/types";
import type { ModelRequest } from "./cli";

export const defaultOllamaModel = "qwen2.5:7b-instruct";
export const defaultOllamaSettings: OllamaSettings = { seed: 17, temperature: .7, numPredict: 2048, numCtx: 4096, numThreads: 4 };
type Transport = (route: string, body?: unknown, signal?: AbortSignal, timeoutMs?: number) => Promise<any>;
export const ollamaJson: Transport = (route, body, signal, timeoutMs = 10000) => new Promise((resolve, reject) => {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const request = http.request({ hostname: "127.0.0.1", port: 11434, path: `/api/${route}`, method: payload ? "POST" : "GET", signal, headers: payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : undefined }, (response) => {
    let text = "";
    response.setEncoding("utf8");
    response.on("data", (chunk: string) => { text += chunk; if (text.length > 2_000_000) request.destroy(new Error("Ollama yanıtı beklenenden büyük.")); });
    response.on("error", reject);
    response.on("end", () => {
      if (response.statusCode !== 200) { reject(new Error(`Yerel Ollama HTTP ${response.statusCode} döndürdü.`)); return; }
      try { const result = JSON.parse(text); if (result.error) throw new Error("Ollama modeli isteği tamamlayamadı."); resolve(result); } catch (error) { reject(error); }
    });
  });
  const timer = setTimeout(() => request.destroy(new Error("Yerel Ollama zaman aşımına uğradı.")), timeoutMs).unref();
  request.on("close", () => clearTimeout(timer));
  request.on("error", (error) => reject(signal?.aborted ? new DOMException("İşlem durduruldu.", "AbortError") : error));
  request.end(payload);
});

export async function ollamaStatus(transport: Transport = ollamaJson) {
  try {
    const [tags, version] = await Promise.all([transport("tags"), transport("version")]);
    return { available: true, version: String(version.version || "unknown"), models: (tags.models || []).map((m: any) => ({ name: String(m.name), digest: String(m.digest || ""), parameters: String(m.details?.parameter_size || ""), quantization: String(m.details?.quantization_level || "") })) as { name: string; digest: string; parameters: string; quantization: string }[] };
  } catch { return { available: false, version: "", models: [] as { name: string; digest: string; parameters: string; quantization: string }[] }; }
}
export async function ollamaIdentity(model: string, transport: Transport = ollamaJson) {
  const status = await ollamaStatus(transport);
  if (!status.available) throw new Error("Ollama erişilebilir değil. Yerel Ollama servisini kontrol edin.");
  const found = status.models.find((m) => m.name === model);
  if (!found?.digest) throw new Error("Seçilen model yerel Ollama'da kurulu değil. Tam model etiketini kullanın.");
  return { version: status.version, model: found.name, digest: found.digest, quantization: found.quantization };
}
export async function runOllama(request: ModelRequest, transport: Transport = ollamaJson) {
  if (request.signal.aborted) throw new DOMException("İşlem durduruldu.", "AbortError");
  const model = request.model || defaultOllamaModel;
  const identity = await ollamaIdentity(model, transport);
  if (request.expectedModelDigest && identity.digest !== request.expectedModelDigest) throw new Error("Ollama model digest'i karşılaştırma başlangıcından sonra değişti. İki yol aynı checkpoint ile çalışmalı.");
  const settings = { ...defaultOllamaSettings, ...request.ollamaSettings };
  const options = { seed: settings.seed, temperature: settings.temperature, num_predict: settings.numPredict, num_ctx: settings.numCtx, num_thread: settings.numThreads };
  const response = await transport("chat", { model, messages: [{ role: "user", content: request.prompt }], format: request.schema, stream: false, options }, request.signal, 900000);
  const execution: OllamaExecution = { provider: "ollama", model: identity.model, digest: identity.digest, version: identity.version, quantization: identity.quantization, settings, doneReason: String(response.done_reason || "unknown"), promptTokens: Number(response.prompt_eval_count || 0), outputTokens: Number(response.eval_count || 0), totalDurationMs: Number(response.total_duration || 0) / 1e6, loadDurationMs: Number(response.load_duration || 0) / 1e6, evalDurationMs: Number(response.eval_duration || 0) / 1e6, rawOutput: typeof response.message?.content === "string" ? response.message.content : undefined };
  request.onExecution?.(execution);
  if (response.model && response.model !== model) throw new Error("Ollama beklenenden farklı bir model döndürdü.");
  if (response.done !== true) throw new Error("Ollama tamamlanmış bir yanıt döndürmedi.");
  if (response.done_reason === "length") throw new Error("Qwen çıktısı token sınırında kesildi; bu deneme tamamlanmış masal sayılmadı.");
  const content = response.message?.content;
  if (typeof content !== "string" || !content.trim()) throw new Error("Ollama boş çıktı döndürdü.");
  try { return JSON.parse(content); } catch { throw new Error("Qwen yanıtı geçerli JSON değil. Otomatik yeniden üretim yapılmadı."); }
}
