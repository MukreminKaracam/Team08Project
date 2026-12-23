export type CLIProvider = "codex" | "claude";
export type Provider = CLIProvider | "ollama";
export type StageId = "input" | "models" | "judges" | "analysis" | "story" | "complete";
export type StageStatus = "pending" | "running" | "completed" | "failed" | "cancelled";
export interface StoryInput {
  summary: string;
  childName: string;
  age: "3-4" | "5-6" | "7-8";
  length: "short" | "standard";
  provider: Provider;
}
export interface EmotionAnalysis {
  emotions: { label: string; evidence: string }[];
  theme: string;
  need: string;
  storyDirection: string;
  uncertain: boolean;
}
export type EmotionLabel = "mutluluk" | "üzüntü" | "öfke" | "korku" | "şaşkınlık" | "tiksinti" | "sevgi" | "nötr" | "küçümseme" | "engellenmişlik" | "minnettarlık";
export interface EmotionScore { label: EmotionLabel; score: number }
export interface ClassifierPrediction {
  modelId: string;
  revision: string;
  name: string;
  license: string;
  labels: EmotionLabel[];
  topLabel: EmotionLabel;
  scores: EmotionScore[];
  segments: { text: string; tokenCount: number; topLabel: EmotionLabel; scores: EmotionScore[]; predictedLabels?: EmotionLabel[] }[];
  elapsedMs: number;
  scoreType: "uncalibrated_softmax" | "uncalibrated_sigmoid";
  classificationMode?: "single_label" | "multi_label";
  predictedLabels?: EmotionLabel[];
  decisionThreshold?: number;
  aggregation: string;
  maxTokens: number;
  truncated: false;
}
export interface ClassifierBundle {
  models: ClassifierPrediction[];
  versions: Record<string, string>;
  segmentation: string;
}
export interface JudgeOutput extends EmotionAnalysis {
  reviews: { candidate: "A" | "B" | "C"; verdict: "supported" | "partial" | "unsupported"; explanation: string }[];
  summary: string;
}
export interface JudgeAssessment {
  provider: CLIProvider;
  providerVersion: string;
  status: StageStatus;
  candidateOrder: string[];
  result: JudgeOutput | null;
  elapsedMs: number;
  error: string | null;
}
export interface EmotionConsensus {
  status: "agreement" | "partial" | "disagreement";
  agreedLabels: EmotionLabel[];
  disputedLabels: EmotionLabel[];
  rule: "judge_label_intersection_or_uncertain_union";
  note: string;
}
export interface EmotionReview {
  version: "two-classifiers-two-judges-v1" | "three-classifiers-two-judges-v2";
  classifiers: ClassifierPrediction[];
  classifierVersions: Record<string, string>;
  segmentation: string;
  classifierAgreement: boolean | null;
  judges: JudgeAssessment[];
  consensus: EmotionConsensus | null;
}
export interface Story { title: string; paragraphs: string[] }
export interface Stage {
  id: StageId;
  title: string;
  status: StageStatus;
  startedAt?: string;
  durationMs?: number;
}
export interface Run {
  id: string;
  status: "running" | "completed" | "failed" | "cancelled";
  input: StoryInput;
  analysis: EmotionAnalysis | null;
  story: Story | null;
  stages: Stage[];
  logs: { at: string; message: string }[];
  createdAt: string;
  updatedAt: string;
  elapsedMs: number;
  wordCount: number;
  warnings: string[];
  error: string | null;
  providerVersion: string;
  emotionReview?: EmotionReview;
  system?: "direct" | "emotion";
  comparisonId?: string;
  writerModel?: string;
  generationPrompt?: string;
  writerExecution?: OllamaExecution;
  writerValidationErrors?: { path: string; message: string }[];
  analysisContextProvider?: CLIProvider;
}
export interface ProviderStatus {
  id: Provider;
  label: string;
  installed: boolean;
  authenticated: boolean;
  version: string;
}

export type ComparisonSystem = "direct" | "emotion";
export interface Comparison {
  id: string;
  input: StoryInput;
  writerModel: string;
  promptHash: string;
  writerFingerprint?: string;
  writerSettings?: OllamaSettings;
  modelDigest?: string;
  writerVersion?: string;
  split: "dev";
  status: Run["status"];
  order: ComparisonSystem[];
  runIds: Partial<Record<ComparisonSystem, string>>;
  createdAt: string;
  updatedAt: string;
  error: string | null;
}
export interface HumanScore { alignment: number; structure: number; safety: boolean; evidence: string; categories: string[] }
export interface ReviewSession {
  token: string;
  comparisonId: string;
  raterId: string;
  order: ComparisonSystem[];
  scores: HumanScore[] | null;
  createdAt: string;
  completedAt: string | null;
}
export interface ComparisonDetail extends Comparison { runs: Partial<Record<ComparisonSystem, Run>>; reviews: { raterId: string; token: string; completed: boolean }[] }
export interface BlindReview {
  comparisonId: string;
  raterId: string;
  input: Pick<StoryInput, "summary" | "childName" | "age" | "length">;
  stories: { label: string; story: Story }[];
  completed: boolean;
}

export interface OllamaSettings { seed: number; temperature: number; numPredict: number; numCtx: number; numThreads: number }
export interface OllamaExecution { provider: "ollama"; model: string; digest: string; version: string; quantization: string; settings: OllamaSettings; doneReason: string; promptTokens: number; outputTokens: number; totalDurationMs: number; loadDurationMs: number; evalDurationMs: number; rawOutput?: string }
