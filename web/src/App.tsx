import { useEffect, useState } from "react";
import {
  Moon, Sparkles, BookOpen, LayoutDashboard, ArrowUpRight, ArrowRight,
  Plus, Square, Check, Heart, Star, Copy, Download, RefreshCw,
  Clock3, FileText, Terminal, CircleHelp, Search, CircleAlert, Loader2,
  ChevronRight, ChevronLeft, NotebookPen, CloudMoon, CircleCheck, Braces, GitCompareArrows,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Toaster } from "@/components/ui/sonner";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { ComparisonWorkspace } from "@/components/comparison-workspace";
import { EmotionReviewPanel } from "@/components/emotion-review";
import { StoryNarration } from "@/components/story-narration";
import type { ProviderStatus, Run, Stage, StoryInput } from "@/lib/types";

const examples = [
  { label: "Okulda ilk gün", text: "Ayşe bugün anaokulunda annesinden ayrılırken üzüldü ve biraz korktu. Öğretmeni yanında oturunca kendini biraz daha rahat hissetti." },
  { label: "Yeni bir arkadaş", text: "Ayşe bugün parkta daha önce tanımadığı bir çocukla tanıştı. Önce yanına gitmeye çekindi ama birlikte salıncakta sallanınca çok mutlu oldu. Eve dönerken yeni arkadaşını yeniden görmek istediğini söyledi." },
  { label: "Küçük bir hayal kırıklığı", text: "Ayşe'nin büyük emekle yaptığı blok kulesi bugün devrildi. Önce kızdı ve üzüldü. Biraz dinlendikten sonra babasıyla daha küçük bir kule yapmayı denedi ve yeniden yapabildiği için sevindi." },
];
const initialInput: StoryInput = { summary: "", childName: "", age: "5-6", length: "standard", provider: "codex" };
const initialStages: Stage[] = [
  { id: "input", title: "Günlük özet", status: "pending" },
  { id: "models", title: "Üç duygu modeli", status: "pending" },
  { id: "judges", title: "Codex + Claude judge", status: "pending" },
  { id: "story", title: "Hikâye üretimi", status: "pending" },
  { id: "complete", title: "Masalın hazır", status: "pending" },
];

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { ...init, headers: { "Content-Type": "application/json", ...init?.headers } });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "İstek tamamlanamadı.");
  return result;
}
function duration(ms: number) { return ms < 1000 ? "<1 sn" : ms < 60000 ? `${Math.floor(ms / 1000)} sn` : `${Math.floor(ms / 60000)} dk ${Math.floor(ms / 1000) % 60} sn`; }
function dateLabel(value: string) { return new Intl.DateTimeFormat("tr-TR", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(value)); }
function stageTitle(stage: Stage) { return stage.status === "completed" ? ({ input: "Günlük alındı", models: "Model tahminleri tamamlandı", judges: "Judge değerlendirmesi tamamlandı", analysis: "Duygular anlaşıldı", story: "Masal yazıldı", complete: "Masalın hazır" })[stage.id] : stage.title; }
function Hint({ text, children }: { text: string; children: React.ReactElement }) {
  return <Tooltip><TooltipTrigger asChild>{children}</TooltipTrigger><TooltipContent>{text}</TooltipContent></Tooltip>;
}
function MoonMark({ small = false }: { small?: boolean }) {
  return <span className={cn("moon-mark", small && "moon-mark-small")}><Moon size={small ? 18 : 25} strokeWidth={1.7} /><Star className="mark-star" size={small ? 7 : 9} fill="currentColor" /></span>;
}
function BookIllustration() {
  return <div className="book-illustration" aria-hidden="true">
    <svg viewBox="0 0 240 190" fill="none"><circle cx="120" cy="92" r="76" fill="#f1f5f9" /><circle cx="120" cy="92" r="61" stroke="#e2e8f0" strokeDasharray="2 6" /><path d="M158 49c-15 3-26-9-23-24-15 5-20 24-9 35 11 11 27 6 32-11Z" fill="#64748b" /><path d="m67 38 2 6 6 2-6 2-2 6-2-6-6-2 6-2Z" fill="#94a3b8" /><path d="m177 79 1.7 5 5.3 1.7-5.3 1.7-1.7 5.3-1.7-5.3-5.3-1.7 5.3-1.7Z" fill="#64748b" /><circle cx="62" cy="97" r="2" fill="#64748b" /><circle cx="160" cy="19" r="2" fill="#94a3b8" /><path d="M120 105C96 87 69 88 56 91v58c22-3 45 1 64 13 19-12 42-16 64-13V91c-15-4-41-3-64 14Z" fill="#cbd5e1" /><path d="M120 99c-21-16-43-18-60-14v58c19-3 41 2 60 14 19-12 41-17 60-14V85c-17-4-39-2-60 14Z" fill="#fff" stroke="#64748b" strokeWidth="1.5" /><path d="M120 100v57M70 100c13-1 24 3 37 9M70 112c13-1 24 3 37 9M70 124c13-1 24 3 37 9M170 100c-13-1-24 3-37 9M170 112c-13-1-24 3-37 9M170 124c-13-1-24 3-37 9" stroke="#e2e8f0" strokeWidth="2" strokeLinecap="round" /><path d="m142 87 9-5v29l-4.5-2-4.5 6V87Z" fill="#64748b" /><ellipse cx="120" cy="174" rx="58" ry="4" fill="#e2e8f0" /></svg>
    <Star className="illustration-spark" size={10} fill="currentColor" />
  </div>;
}

export function App() {
  const [input, setInput] = useState<StoryInput>(initialInput);
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [runs, setRuns] = useState<Run[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [view, setView] = useState<"studio" | "library" | "comparison">(window.location.hash === "#comparison" ? "comparison" : "studio");
  const [submitting, setSubmitting] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [readerTab, setReaderTab] = useState("story");
  const [search, setSearch] = useState("");
  const [showLogs, setShowLogs] = useState(false);
  const [now, setNow] = useState(Date.now());
  const run = runs.find((r) => r.id === selectedId);
  const active = runs.find((r) => r.status === "running");
  const completed = runs.filter((r) => r.status === "completed");
  const selectedProvider = providers.find((p) => p.id === input.provider);
  const connected = providers.length === 2 && providers.every((p) => p.authenticated);

  const updateRun = (next: Run) => setRuns((previous) => [next, ...previous.filter((r) => r.id !== next.id)].sort((a, b) => b.createdAt.localeCompare(a.createdAt)));

  useEffect(() => {
    let live = true;
    Promise.all([api<ProviderStatus[]>("/api/providers"), api<Run[]>("/api/runs")]).then(([p, r]) => {
      if (!live) return;
      setProviders(p); setRuns(r);
      if (!p.find((x) => x.id === "codex")?.authenticated && p.find((x) => x.id === "claude")?.authenticated) setInput((v) => ({ ...v, provider: "claude" }));
      const last = r.find((x) => x.status === "running") || r.find((x) => x.id === localStorage.getItem("luna:last-run"));
      if (last) { setSelectedId(last.id); setInput(last.input); }
    }).catch((e) => { if (live) setLoadError(e.message || "Bağlantı kurulamadı."); }).finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, []);

  useEffect(() => {
    if (!active) return;
    const events = new EventSource(`/api/runs/${active.id}/events`);
    events.onmessage = (message) => {
      const next: Run = JSON.parse(message.data);
      updateRun(next);
      if (next.status !== "running") {
        events.close();
        if (next.status === "completed") toast.success("Masalın hazır. Keyifli okumalar!");
        if (next.status === "failed") toast.error(next.error || "Masal hazırlanamadı.");
      }
    };
    return () => events.close();
  }, [active?.id]);

  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active?.id]);

  function openRun(next: Run) {
    history.replaceState(null, "", "#studio");
    setSelectedId(next.id); setInput(next.input); setView("studio"); setReaderTab("story");
    localStorage.setItem("luna:last-run", next.id);
  }
  function newStory() {
    history.replaceState(null, "", "#studio");
    if (active) { openRun(active); return; }
    setSelectedId(null); setInput((v) => ({ ...initialInput, provider: v.provider })); setView("studio"); setReaderTab("story");
    localStorage.removeItem("luna:last-run");
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (submitting || active) return;
    setSubmitting(true);
    try {
      const next = await api<Run>("/api/runs", { method: "POST", body: JSON.stringify(input) });
      updateRun(next); setSelectedId(next.id); setReaderTab("story"); localStorage.setItem("luna:last-run", next.id);
    } catch (e) { toast.error((e as Error).message); }
    finally { setSubmitting(false); }
  }
  async function stop() {
    if (!active) return;
    try { await api(`/api/runs/${active.id}/cancel`, { method: "POST", body: "{}" }); }
    catch (e) { toast.error((e as Error).message); }
  }
  const storyText = run?.story ? `${run.story.title}\n\n${run.story.paragraphs.join("\n\n")}` : "";
  async function copy() {
    try { await navigator.clipboard.writeText(storyText); toast.success("Masal kopyalandı."); }
    catch { toast.error("Panoya erişilemedi. Masal metnini seçip kopyalayabilirsin."); }
  }
  function download() {
    if (!run?.story) return;
    const url = URL.createObjectURL(new Blob([storyText], { type: "text/plain;charset=utf-8" }));
    const a = document.createElement("a"); a.href = url; a.download = `${run.story.title.replace(/[^\p{L}\p{N}\s-]/gu, "").trim() || "Luna-masal"}.txt`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const stageDescriptions: Record<Stage["id"], string> = { input: "Günün küçük anılarıyla başlıyoruz.", models: "Türkçe duygu modelleri tahmin verir.", judges: "Codex ve Claude tahminleri bağımsız değerlendirir.", analysis: "Özetteki duyguları ve temayı buluyoruz.", story: "Son duygu bağlamıyla masal yazıyoruz.", complete: "Okumaya ve paylaşmaya hazır." };

  return <TooltipProvider delayDuration={200}>
    <div className="app-shell">
      <aside className="sidebar">
        <button className="brand" onClick={newStory} aria-label="Luna ana sayfa"><MoonMark /><span>luna<span className="brand-dot">.</span><small>Kişiselleştirilmiş hikâyeler</small></span></button>
        <div className="sidebar-label">ÇALIŞMA ALANIN</div>
        <nav className="main-nav" aria-label="Ana menü">
          <button className={cn("nav-item", view === "studio" && "nav-active")} onClick={() => { setView("studio"); history.replaceState(null, "", "#studio"); }}><LayoutDashboard size={18} /><span>Masal atölyesi</span><span className="nav-indicator" /></button>
          <button className={cn("nav-item", view === "library" && "nav-active")} onClick={() => { setView("library"); history.replaceState(null, "", "#library"); }}><BookOpen size={18} /><span>Masal kitaplığım</span><span className="nav-count">{completed.length}</span></button>
          <button className={cn("nav-item", view === "comparison" && "nav-active")} onClick={() => { setView("comparison"); history.replaceState(null, "", "#comparison"); }}><GitCompareArrows size={18} /><span>Deney karşılaştırması</span></button>
        </nav>
        <Button variant="outline" className="new-story-button" onClick={newStory}><Plus size={16} /><span>Yeni bir masal</span></Button>
        <div className="recent-area"><div className="sidebar-label">SON MASALLAR</div>
          {completed.length ? completed.slice(0, 4).map((r) => <button key={r.id} className={cn("recent-story", selectedId === r.id && "recent-selected")} onClick={() => openRun(r)}><span className="recent-icon"><FileText size={14} /></span><span>{r.story?.title}<small>{dateLabel(r.createdAt)}</small></span></button>) : <div className="recent-empty">İlk masalın burada<br />seni bekliyor olacak.</div>}
        </div>
        <div className="sidebar-bottom"><div className="night-note"><span className="night-note-icon"><FileText size={23} strokeWidth={1.5} /></span><strong>Kontrollü üretim akışı</strong><p>Günlük özeti · Duygu analizi<br />Kişiselleştirilmiş hikâye</p></div>
          <div className="project-label"><span className="team-avatar">8</span><span>Team 8<small>NLP Projesi · 2026</small></span><span className="local-dot" /></div>
        </div>
      </aside>

      <main className="workspace">
        <header className="topbar"><div className="breadcrumb"><Moon size={15} /><span>Çalışma alanı</span><ChevronRight size={12} /><strong>{view === "studio" ? "Masal atölyesi" : view === "comparison" ? "Deney karşılaştırması" : "Masal kitaplığım"}</strong></div>
          <div className="topbar-actions"><div className={cn("connection-pill", connected && "is-connected")}><span className="connection-dot" />{loading ? "Bağlanıyor" : connected ? "2 CLI bağlı" : "Bağlantı bekleniyor"}</div>
            <button className="help-button" aria-label="Deney karşılaştırmasını aç" onClick={() => { setView("comparison"); history.replaceState(null, "", "#comparison"); }}><GitCompareArrows size={16} /></button>
            <HowItWorks />
            <button className="mobile-library" onClick={() => setView(view === "studio" ? "library" : "studio")} aria-label="Masal kitaplığını aç"><BookOpen size={19} /></button>
          </div>
        </header>

        <div className="page-content">
          {view === "studio" ? <>
            <section className="page-intro"><div><div className="eyebrow"><span /><span>KİŞİSELLEŞTİRİLMİŞ HİKÂYE ÜRETİMİ</span></div><h1>Masal üretim <span>çalışma alanı.</span></h1><p>Günlük özetini paylaşın. Duygu analizini ve hikâye üretimini tek ekrandan takip edin.</p></div><div className="intro-decoration" aria-hidden="true"><Moon size={47} strokeWidth={1} /><Star size={12} /><Star size={7} /></div></section>
            {loadError && <div className="error-banner" role="alert"><CircleAlert size={16} />{loadError}<Button variant="ghost" size="sm" onClick={() => location.reload()}>Yeniden bağlan</Button></div>}
            <div className="studio-grid">
              <div className="input-column">
                <Card className="panel input-panel gap-0 py-0 shadow-none"><CardHeader className="panel-heading"><span className="section-icon"><NotebookPen size={19} /></span><div><CardTitle>Bugün neler oldu?</CardTitle><p>Masalın ilk cümlesi senden.</p></div><span className="section-number">01</span></CardHeader>
                  <CardContent className="form-content"><form onSubmit={submit}>
                    <div className="field-group"><Label htmlFor="child-name">Çocuğun adı <span className="optional">isteğe bağlı</span></Label><Input id="child-name" placeholder="Örn. Ayşe" value={input.childName} onChange={(e) => setInput({ ...input, childName: e.target.value })} maxLength={40} disabled={!!active || submitting} /></div>
                    <div className="field-row"><div className="field-group"><Label htmlFor="age">Yaş grubu</Label><Select value={input.age} onValueChange={(value) => setInput({ ...input, age: value as StoryInput["age"] })} disabled={!!active || submitting}><SelectTrigger id="age"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="3-4">3–4 yaş</SelectItem><SelectItem value="5-6">5–6 yaş</SelectItem><SelectItem value="7-8">7–8 yaş</SelectItem></SelectContent></Select></div>
                      <div className="field-group"><Label htmlFor="length">Masal uzunluğu</Label><Select value={input.length} onValueChange={(value) => setInput({ ...input, length: value as StoryInput["length"] })} disabled={!!active || submitting}><SelectTrigger id="length"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="short">Kısa · 250–350 kelime</SelectItem><SelectItem value="standard">Standart · 350–500 kelime</SelectItem></SelectContent></Select></div></div>
                    <div className="field-group daily-field"><Label htmlFor="daily-summary">Gününden küçük bir anı</Label><Textarea id="daily-summary" placeholder="Bugün onu ne mutlu etti, ne düşündürdü? Yeni bir arkadaş, küçük bir korku ya da güzel bir keşif..." value={input.summary} onChange={(e) => setInput({ ...input, summary: e.target.value })} minLength={20} maxLength={3000} required disabled={!!active || submitting} /><div className="textarea-footer"><span>Birkaç cümle yeterli.</span><span>{input.summary.length}<span> / 3000</span></span></div></div>
                    <div className="examples"><span>Nereden başlayacağını bilemedin mi?</span><div>{examples.map((example) => <button type="button" disabled={!!active || submitting} key={example.label} onClick={() => setInput({ ...input, summary: example.text, childName: input.childName || "Ayşe" })}>{example.label}<ArrowUpRight size={11} /></button>)}</div></div>
                    <div className="provider-field"><div className="provider-icon"><Terminal size={16} /></div><div className="provider-label"><Label htmlFor="provider">Hikâye yazarı</Label><span>Judge: Codex + Claude</span></div><Select value={input.provider} onValueChange={(value) => setInput({ ...input, provider: value as StoryInput["provider"] })} disabled={!!active || submitting}><SelectTrigger id="provider" className="provider-select"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="codex">Codex CLI</SelectItem><SelectItem value="claude">Claude CLI</SelectItem><SelectItem value="ollama">Qwen 7B · Ollama</SelectItem></SelectContent></Select></div>
                    {!loading && !connected && <div className="auth-note"><CircleAlert size={14} /><span>Terminalde <code>{!providers.find((p) => p.id === "codex")?.authenticated ? "codex login" : "claude auth login"}</code> ile giriş yap. İki judge için iki oturum da gerekli.<button type="button" onClick={async () => { try { setProviders(await api("/api/providers")); } catch { toast.error("Bağlantı kontrol edilemedi."); } }}>Bağlantıyı kontrol et <RefreshCw size={11} /></button></span></div>}
                    <Button type="submit" className="generate-button" disabled={loading || !connected || !!active || submitting || input.summary.trim().length < 20}>{active || submitting ? <><Loader2 size={17} className="animate-spin" />Masal hazırlanıyor</> : <><Sparkles size={17} />Masalımı oluştur<ArrowRight size={16} /></>}</Button>
                    {active && <Button type="button" variant="ghost" className="cancel-button" onClick={stop}><Square size={12} />İşlemi durdur</Button>}
                    <div className="local-note"><span />Masallar bu bilgisayarda saklanır.</div>
                  </form></CardContent>
                </Card>
                <div className="input-footnote"><Heart size={14} /><span>Her duyguya yer var. Her gün anlatılmaya değer.</span></div>
              </div>

              <div className="pipeline-column">
                <Card className="panel gap-0 py-0 shadow-none"><CardHeader className="panel-heading"><span className="section-icon"><Sparkles size={18} /></span><div><CardTitle>Masalın yolculuğu</CardTitle><p>Her adımı birlikte izleyelim.</p></div><span className="section-number">02</span></CardHeader><CardContent className="journey-content"><div className="steps" aria-live="polite">{(run?.stages || initialStages).map((stage, i) => <div className={cn("step", `step-${stage.status}`)} key={stage.id}><div className="step-rail"><span className="step-circle">{stage.status === "completed" ? <Check size={14} strokeWidth={2.5} /> : stage.status === "running" ? <Loader2 size={15} className="animate-spin" /> : stage.status === "failed" ? <CircleAlert size={15} /> : <span>{i + 1}</span>}</span>{i !== (run?.stages || initialStages).length - 1 && <span className="step-line" />}</div><div className="step-copy"><div><strong>{stageTitle(stage)}</strong>{stage.status === "running" && <span className="step-live">Şimdi</span>}{stage.durationMs !== undefined && stage.id !== "input" && <span className="step-duration">{duration(stage.durationMs)}</span>}</div><p>{stage.status === "running" ? stage.id === "models" ? "Üç sınıflandırıcı metni inceliyor…" : stage.id === "judges" ? "Codex ve Claude ayrı ayrı değerlendiriyor…" : "Son duygu bağlamıyla yazılıyor…" : stage.status === "cancelled" ? "İşlem durduruldu." : stage.status === "failed" ? "Bu adım tamamlanamadı." : stageDescriptions[stage.id]}</p></div></div>)}</div>
                  <button className="log-toggle" onClick={() => setShowLogs(!showLogs)}><Terminal size={12} />{showLogs ? "İşlem günlüğünü gizle" : "İşlem günlüğünü göster"}<ChevronRight size={12} className={showLogs ? "rotate-90" : ""} /></button>
                  {showLogs && <div className="run-logs">{run?.logs.length ? run.logs.map((log, i) => <p key={i}><time>{new Date(log.at).toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</time>{log.message}</p>) : <p>Bir masal başlattığında gerçek işlem adımları burada görünecek.</p>}</div>}
                </CardContent></Card>

                <Card className="panel emotion-panel gap-0 py-0 shadow-none"><CardHeader className="emotion-heading"><span className="emotion-heading-icon"><Heart size={16} /></span><CardTitle>Duyguların izinde</CardTitle>{run?.analysis && <span className="analysis-done"><Check size={12} />Analiz edildi</span>}</CardHeader><CardContent className="emotion-content"><EmotionReviewPanel run={run} />{run?.analysis ? <>
                  <div className="final-emotion-heading">{run.emotionReview ? "MASALA AKTARILAN SON DUYGULAR" : "BU KAYDIN DUYGU YORUMU"}</div>
                  <div className="emotion-chips">{run.analysis.emotions.length ? run.analysis.emotions.map((emotion, i) => <Tooltip key={i}><TooltipTrigger asChild><button className={cn("emotion-chip", `emotion-color-${i % 4}`)}><span />{emotion.label}</button></TooltipTrigger><TooltipContent className="evidence-tooltip">Özetten: “{emotion.evidence}”</TooltipContent></Tooltip>) : <span className="uncertain-text">Belirgin bir duygu saptanmadı.</span>}</div>
                  {run.analysis.uncertain && <p className="uncertainty-note">Özet birden fazla yoruma açık; duygu yorumu kesin değildir.</p>}
                  {run.emotionReview && <p className="analysis-origin">Tema ve yaklaşım: {(run.analysisContextProvider || (run.input.provider === "claude" ? "claude" : "codex")) === "codex" ? "Codex" : "Claude"} judge</p>}
                  <div className="analysis-item"><span>ÖNE ÇIKAN TEMA</span><strong>{run.analysis.theme}</strong></div><div className="analysis-item"><span>DESTEKLEYİCİ YAKLAŞIM</span><p>{run.analysis.need}</p></div><div className="story-direction"><Sparkles size={13} /><p>{run.analysis.storyDirection}</p></div>
                </> : run?.status === "running" ? <div className="analysis-loading"><div className="skeleton-chip" /><div className="skeleton-chip" /><div className="skeleton-line" /><p>Duygulara dikkatle bakıyoruz…</p></div> : <div className="emotion-empty"><span className="soft-heart"><Heart size={22} strokeWidth={1.3} /></span><p>Küçük anıların<br /><strong>büyük duygularını anlayalım.</strong></p><span>Analiz tamamlandığında duygular,<br />tema ve masalın yönü burada belirecek.</span></div>}</CardContent></Card>
              </div>

              <Card className="panel reader-panel gap-0 py-0 shadow-none"><div className="reader-heading"><span className="section-icon"><BookOpen size={19} /></span><div><h2>Senin masalın</h2><p>Birlikte keşfedeceğiniz yeni bir dünya.</p></div><div className="reader-actions"><Hint text="Masalı kopyala"><Button variant="ghost" size="icon" aria-label="Masalı kopyala" disabled={!run?.story} onClick={copy}><Copy size={15} /></Button></Hint><Hint text="Metin olarak indir"><Button variant="ghost" size="icon" aria-label="Masalı indir" disabled={!run?.story} onClick={download}><Download size={16} /></Button></Hint></div></div>
                <Tabs value={readerTab} onValueChange={setReaderTab} className="reader-tabs"><TabsList className="reader-tab-list"><TabsTrigger value="story"><BookOpen size={13} />Masal</TabsTrigger><TabsTrigger value="details"><Braces size={13} />Ayrıntılar</TabsTrigger></TabsList>
                  <TabsContent value="story" className="story-tab">
                    {run?.story ? <div className="story-result"><div className="story-kicker"><span />LUNA'DAN SİZE ÖZEL<span /></div><h2>{run.story.title}</h2><div className="story-meta"><span><Clock3 size={12} />≈{Math.max(1, Math.ceil(run.wordCount / 110))} dk okuma</span><span>·</span><span>{run.wordCount} kelime</span><span>·</span><span>{run.input.age.replace("-", "–")} yaş</span></div><StoryNarration key={run.id} runId={run.id} /><div className="story-ornament"><span /><Star size={10} /><span /></div><article className="story-prose">{run.story.paragraphs.map((paragraph, i) => <p key={i}>{paragraph}</p>)}</article><div className="story-end"><Moon size={15} /><span>Tatlı rüyalar.</span></div>{run.warnings.map((warning, i) => <div className="word-warning" key={i}><CircleAlert size={13} />{warning}</div>)}</div>
                      : run?.status === "running" ? <div className="reader-working"><div className="working-moon"><Moon size={34} strokeWidth={1.2} /><span /><span /></div><Badge variant="secondary"><Loader2 size={12} className="animate-spin" />{run.analysis ? "Masal yazılıyor" : "Duygular anlaşılıyor"}</Badge><h3>{run.analysis ? "Kelimeler bir araya geliyor…" : "Her güzel masal,\nbiraz anlayışla başlar."}</h3><p>{run.analysis ? "Günün anılarından, duygulara yer açan\nyepyeni bir dünya doğuyor." : "Üç model tahmin veriyor, iki judge\nmetindeki dayanakları değerlendiriyor."}</p><span className="elapsed-label"><Clock3 size={12} />{duration(now - Date.parse(run.createdAt))}</span><div className="skeleton-story"><div /><div /><div /><div /></div></div>
                      : run?.status === "failed" || run?.status === "cancelled" ? <div className="reader-error"><span className="error-icon">{run.status === "failed" ? <CircleAlert size={30} /> : <Square size={25} />}</span><h3>{run.status === "failed" ? "Küçük bir aksilik oldu." : "Biraz ara verdik."}</h3><p>{run.error || "Masal üretimi durduruldu. Günlüğün formda duruyor; hazır olduğunda yeniden başlayabilirsin."}</p><Button variant="outline" onClick={() => document.getElementById("daily-summary")?.focus()}><RefreshCw size={14} />Günlüğe dön</Button></div>
                      : <div className="reader-empty"><BookIllustration /><Badge variant="secondary" className="empty-badge"><Sparkles size={11} />Masal üretim alanı</Badge><h3>Yeni masalınız<br /><em>burada oluşacak.</em></h3><p>Günlük özetini girin.<br />Analiz ve üretim tamamlandığında<br />masalınızı bu alanda okuyabilirsiniz.</p><div className="empty-divider"><span /><Star size={8} /><span /></div><span className="empty-tip">Günlük özeti → Duygu analizi → Hikâye</span></div>}
                  </TabsContent>
                  <TabsContent value="details" className="details-tab">{run ? <><div className="details-block"><span>GÜNLÜK ÖZET</span><p>{run.input.summary}</p></div><div className="details-block"><span>ÜRETİM BİLGİLERİ</span><dl><div><dt>Bağlantı</dt><dd>{run.input.provider === "ollama" ? "Qwen · Ollama" : run.input.provider === "codex" ? "Codex CLI" : "Claude CLI"}</dd></div><div><dt>Sürüm</dt><dd>{run.providerVersion}</dd></div>{run.writerModel && <div><dt>Yazar modeli</dt><dd>{run.writerModel}</dd></div>}{run.writerExecution && <><div><dt>Model digest</dt><dd title={run.writerExecution.digest}>{run.writerExecution.digest.slice(0, 16)}</dd></div><div><dt>Seed / sıcaklık</dt><dd>{run.writerExecution.settings.seed} / {run.writerExecution.settings.temperature}</dd></div><div><dt>Üretilen token</dt><dd>{run.writerExecution.outputTokens}</dd></div></>}<div><dt>Tarih</dt><dd>{dateLabel(run.createdAt)}</dd></div><div><dt>İşlem süresi</dt><dd>{duration(run.status === "running" ? now - Date.parse(run.createdAt) : run.elapsedMs)}</dd></div><div><dt>Durum</dt><dd>{({ running: "Hazırlanıyor", completed: "Tamamlandı", failed: "Tamamlanamadı", cancelled: "Durduruldu" })[run.status]}</dd></div></dl></div>{run.analysis?.emotions.map((e, i) => <div className="details-block evidence-block" key={i}><span>{e.label.toLocaleUpperCase("tr-TR")} · ÖZETTEKİ DAYANAK</span><blockquote>“{e.evidence}”</blockquote></div>)}<p className="details-note">Duygu etiketleri günlük özetin model yorumudur; çocuğun gerçek ruhsal durumuna ilişkin bir teşhis değildir.</p></> : <div className="details-empty"><FileText size={28} strokeWidth={1.2} /><p>Masal oluşturulduğunda kullanılan günlük özeti, model bağlantısı ve duygu analizinin dayanakları burada görünecek.</p></div>}</TabsContent>
                </Tabs>
                <div className="reader-footer"><Moon size={12} /><span>{run?.story ? "Paylaşmadan önce masalı gözden geçirebilirsin." : "Güzel bir günün ardından, huzurlu bir geceye."}</span>{run?.status === "completed" && <Hint text="Bu bilgisayardaki kitaplığına kaydedildi"><span className="saved-label"><CircleCheck size={12} />Kaydedildi</span></Hint>}</div>
              </Card>
            </div>
            <footer className="page-footer"><span>Luna · Birlikte hayal edelim.</span><span><span className="footer-dot" />{connected ? "CLI oturumu hazır" : "Bağlantı kontrol ediliyor"}<span className="footer-separator">·</span>Türkçe masallar</span></footer>
          </> : view === "comparison" ? <ComparisonWorkspace /> : <>
            <section className="page-intro library-intro"><div><div className="eyebrow"><span /><span>BİRLİKTE BİRİKTİRDİKLERİNİZ</span></div><h1>Masal <span>kitaplığınız.</span></h1><p>Günün anılarından doğan masalların burada seni bekliyor.</p></div><Button onClick={newStory}><Plus size={16} />Yeni masal</Button></section>
            <div className="library-toolbar"><span>{completed.length} masal kitaplığında</span><div className="library-search"><Search size={15} /><Input aria-label="Masallarda ara" placeholder="Bir masal ara…" value={search} onChange={(e) => setSearch(e.target.value)} /></div></div>
            {completed.length ? <div className="library-grid">{completed.filter((r) => `${r.story?.title} ${r.input.childName} ${r.analysis?.theme}`.toLocaleLowerCase("tr-TR").includes(search.toLocaleLowerCase("tr-TR"))).map((r, i) => <button className="library-card" key={r.id} onClick={() => openRun(r)}><div className={`library-cover cover-${i % 3}`}><Moon size={38} strokeWidth={1} /><Star size={12} /><BookOpen size={48} strokeWidth={1} /></div><div className="library-card-content"><span>{dateLabel(r.createdAt)}</span><h2>{r.story?.title}</h2><p>{r.analysis?.theme}</p><div><span>{r.wordCount} kelime · {r.input.age} yaş</span><ArrowRight size={16} /></div></div></button>)}</div> : <div className="library-empty"><BookIllustration /><h2>Kitaplığının ilk sayfası seni bekliyor.</h2><p>Küçük bir anıyla başla. İlk masalın burada yerini alsın.</p><Button onClick={newStory}><Sparkles size={16} />İlk masalımı oluştur</Button></div>}
            {completed.length > 0 && !completed.some((r) => `${r.story?.title} ${r.input.childName} ${r.analysis?.theme}`.toLocaleLowerCase("tr-TR").includes(search.toLocaleLowerCase("tr-TR"))) && <div className="no-results"><Search size={24} /><p>Bu aramayla eşleşen bir masal bulunamadı.</p><Button variant="outline" onClick={() => setSearch("")}>Aramayı temizle</Button></div>}
            <Button variant="ghost" className="back-studio" onClick={() => { setView("studio"); history.replaceState(null, "", "#studio"); }}><ChevronLeft size={14} />Atölyeye dön</Button>
          </>}
        </div>
      </main>
    </div><Toaster position="bottom-right" richColors closeButton />
  </TooltipProvider>;
}

function HowItWorks() {
  return <Dialog><DialogTrigger asChild><Button variant="ghost" className="help-button"><CircleHelp size={16} /><span>Nasıl çalışır?</span></Button></DialogTrigger><DialogContent className="how-dialog"><DialogHeader><div className="how-icon"><MoonMark /></div><DialogTitle>Küçük bir anıdan, güzel bir masala.</DialogTitle><DialogDescription>İki BERTurk modeli ve TabularisAI tahmin verir. Codex ve Claude bu tahminleri bağımsız değerlendirir; son duygu bağlamı masala aktarılır.</DialogDescription></DialogHeader><ol><li><span>1</span><div><strong>Gününü anlat</strong><p>Çocuğunun yaşadığı küçük bir olayı birkaç cümleyle yaz.</p></div></li><li><span>2</span><div><strong>Duyguları keşfedelim</strong><p>Üç duygu modeli cümle bazında çalışır. Ardından Codex ve Claude, özgün metni kullanarak üç modelin tahminlerini bağımsız değerlendirir. Modelleri, judge yorumlarını ve uyuşmazlıkları panelde görürsün.</p></div></li><li><span>3</span><div><strong>Masalın yazılsın</strong><p>Seçtiğin hikâye yazarı, judge uzlaşısıyla oluşan duygu bağlamını kullanarak Türkçe bir hikâye üretir. Judge uyuşmazlığı varsa belirsizlik korunur.</p></div></li><li><span>4</span><div><strong>Birlikte okuyun</strong><p>Masalı gözden geçir, kopyala veya indir. Tamamlanan masallar bu bilgisayardaki kitaplığına kaydedilir.</p></div></li></ol><div className="how-note"><Terminal size={15} /><p>Yazar olarak Codex/Claude CLI veya yerel Ollama seçilebilir. Judge için bilgisayarındaki giriş yapılmış Codex ve Claude hesapları kullanılır. Ayrı API anahtarı istemez; hesabının mevcut kullanım limitleri geçerlidir. Bu sohbeti devralmak yerine kendi ayrı isteklerini çalıştırır.</p></div></DialogContent></Dialog>;
}
