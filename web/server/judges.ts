import { z } from "zod";
import type { ClassifierPrediction, EmotionAnalysis, JudgeAssessment, JudgeOutput, StoryInput } from "../src/lib/types";
import { emotionLabels } from "./emotion-models";
import { analysisValidator, analysisSchema, shared, validateAnalysis } from "./prompts";

export const judgeValidator = analysisValidator.extend({
  emotions: z.array(z.object({ label: z.enum(emotionLabels), evidence: z.string().min(1).max(3000) }).strict()).min(1).max(4),
  reviews: z.array(z.object({ candidate: z.enum(["A", "B", "C"]), verdict: z.enum(["supported", "partial", "unsupported"]), explanation: z.string().min(1).max(700) }).strict()).length(3),
  summary: z.string().min(1).max(900),
}).strict();
export const judgeSchema = {
  type: "object",
  properties: {
    ...analysisSchema.properties,
    emotions: { type: "array", items: { type: "object", properties: { label: { type: "string", enum: [...emotionLabels] }, evidence: { type: "string" } }, required: ["label", "evidence"], additionalProperties: false } },
    reviews: { type: "array", items: { type: "object", properties: { candidate: { type: "string", enum: ["A", "B", "C"] }, verdict: { type: "string", enum: ["supported", "partial", "unsupported"] }, explanation: { type: "string" } }, required: ["candidate", "verdict", "explanation"], additionalProperties: false } },
    summary: { type: "string" },
  },
  required: [...analysisSchema.required, "reviews", "summary"], additionalProperties: false,
};

export function judgePrompt(input: StoryInput, candidates: ClassifierPrediction[]) {
  const data = candidates.map((model, index) => ({
    candidate: ["A", "B", "C"][index], available_labels: model.labels,
    classification_mode: model.classificationMode, predicted_labels: model.predictedLabels, decision_threshold: model.decisionThreshold, aggregation: model.aggregation,
    predicted_label: model.topLabel, score_type: model.scoreType,
    scores: model.scores, sentence_predictions: model.segments.map((s) => ({ text: s.text, predicted_label: s.topLabel, predicted_labels: s.predictedLabels, scores: s.scores })),
  }));
  return `${shared}\nAct as an independent emotion adjudicator. Three pretrained classifiers supplied candidate predictions for Turkish text. Judge all three candidates against the ORIGINAL daily summary, not against each other. Model names are intentionally hidden. The candidate order may differ between judges. Their uncalibrated scores are not comparable confidence measurements and must not be used to declare a winner. Single-label models use softmax (scores sum to one); the multi-label model uses independent sigmoid scores and selects every label >= 0.5. Its scores do NOT need to sum to one. Its document scores are per-label maxima over sentence windows, a heuristic to retain mixed emotions, not calibrated document confidence. An empty predicted_labels array means no label reached the threshold, NOT neutral. The top label is only the highest score and may be below threshold. One candidate has no neutral/love class; do not penalize that absence or assume every text expresses one of its labels. Two classifiers are single-label and one is multi-label; the daily summary can express multiple or changing emotions. Respect each available label set. Preserve supported contempt (küçümseme), frustration (engellenmişlik), and gratitude (minnettarlık) as distinct labels rather than forcing them into anger/joy. Consider sentence-level outputs as well as aggregate predictions.\nUse only these eleven final labels: ${emotionLabels.join(", ")}. Return 1–4 supported labels, each with a nonempty EXACT substring from daily_summary as evidence. A neutral summary may be labeled nötr with an exact representative span. Do not invent a clinical condition or a child's unexpressed internal state. When evidence is weak, mixed, indirect, or contradictory, set uncertain=true and explain the limit in summary. You may reject or correct any classifier, but ground every chosen emotion in the text.\nFor EACH candidate A, B, and C return exactly one review: supported, partial, or unsupported, with a SHORT Turkish evidence-based explanation. summary is a concise user-facing verdict, not private reasoning. Also return theme, a gently worded support need (not a diagnosis), and a short calm storyDirection. You have not seen the other judge's opinion or a generated story; judge independently.\nINPUT DATA:\n${JSON.stringify({ daily_summary: input.summary, child_name: input.childName, age_group: input.age, candidates: data })}`;
}

export function validateJudge(value: unknown, summary: string): JudgeOutput {
  const result = judgeValidator.parse(value);
  const analysis: EmotionAnalysis = { emotions: result.emotions, theme: result.theme, need: result.need, storyDirection: result.storyDirection, uncertain: result.uncertain };
  validateAnalysis(analysis, summary);
  if (new Set(result.emotions.map((e) => e.label)).size !== result.emotions.length) throw new Error("Judge aynı duygu etiketini tekrarladı.");
  if (new Set(result.reviews.map((r) => r.candidate)).size !== 3) throw new Error("Judge üç adayın tamamını değerlendirmedi.");
  return result;
}

export function combineJudges(judges: JudgeAssessment[], preferred: StoryInput["provider"]) {
  if (judges.length !== 2 || new Set(judges.map((j) => j.provider)).size !== 2 || judges.some((j) => j.status !== "completed" || !j.result)) throw new Error("Son duygu yorumu için Codex ve Claude değerlendirmelerinin ikisi de gerekli.");
  const a = judges[0].result!, b = judges[1].result!;
  const left = new Set(a.emotions.map((e) => e.label as typeof emotionLabels[number]));
  const right = new Set(b.emotions.map((e) => e.label as typeof emotionLabels[number]));
  const agreedLabels = emotionLabels.filter((label) => left.has(label) && right.has(label));
  const disputedLabels = emotionLabels.filter((label) => left.has(label) !== right.has(label));
  const status = !disputedLabels.length ? "agreement" as const : agreedLabels.length ? "partial" as const : "disagreement" as const;
  const preferredResult = judges.find((j) => j.provider === (preferred === "ollama" ? "codex" : preferred))!.result!;
  const selected = agreedLabels.length ? agreedLabels : emotionLabels.filter((label) => left.has(label) || right.has(label));
  const emotions = selected.map((label) => preferredResult.emotions.find((e) => e.label === label) || a.emotions.find((e) => e.label === label) || b.emotions.find((e) => e.label === label)!);
  return {
    analysis: { emotions, theme: preferredResult.theme, need: preferredResult.need, storyDirection: preferredResult.storyDirection, uncertain: a.uncertain || b.uncertain || status !== "agreement" },
    consensus: {
      status, agreedLabels, disputedLabels,
      rule: "judge_label_intersection_or_uncertain_union" as const,
      note: status === "agreement" ? "Codex ve Claude aynı duygu etiketlerinde uzlaştı. Bu, otomatik bir model uzlaşısıdır."
        : status === "partial" ? "Ortak duygu etiketleri masala aktarıldı; farklı yorumlar ayrıca korundu ve belirsizlik işaretlendi."
        : "Judge'lar ortak duygu etiketi bulamadı. Etiketlerin birleşimi yalnızca belirsiz olasılıklar olarak masala aktarıldı.",
    },
  };
}
