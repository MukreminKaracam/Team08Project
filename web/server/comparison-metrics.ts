import type { Comparison, ComparisonSystem, ReviewSession, Run } from "../src/lib/types";

const mean = (xs: number[]) => xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
function estimate(values: number[]) {
  const average = mean(values);
  if (values.length < 2) return { mean: average, ci95: null, n: values.length };
  let seed = 2026;
  const random = () => { seed = (Math.imul(1664525, seed) + 1013904223) >>> 0; return seed / 4294967296; };
  const draws = Array.from({ length: 10000 }, () => mean(values.map(() => values[Math.floor(random() * values.length)]))! ).sort((a, b) => a - b);
  return { mean: average, ci95: [draws[249], draws[9749]], n: values.length };
}
const systems: ComparisonSystem[] = ["direct", "emotion"];
export function comparisonMetrics(pairs: Comparison[], sessions: ReviewSession[], getRun: (id: string) => Run | undefined) {
  const grouped = new Map<string, Comparison[]>();
  for (const pair of pairs) {
    const key = `${pair.input.provider}:${pair.writerModel}:${pair.writerFingerprint || "cli-default"}:${pair.promptHash}`;
    grouped.set(key, [...(grouped.get(key) || []), pair]);
  }
  return [...grouped.entries()].map(([key, rows]) => {
    const rated = rows.flatMap((pair) => {
      const reviews = sessions.filter((s) => s.comparisonId === pair.id && s.scores);
      if (pair.status !== "completed" || reviews.length !== 2 || new Set(reviews.map((r) => r.raterId)).size !== 2) return [];
      return [{ pair, reviews }];
    });
    // Repeats of the same input are one cluster, not extra independent samples.
    const clusters = new Map<string, typeof rated>();
    for (const item of rated) {
      const { summary, childName, age, length } = item.pair.input;
      const inputKey = JSON.stringify([summary.trim(), childName.trim(), age, length]);
      clusters.set(inputKey, [...(clusters.get(inputKey) || []), item]);
    }
    const human = Object.fromEntries(systems.map((system) => {
      const scores = rated.flatMap(({ reviews }) => reviews.map((r) => r.scores![r.order.indexOf(system)]));
      const values = (metric: "alignment" | "structure") => [...clusters.values()].map((items) => mean(items.flatMap(({ reviews }) => reviews.map((r) => r.scores![r.order.indexOf(system)][metric])))!);
      const safetyFlags = rated.map(({ reviews }) => reviews.some((r) => r.scores![r.order.indexOf(system)].safety));
      return [system, { alignment: estimate(values("alignment")), structure: estimate(values("structure")), safetyFlagged: safetyFlags.filter(Boolean).length, safetyTotal: safetyFlags.length, safetyRate: safetyFlags.length ? safetyFlags.filter(Boolean).length / safetyFlags.length : null, ratingCount: scores.length }];
    })) as Record<ComparisonSystem, { alignment: ReturnType<typeof estimate>; structure: ReturnType<typeof estimate>; safetyFlagged: number; safetyTotal: number; safetyRate: number | null; ratingCount: number }>;
    const pairedDifference = (metric: "alignment" | "structure") => estimate([...clusters.values()].map((items) => mean(items.flatMap(({ reviews }) => reviews.map((r) => r.scores![r.order.indexOf("emotion")][metric] - r.scores![r.order.indexOf("direct")][metric])))!));
    const objective = Object.fromEntries(systems.map((system) => {
      const runs = rows.map((pair) => pair.runIds[system] ? getRun(pair.runIds[system]!) : undefined).filter((r): r is Run => !!r);
      const done = runs.filter((r) => r.status === "completed");
      return [system, { started: runs.length, completed: done.length, failed: runs.filter((r) => r.status === "failed").length, cancelled: runs.filter((r) => r.status === "cancelled").length, meanSeconds: mean(done.map((r) => r.elapsedMs / 1000)), meanWords: mean(done.map((r) => r.wordCount)), withinLength: done.filter((r) => r.wordCount >= (r.input.length === "short" ? 250 : 350) && r.wordCount <= (r.input.length === "short" ? 350 : 500)).length }];
    })) as Record<ComparisonSystem, { started: number; completed: number; failed: number; cancelled: number; meanSeconds: number | null; meanWords: number | null; withinLength: number }>;
    let alignmentAgreement = 0, structureAgreement = 0, safetyAgreement = 0;
    for (const { reviews } of rated) for (const system of systems) {
      const a = reviews[0].scores![reviews[0].order.indexOf(system)], b = reviews[1].scores![reviews[1].order.indexOf(system)];
      alignmentAgreement += Number(a.alignment === b.alignment); structureAgreement += Number(a.structure === b.structure); safetyAgreement += Number(a.safety === b.safety);
    }
    const categories: Record<string, number> = {};
    let baselineErrorOutputs = 0;
    for (const { reviews } of rated) {
      const labels = new Set(reviews.flatMap((r) => r.scores![r.order.indexOf("direct")].categories));
      if (labels.size) baselineErrorOutputs++;
      for (const category of labels) categories[category] = (categories[category] || 0) + 1;
    }
    return { key, provider: rows[0].input.provider, writerModel: rows[0].writerModel, modelDigest: rows[0].modelDigest, writerVersion: rows[0].writerVersion, writerSettings: rows[0].writerSettings, seeds: [...new Set(rows.flatMap((r) => r.writerSettings ? [r.writerSettings.seed] : []))], promptHash: rows[0].promptHash, split: "dev" as const, comparisons: rows.length, ratedComparisons: rated.length, independentInputs: clusters.size, human, objective, difference: { alignment: pairedDifference("alignment"), structure: pairedDifference("structure") }, agreement: { totalStories: rated.length * 2, alignmentExact: alignmentAgreement, structureExact: structureAgreement, safetyExact: safetyAgreement }, baselineErrors: { distinctOutputs: baselineErrorOutputs, categoryCounts: categories, requiresHumanConsolidation: true }, uncertainty: { method: "paired input-cluster percentile bootstrap", repeats: 10000, seed: 2026, note: "Geliştirme verisi; 2 farklı girdi olmadan güven aralığı hesaplanmaz. Fark = duygu bağlamlı − direct. İnsan puanları otomatik doldurulmaz." } };
  });
}
export type MetricGroup = ReturnType<typeof comparisonMetrics>[number];
