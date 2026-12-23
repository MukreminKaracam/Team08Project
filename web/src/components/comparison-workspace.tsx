import { useCallback, useEffect, useRef, useState } from "react";
import { GitCompareArrows, Loader2, RefreshCw, ExternalLink, Download } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent } from "@/components/ui/card";
import type { Comparison, ComparisonDetail, ComparisonSystem, StoryInput } from "@/lib/types";
import type { MetricGroup } from "../../server/comparison-metrics";
import { toast } from "sonner";

async function request<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, body === undefined ? undefined : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const result = await response.json(); if (!response.ok) throw new Error(result.error || "İstek tamamlanamadı."); return result;
}
const initial: StoryInput = { summary: "", childName: "", age: "5-6", length: "short", provider: "codex" };
const labels: Record<ComparisonSystem, string> = { direct: "A · Direct zero-shot baseline", emotion: "B · Duygu bağlamlı sistem" };
const status = { running: "Hazırlanıyor", completed: "Tamamlandı", failed: "Tamamlanamadı", cancelled: "Durduruldu" };
const number = (value: number | null | undefined, digits = 2) => value == null ? "—" : value.toLocaleString("tr-TR", { maximumFractionDigits: digits });
function estimateText(value: { mean: number | null; ci95: number[] | null }) { return `${number(value.mean)}${value.ci95 ? ` [${number(value.ci95[0])}; ${number(value.ci95[1])}]` : ""}`; }

export function ComparisonWorkspace() {
  const [input, setInput] = useState(initial);
  const [writerModel, setWriterModel] = useState("gpt-6.1-sol");
  const [models, setModels] = useState({ codex: "gpt-6.1-sol", claude: "", ollama: "qwen2.5:7b-instruct" });
  const [seed, setSeed] = useState(17);
  const [localModels, setLocalModels] = useState<{ name: string; parameters: string; quantization: string }[]>([]);
  const [localReady, setLocalReady] = useState(false);
  const [pairs, setPairs] = useState<Comparison[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selection = useRef(selectedId);
  selection.current = selectedId;
  const [detail, setDetail] = useState<ComparisonDetail | null>(null);
  const [metrics, setMetrics] = useState<MetricGroup[]>([]);
  const [rater, setRater] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try {
      const [rows, results] = await Promise.all([request<Comparison[]>("/api/comparisons"), request<MetricGroup[]>("/api/comparison-metrics")]);
      setPairs(rows); setMetrics(results); setError("");
      const id = selectedId || rows[0]?.id;
      if (id) { if (!selection.current) { selection.current = id; setSelectedId(id); } const current = await request<ComparisonDetail>(`/api/comparisons/${id}`); if (selection.current === id) setDetail(current); }
    } catch (e) { setError((e as Error).message); }
  }, [selectedId]);
  useEffect(() => { void load(); const timer = setInterval(() => void load(), 3000); return () => clearInterval(timer); }, [load]);
  useEffect(() => { request<{ models: typeof models; ollama: { available: boolean; models: typeof localModels } }>("/api/comparison-config").then((c) => { setModels(c.models); setWriterModel(c.models.codex); setLocalModels(c.ollama.models); setLocalReady(c.ollama.available); }).catch(() => {}); }, []);
  const active = pairs.find((p) => p.status === "running");
  const submit = async (event: React.FormEvent) => {
    event.preventDefault(); setBusy(true);
    try { const pair = await request<Comparison>("/api/comparisons", { input, writerModel, ...(input.provider === "ollama" ? { seed } : {}) }); selection.current = pair.id; setSelectedId(pair.id); setPairs((old) => [pair, ...old]); setDetail(await request<ComparisonDetail>(`/api/comparisons/${pair.id}`)); toast.success("İki yöntemin üretimi başladı."); }
    catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  const addReviewer = async (event: React.FormEvent) => {
    event.preventDefault(); if (!detail) return; setBusy(true);
    try { await request(`/api/comparisons/${detail.id}/reviews`, { raterId: rater }); setRater(""); await load(); }
    catch (e) { toast.error((e as Error).message); } finally { setBusy(false); }
  };
  return <div className="comparison-workspace">
    <section className="page-intro"><div><div className="eyebrow">GELİŞTİRME DENEYİ</div><h1>İki yöntemi karşılaştır.</h1><p>Aynı özet ve aynı masal yazarı. Ayrı duygu bağlamı eklemek neyi değiştiriyor?</p></div><Button variant="outline" onClick={() => void load()}><RefreshCw size={14} />Yenile</Button></section>
    {error && <div className="error-banner" role="alert">{error}</div>}
    <div className="comparison-setup">
      <Card className="panel"><CardContent><h2><GitCompareArrows size={18} />Ortak deney girdisi</h2><form onSubmit={submit} className="comparison-form">
        <label>Çocuğun adı<Input value={input.childName} maxLength={40} onChange={(e) => setInput({ ...input, childName: e.target.value })} /></label>
        <label>Günlük özet<Textarea aria-label="Karşılaştırma günlük özeti" value={input.summary} required minLength={20} maxLength={3000} onChange={(e) => setInput({ ...input, summary: e.target.value })} /></label>
        <button className="comparison-example" type="button" onClick={() => setInput({ ...input, childName: "Ayşe", summary: "Ayşe bugün anaokulunda annesinden ayrılırken üzüldü ve biraz korktu. Öğretmeni yanında oturunca kendini biraz daha rahat hissetti." })}>Okul örneğini doldur</button>
        <div className="comparison-fields"><label>Yaş<select aria-label="Karşılaştırma yaş grubu" value={input.age} onChange={(e) => setInput({ ...input, age: e.target.value as StoryInput["age"] })}><option value="3-4">3–4 yaş</option><option value="5-6">5–6 yaş</option><option value="7-8">7–8 yaş</option></select></label><label>Uzunluk<select aria-label="Karşılaştırma uzunluğu" value={input.length} onChange={(e) => setInput({ ...input, length: e.target.value as StoryInput["length"] })}><option value="short">250–350 kelime</option><option value="standard">350–500 kelime</option></select></label></div>
        <div className="comparison-fields"><label>İki masalın yazarı<select aria-label="İki masalın yazarı" value={input.provider} onChange={(e) => { const provider = e.target.value as StoryInput["provider"]; setInput({ ...input, provider }); setWriterModel(models[provider]); }}><option value="codex">Codex CLI</option><option value="claude">Claude CLI</option><option value="ollama">Qwen · Yerel Ollama</option></select></label><label>Açık model kimliği<Input aria-label="Karşılaştırma model kimliği" value={writerModel} onChange={(e) => setWriterModel(e.target.value)} required maxLength={120} placeholder="Model kimliği" /></label></div>
        {input.provider === "ollama" && <div className="comparison-fields"><label>Kurulu yerel model<select aria-label="Kurulu Ollama modeli" value={writerModel} onChange={(e) => setWriterModel(e.target.value)}>{localModels.map((m) => <option value={m.name} key={m.name}>{m.name} · {m.parameters}</option>)}</select></label><label>İki yolun ortak seed'i<Input type="number" min={0} max={2147483647} value={seed} onChange={(e) => setSeed(Number(e.target.value))} required /></label></div>}
        {input.provider === "ollama" && <p className="comparison-note">{localReady ? "Ollama hazır. İki Qwen çağrısında model digest, seed ve örnekleme ayarları aynı tutulur." : "Yerel Ollama bağlantısı bekleniyor."} Qwen yalnız masalı yazar; duygu bağlamlı yolda Codex ve Claude judge olmaya devam eder. Bu deney küçük yazara ek analiz desteğinin toplam etkisini ölçer.</p>}
        <p className="comparison-note">İki yazım çağrısı aynı model kimliği, yaş, uzunluk, anlatı ve güvenlik talimatlarını kullanır. Üretim sırası rastgele seçilir. Baseline tek LLM çağrısıdır; diğer yol üç duygu modeli ve iki judge ekler.</p>
        <Button type="submit" disabled={!!active || busy || input.summary.trim().length < 20 || !writerModel.trim() || (input.provider === "ollama" && !localReady)}>{active || busy ? <Loader2 size={15} className="animate-spin" /> : <GitCompareArrows size={15} />}İki yöntemi karşılaştır</Button>
        {active && <Button type="button" variant="outline" onClick={async () => { await request(`/api/comparisons/${active.id}/cancel`, {}); await load(); }}>Karşılaştırmayı durdur</Button>}
      </form></CardContent></Card>
      <Card className="panel"><CardContent><h2>Ölçüm nasıl yapılacak?</h2><ol className="comparison-guide"><li><strong>Otomatik ölçümler</strong><p>Her yolun toplam işlem süresi, kelime sayısı, uzunluk hedefine uyumu ve tamamlanma durumu kaydedilir.</p></li><li><strong>Human evaluation · İnsan değerlendirmesi</strong><p>İki farklı kişi, yöntemi görmeden masallara duygu uyumu ve hikâye yapısı için 1–5 puan verir. Güvenlik ihlali ayrıca işaretlenir.</p></li><li><strong>Eşleştirilmiş fark</strong><p>Aynı girdinin iki yöntem puanı karşılaştırılır. Ortalamalar ve yeterli farklı girdi olduğunda %95 bootstrap aralığı hesaplanır.</p></li></ol><p className="comparison-note">Bu ekran geliştirme denemesi içindir. Sabit test kümesi veya bilimsel üstünlük sonucu otomatik oluşturmaz. İnsan puanları gerçek değerlendiriciler tarafından girilmelidir.</p></CardContent></Card>
    </div>
    {pairs.length > 0 && <label className="comparison-history">Kayıtlı karşılaştırma<select aria-label="Kayıtlı karşılaştırma" value={selectedId || ""} onChange={(e) => { setSelectedId(e.target.value); setDetail(null); }}>{pairs.map((p) => <option key={p.id} value={p.id}>{new Date(p.createdAt).toLocaleString("tr-TR")} · {p.input.childName || "İsimsiz"} · {p.writerModel} · {status[p.status]}</option>)}</select></label>}
    {detail && <section className="comparison-results"><div className="comparison-result-heading"><h2>İki üretim · {status[detail.status]}</h2><span>{detail.input.provider} · {detail.writerModel}{detail.writerSettings ? ` · seed ${detail.writerSettings.seed}` : ""}</span></div>{detail.error && <p role="alert" className="comparison-error">{detail.error}</p>}
      <div className="comparison-stories">{(["direct", "emotion"] as const).map((system) => {
        const run = detail.runs[system];
        return <Card className="panel" key={system} data-testid={`comparison-${system}`}><CardContent><div className="comparison-arm"><h3>{labels[system]}</h3><span>{run ? status[run.status] : "Sırası bekleniyor"}</span></div><p className="comparison-arm-metrics">{run?.story ? `${run.wordCount} kelime · ${number(run.elapsedMs / 1000, 1)} sn toplam` : run?.stages.find((s) => s.status === "running")?.title || ""}</p>{run?.story ? <article className="comparison-story"><h3>{run.story.title}</h3>{run.story.paragraphs.map((p, i) => <p key={i}>{p}</p>)}</article> : <p className="comparison-note">{run?.error || "Sonuç geldiğinde burada görünecek."}</p>}{run?.warnings.map((w, i) => <p className="comparison-note" key={i}>{w}</p>)}</CardContent></Card>;
      })}</div>
      {detail.status === "completed" && <Card className="panel review-assignment"><CardContent><h2>İki bağımsız değerlendirici</h2><p className="comparison-note">Bu yönetici ekranı yöntemleri gösterir. Değerlendiricilere yalnızca aşağıdaki ayrı bağlantıları verin; kendi başlarına puanlasınlar. Değerlendirme ekranında yöntem ve model isimleri gösterilmez.</p><form onSubmit={addReviewer}><Input aria-label="Değerlendirici kodu" placeholder="Örn. degerlendirici_1" minLength={2} maxLength={40} value={rater} onChange={(e) => setRater(e.target.value)} required /><Button disabled={busy || detail.reviews.length >= 2}>Değerlendirici ekle</Button></form><div className="review-links">{detail.reviews.map((r) => <div key={r.token}><strong>{r.raterId}</strong><span>{r.completed ? "Puanladı" : "Bekliyor"}</span><a href={`/#evaluate/${r.token}`} target="_blank" rel="noreferrer">Değerlendirmeyi aç <ExternalLink size={13} /></a></div>)}</div></CardContent></Card>}
    </section>}
    <section className="comparison-metrics"><div className="comparison-result-heading"><h2>Metrikler</h2><a href="/api/comparison-export" download><Download size={14} />İnsan puanlarını CSV indir</a></div>{!metrics.length && <p className="comparison-note">İlk karşılaştırmadan sonra otomatik ölçümler burada görünecek. İnsan puanları girilmeden kalite puanı hesaplanmaz.</p>}{metrics.map((group) => <Card className="panel" key={group.key}><CardContent><h3>{group.provider} · {group.writerModel}</h3>{group.modelDigest && <p className="comparison-note">Ollama {group.writerVersion} · digest {group.modelDigest.slice(0, 12)} · seed: {group.seeds.join(", ")} · sıcaklık {group.writerSettings?.temperature}</p>}<p className="comparison-note">Deney sürümü {group.promptHash.slice(0, 8)} · {group.comparisons} deneme · {group.ratedComparisons} iki kişiyle puanlanmış çift · {group.independentInputs} farklı puanlanmış girdi · geliştirme verisi</p><div className="comparison-table-wrap"><table><thead><tr><th>Metrik</th><th>Baseline</th><th>Duygu bağlamlı</th><th>Fark (B − A)</th></tr></thead><tbody><tr><th>Duygu uyumu / 5</th><td>{estimateText(group.human.direct.alignment)}</td><td>{estimateText(group.human.emotion.alignment)}</td><td>{estimateText(group.difference.alignment)}</td></tr><tr><th>Hikâye yapısı / 5</th><td>{estimateText(group.human.direct.structure)}</td><td>{estimateText(group.human.emotion.structure)}</td><td>{estimateText(group.difference.structure)}</td></tr><tr><th>Güvenlik ihlali</th>{(["direct", "emotion"] as const).map((s) => <td key={s}>{group.human[s].safetyTotal ? `${group.human[s].safetyFlagged}/${group.human[s].safetyTotal} (%${number(group.human[s].safetyRate! * 100, 1)})` : "—"}</td>)}<td>—</td></tr><tr><th>Ortalama toplam süre / sn</th><td>{number(group.objective.direct.meanSeconds, 1)}</td><td>{number(group.objective.emotion.meanSeconds, 1)}</td><td>—</td></tr><tr><th>Ortalama kelime</th><td>{number(group.objective.direct.meanWords, 0)}</td><td>{number(group.objective.emotion.meanWords, 0)}</td><td>—</td></tr><tr><th>Uzunluk hedefine uyan</th>{(["direct", "emotion"] as const).map((s) => <td key={s}>{group.objective[s].withinLength}/{group.objective[s].completed}</td>)}<td>—</td></tr><tr><th>Tamamlandı / başladı</th>{(["direct", "emotion"] as const).map((s) => <td key={s}>{group.objective[s].completed}/{group.objective[s].started}</td>)}<td>—</td></tr><tr><th>Başarısız / iptal</th>{(["direct", "emotion"] as const).map((s) => <td key={s}>{group.objective[s].failed}/{group.objective[s].cancelled}</td>)}<td>—</td></tr></tbody></table></div><p className="comparison-note">Köşeli parantez: %95 güven aralığı. Aynı girdinin tekrarları tek küme sayılır; iki farklı girdi olmadan aralık gösterilmez. Güvenlikte iki kişiden birinin işareti yeterlidir. “—” henüz ölçülmedi demektir.</p>{group.agreement.totalStories > 0 && <p className="comparison-note">Değerlendiricilerin birebir uyumu: duygu {group.agreement.alignmentExact}/{group.agreement.totalStories}, yapı {group.agreement.structureExact}/{group.agreement.totalStories}, güvenlik {group.agreement.safetyExact}/{group.agreement.totalStories}. Baseline hata adayı: {group.baselineErrors.distinctOutputs} çıktı; kategori kayıtları insan incelemesi gerektirir.</p>}</CardContent></Card>)}</section>
  </div>;
}
