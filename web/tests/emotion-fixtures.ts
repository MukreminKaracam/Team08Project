/** Synthetic software fixtures only. Never presented as pretrained-model output. */
import manifest from "../emotion/models.json";
import type { ClassifierBundle, EmotionLabel, JudgeOutput } from "../src/lib/types";
import type { ClassifierRunner } from "../server/emotion-models";

export const fixtureSummary = "Ayşe bugün okuldan ayrılırken üzüldü ve öğretmeniyle konuşunca rahatladı.";
export const fixtureJudge: JudgeOutput = {
  emotions: [{ label: "üzüntü", evidence: "üzüldü" }], theme: "Ayrılmak", need: "Destek görmek",
  storyDirection: "Güven veren bir küçük adım.", uncertain: false,
  reviews: [{ candidate: "A", verdict: "supported", explanation: "Üzüldü ifadesi duyguya dayanak sağlar." }, { candidate: "B", verdict: "supported", explanation: "Özette aynı duygunun açık dayanağı var." }, { candidate: "C", verdict: "supported", explanation: "Üçüncü aday da aynı duyguya dayanak buldu." }],
  summary: "Yalnızca yazılım testi için kullanılan örnek judge yanıtı.",
};

export function fixtureBundle(summary = fixtureSummary): ClassifierBundle {
  return {
    versions: { torch: "software-fixture", transformers: "software-fixture" }, segmentation: "software-fixture",
    models: manifest.map((spec) => {
      const labels = Object.values(spec.labelMap).filter(Boolean) as EmotionLabel[];
      const multi = spec.classificationMode === "multi_label";
      const scores = labels.map((label) => ({ label, score: label === "üzüntü" ? .8 : (multi ? .15 : .2 / (labels.length - 1)) })).sort((a, b) => b.score - a.score);
      return { modelId: spec.id, revision: spec.revision, name: spec.name, license: spec.license, labels,
        topLabel: "üzüntü", scores, classificationMode: multi ? "multi_label" : "single_label", predictedLabels: ["üzüntü"], ...(multi ? { decisionThreshold: .5 } : {}), segments: [{ text: summary, tokenCount: 17, topLabel: "üzüntü", scores, predictedLabels: ["üzüntü"] }],
        elapsedMs: 1, scoreType: multi ? "uncalibrated_sigmoid" : "uncalibrated_softmax", aggregation: "software-fixture", maxTokens: spec.maxTokens, truncated: false };
    }),
  };
}
export const fixtureClassifier: ClassifierRunner = async (summary, signal, onModel) => {
  if (signal.aborted) throw new DOMException("cancelled", "AbortError");
  const bundle = fixtureBundle(summary);
  bundle.models.forEach((m) => onModel?.(m));
  return bundle;
};
