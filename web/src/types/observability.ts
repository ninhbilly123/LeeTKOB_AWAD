import type { JudgeVerdict } from './submission';

export type ModelCallStatus =
  'OK' | 'SCHEMA_INVALID' | 'EVIDENCE_MISMATCH' | 'TIMEOUT' | 'PROVIDER_ERROR';

export type LabCapStatus = 'OK' | 'WARNING' | 'EXCEEDED';

export interface QueueMetrics {
  judgePending: number;
  judgeProcessing: number;
  judgeRetrying: number;
  judgeFailed: number;
  checkPending: number;
  checkProcessing: number;
  checkRetrying: number;
  checkFailed: number;
  totalDepth: number;
  oldestPendingAgeSec: number | null;
}

export interface GradingMetrics {
  totalSubmissions: number;
  totalJudged: number;
  verdictBreakdown: Record<JudgeVerdict, number>;
  endToEndAvgMs: number | null;
  endToEndP50Ms: number | null;
  endToEndP95Ms: number | null;
  sandboxAvgMs: number | null;
  sandboxP95Ms: number | null;
}

export interface LlmMetrics {
  totalCalls: number;
  statusBreakdown: Record<ModelCallStatus, number>;
  latencyAvgMs: number | null;
  latencyP50Ms: number | null;
  latencyP95Ms: number | null;
}

export interface LlmBudgetConfig {
  maxCallsPerLab: number;
  maxCostUsdPerLab: number;
  maxCostUsdTotal: number;
  totalBudgetUsedPct: number;
}

export interface LabUsageMetricItem {
  labId: string;
  labTitle: string;
  classCode: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  capStatus: LabCapStatus;
}

export interface UsageMetrics {
  totalInputTokens: number;
  totalOutputTokens: number;
  totalEstimatedCostUsd: number;
  budget: LlmBudgetConfig;
  byLab: LabUsageMetricItem[];
}

export interface TaReviewMetrics {
  totalReviewedLlmFindings: number;
  llmViolationReviewed: number;
  llmViolationRejectedToPass: number;
  llmPassReviewed: number;
  llmPassOverriddenToViolation: number;
  rejectionRatePct: number | null;
  violationRejectionRatePct: number | null;
  blindReviewWarning: boolean;
}

export interface AdminObservabilitySnapshot {
  generatedAt: string;
  persistenceMode: 'postgres' | 'memory';
  queue: QueueMetrics;
  grading: GradingMetrics;
  llm: LlmMetrics;
  usage: UsageMetrics;
  taReview: TaReviewMetrics;
}
