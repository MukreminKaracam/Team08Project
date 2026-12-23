import { useEffect, useState } from "react";
import { Check, Download, Loader2, Volume2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Narration, NarrationCapabilities, NarrationMode, NarrationStatus } from "@/lib/narration";

async function request<T>(url: string, body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, {
    signal,
    ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Ses işlemi tamamlanamadı.");
  return result;
}

function readReference(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(new Error("Ses kaydı okunamadı."));
    reader.readAsDataURL(file);
  });
}

const maxReferenceBytes = 5 * 1024 * 1024;

export function StoryNarration({ runId }: { runId: string }) {
  const endpoint = "/api/runs/" + encodeURIComponent(runId) + "/narration";
  const [available, setAvailable] = useState<NarrationCapabilities | null>(null);
  const [narration, setNarration] = useState<Narration | null>(null);
  const [mode, setMode] = useState<NarrationMode>("standard");
  const [reference, setReference] = useState<File | null>(null);
  const [consent, setConsent] = useState(false);
  const [listened, setListened] = useState(false);
  const [busy, setBusy] = useState<"generate" | "approve" | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    request<NarrationStatus>(endpoint, undefined, controller.signal).then((status) => {
      setAvailable(status.capabilities);
      setNarration(status.narration);
      if (status.narration?.mode === "parent" || (!status.capabilities.standard && status.capabilities.parent)) {
        setMode("parent");
      }
    }).catch((failure: Error) => {
      if (!controller.signal.aborted) setError(failure.message);
    });
    return () => controller.abort();
  }, [endpoint]);

  async function generate(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setBusy("generate");
    try {
      let payload: object = { mode };
      if (mode === "parent") {
        if (!reference || reference.size > maxReferenceBytes || !consent) {
          throw new Error("5 MB’a kadar bir WAV kaydı seçip ses sahibinin iznini doğrulayın.");
        }
        payload = { mode, consent, reference: await readReference(reference) };
      }
      const next = await request<Narration>(endpoint + "/generate", payload);
      setListened(false);
      setNarration(next);
      setConsent(false);
      setReference(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Seslendirme tamamlanamadı.");
    } finally {
      setBusy(null);
    }
  }

  async function approve() {
    if (!narration || !listened) return;
    setError("");
    setBusy("approve");
    try {
      setNarration(await request<Narration>(endpoint + "/approve", { revision: narration.revision, listened }));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Ses onaylanamadı.");
    } finally {
      setBusy(null);
    }
  }

  const revisionQuery = narration ? "?revision=" + encodeURIComponent(narration.revision) : "";

  return (
    <section className="story-narration" aria-label="Masal seslendirmesi">
      <h3><Volume2 size={17} /> Sesli masal</h3>
      {available && <form onSubmit={generate} className="narration-form">
        <label className="narration-voice">
          Anlatıcı
          <select value={mode} disabled={Boolean(busy)} onChange={(event) => setMode(event.target.value === "parent" ? "parent" : "standard")}>
            <option value="standard" disabled={!available.standard}>Standart Türkçe ses</option>
            <option value="parent" disabled={!available.parent}>Ebeveyn sesi (XTTS)</option>
          </select>
        </label>
        {!available.standard && <p className="narration-note">Standart ses için eSpeak NG kurulumu gerekli.</p>}
        {!available.parent && <p className="narration-note">Ebeveyn sesi için yerel XTTS-v2 kurulumu gerekli.</p>}
        {mode === "parent" && available.parent && <div className="narration-reference">
          <label>Ebeveynin ses kaydı (3–60 sn, 16 bit WAV, en fazla 5 MB)
            <input key={narration?.revision} type="file" accept=".wav,audio/wav" disabled={Boolean(busy)} onChange={(event) => setReference(event.target.files?.[0] || null)} />
          </label>
          <label className="narration-consent">
            <input type="checkbox" checked={consent} disabled={Boolean(busy)} onChange={(event) => setConsent(event.target.checked)} />
            Ses sahibi bu kaydın bu masalı seslendirmek için kullanılmasına izin verdi.
          </label>
        </div>}
        <Button type="submit" size="sm" variant="outline" disabled={Boolean(busy) || !available[mode] || (mode === "parent" && (!reference || !consent))}>
          {busy === "generate" ? <Loader2 className="animate-spin" size={15} /> : <Volume2 size={15} />}
          {busy === "generate" ? "Ses hazırlanıyor…" : narration ? "Yeniden seslendir" : "Masalı seslendir"}
        </Button>
      </form>}
      {!available && !error && <p role="status" className="narration-note">Yerel ses araçları kontrol ediliyor…</p>}
      {error && <p role="alert" className="narration-error">{error}</p>}
      {narration && <div className="narration-preview">
        <audio key={narration.revision} aria-label="Sesli masalı dinle" controls preload="metadata"
          src={endpoint + "/audio" + revisionQuery} onEnded={() => setListened(true)} />
        {narration.check.status === "checked"
          ? <details>
              <summary>Whisper dökümü · %{Math.round(narration.check.wordErrorRate * 100)} kelime farkı</summary>
              <p>{narration.check.transcript || "Whisper konuşma algılamadı."}</p>
            </details>
          : <p className="narration-note">{narration.check.message}</p>}
        <div className="narration-actions">
          {narration.approvedAt
            ? <><span className="narration-approved"><Check size={16} /> Ses onaylandı</span>
                <Button asChild size="sm" variant="outline"><a href={endpoint + "/download" + revisionQuery}><Download size={15} /> WAV indir</a></Button></>
            : <><Button size="sm" onClick={approve} disabled={!listened || Boolean(busy)}>Dinledim, onayla</Button>
                {!listened && <p className="narration-note">Onaylamak için kaydı sonuna kadar dinleyin.</p>}</>}
        </div>
      </div>}
    </section>
  );
}
