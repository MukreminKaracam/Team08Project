import { Check, ChevronDown, CircleAlert, ExternalLink, GitCompareArrows, Loader2, Scale } from "lucide-react";
import manifest from "../../emotion/models.json";
import { cn } from "@/lib/utils";
import type { Run } from "@/lib/types";


const statusLabel = { pending: "Bekliyor", running: "İnceliyor", completed: "Tamamlandı", failed: "Hata", cancelled: "Durduruldu" };

/** Every source stays visible alongside the final analysis, including partial results. */
export function EmotionReviewPanel({ run }: { run?: Run }) {
  const review = run?.emotionReview;
  if (run?.system === "direct") return <div className="legacy-analysis-note">Direct zero-shot baseline: bu masal ayrı duygu modeli ve judge çalıştırılmadan üretildi.</div>;
  if (run && !review) return <div className="legacy-analysis-note"><CircleAlert size={13} />Bu kayıt önceki tek LLM akışından. Bu kayıt için ayrı BERT veya çift judge çıktısı yok. Yeni bir masal üç sınıflandırıcı ve iki judge kullanır.</div>;
  const expectedModels = review?.version === "two-classifiers-two-judges-v1" ? manifest.slice(0, 2) : manifest;
  const modelStage = run?.stages.find((s) => s.id === "models");
  return <section className="emotion-sources" aria-label="Tüm modellerin duygu çıktıları">
    {review?.version === "two-classifiers-two-judges-v1" && <p className="legacy-analysis-note">Bu kayıt iki modelle üretildi. TabularisAI yeni masallarda çalışır.</p>}
    <div className="source-section-heading"><GitCompareArrows size={14} /><div><h3>Hazır duygu modellerinin çıktıları</h3><p>Her modelin kendi tahmini ve tüm etiket skorları.</p></div><span>{review?.classifiers.length || 0}/{expectedModels.length}</span></div>
    <div className="source-models">
      {expectedModels.map((spec, index) => {
        const model = review?.classifiers.find((m) => m.modelId === spec.id);
        return <div className="classifier-card" key={index} data-testid={`classifier-${index}`}>
          <div className="classifier-title"><strong>{spec.name}</strong>{model ? <span className="model-loaded"><Check size={11} />Çalıştı</span> : <span className="model-pending">{modelStage?.status === "running" ? <><Loader2 size={11} className="animate-spin" />Çalışıyor</> : statusLabel[modelStage?.status || "pending"]}</span>}</div>
          {model ? <>
            <a className="source-model-id" href={`https://huggingface.co/${model.modelId}`} target="_blank" rel="noreferrer">{model.modelId}<ExternalLink size={10} /></a>
            <div className="classifier-top"><span>{model.classificationMode === "multi_label" ? "En yüksek skor" : "Baskın tahmin"}</span><strong>{model.topLabel}</strong></div>
            {model.classificationMode === "multi_label" && <div className="multilabel-result"><span>Seçilen duygular · eşik {model.decisionThreshold?.toFixed(2).replace(".", ",")}</span><div>{model.predictedLabels?.length ? model.predictedLabels.map((label) => <strong key={label}>{label}</strong>) : <p>Hiçbir duygu eşiği geçmedi.</p>}</div><p>Her duygu ayrı değerlendirilir; skorların toplamı %100 olmak zorunda değildir.</p></div>}
            <div className="score-list">{[...model.scores].sort((a, b) => b.score - a.score).map((score) => <div className="score-row" key={score.label}><span>{score.label}</span><div className="score-track"><span style={{ width: `${score.score * 100}%` }} /></div><span>{(score.score * 100).toFixed(1)}%</span></div>)}</div>
            <details className="sentence-results"><summary>Cümle bazında tüm çıktılar <ChevronDown size={11} /></summary>{model.segments.map((segment, i) => <div className="sentence-prediction" key={i}><q>{segment.text}</q><span>{model.classificationMode === "multi_label" ? segment.predictedLabels?.length ? segment.predictedLabels.join(", ") : "Eşik üstünde etiket yok" : segment.topLabel}</span><div className="segment-scores">{[...segment.scores].sort((a, b) => b.score - a.score).map((score) => <span key={score.label}>{score.label}: %{(score.score * 100).toFixed(1)}</span>)}</div></div>)}</details>
            <div className="classifier-source"><span>{model.elapsedMs < 1000 ? `${Math.round(model.elapsedMs)} ms` : `${(model.elapsedMs / 1000).toFixed(1)} sn`}</span><span>{model.license}</span></div>
          </> : <p className="model-waiting-copy">{index === 0 ? "Altı temel duygu için eğitilmiş Türkçe model." : index === 1 ? "Sevgi ve nötr dahil sekiz etiketli Türkçe model." : "Türkçeyi destekleyen, aynı anda birden fazla duygu seçebilen model."}</p>}
        </div>;
      })}
    </div>
    {review?.classifierAgreement !== null && review?.classifierAgreement !== undefined && <div className={cn("classifier-agreement", !review.classifierAgreement && "has-difference")}><GitCompareArrows size={12} />{review.classifierAgreement ? "Modeller aynı duygu etiketlerini seçti." : "Modellerin seçtiği duygular farklı; tüm sonuçlar judge'lara iletildi."}</div>}
    <p className="score-explainer">Yüzdeler kalibre edilmemiş model skorlarıdır; doğruluk oranı değildir. Modellerin skorları doğrudan karşılaştırılmaz.</p>

    <div className="source-section-heading judge-section-heading"><Scale size={14} /><div><h3>Bağımsız judge çıktıları</h3><p>Codex ve Claude ne dedi, hangi metne dayandı?</p></div><span>{review?.judges.filter((j) => j.status === "completed").length || 0}/2</span></div>
    <div className="source-judges">
      {(["codex", "claude"] as const).map((provider) => {
        const judge = review?.judges.find((j) => j.provider === provider);
        return <div className="judge-card" key={provider} data-testid={`judge-${provider}`}>
          <div className="judge-card-title"><Scale size={14} /><strong>{provider === "codex" ? "Codex" : "Claude"} judge</strong><span className={cn("judge-status", judge?.status === "completed" && "judge-completed", judge?.status === "failed" && "judge-failed")}>{judge?.status === "running" && <Loader2 size={10} className="animate-spin" />}{judge ? statusLabel[judge.status] : "Bekliyor"}</span></div>
          {judge?.result ? <>
            <div className="judge-labels">{judge.result.emotions.map((e) => <span key={e.label}>{e.label}</span>)}{judge.result.uncertain && <span className="judge-uncertain">Belirsizlik var</span>}</div>
            <p className="judge-summary">{judge.result.summary}</p>
            <div className="judge-evidence"><span>Metindeki dayanaklar</span>{judge.result.emotions.map((e) => <div key={e.label}><strong>{e.label}</strong><q>{e.evidence}</q></div>)}</div>
            <details className="judge-reviews"><summary>Model değerlendirmeleri ve masal yönü <ChevronDown size={11} /></summary>{judge.result.reviews.map((item) => {
              const id = judge.candidateOrder[["A", "B", "C"].indexOf(item.candidate)];
              const model = review?.classifiers.find((m) => m.modelId === id);
              return <div key={item.candidate}><strong>{model?.name || `Aday ${item.candidate}`}<span>{({ supported: "Destekleniyor", partial: "Kısmen destekleniyor", unsupported: "Desteklenmiyor" })[item.verdict]}</span></strong><p>{item.explanation}</p></div>;
            })}<div><strong>Tema</strong><p>{judge.result.theme}</p></div><div><strong>Destekleyici yaklaşım</strong><p>{judge.result.need}</p></div><div><strong>Masalın yönü</strong><p>{judge.result.storyDirection}</p></div></details>
          </> : judge?.error ? <p className="judge-error">{judge.error}</p> : <p className="model-waiting-copy">Özgün metni ve sınıflandırıcıların tahminlerini bağımsız inceleyecek.</p>}
        </div>;
      })}
    </div>
    {review?.consensus && <div className={cn("consensus-box", `consensus-${review.consensus.status}`)} data-testid="consensus-result"><strong>{({ agreement: "Judge'lar uzlaştı", partial: "Kısmi uzlaşı", disagreement: "Judge'lar farklı yorumladı" })[review.consensus.status]}</strong><p>{review.consensus.note}</p>{review.consensus.disputedLabels.length > 0 && <span>Farklı yorumlananlar: {review.consensus.disputedLabels.join(", ")}</span>}</div>}
    <p className="score-explainer">Judge'lar birbirlerinin yanıtını görmez. Otomatik uzlaşı, insan değerlendirmesinin yerine geçmez.</p>
  </section>;
}
