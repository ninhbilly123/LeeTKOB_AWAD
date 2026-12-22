import type { JudgeVerdict } from './submission';

export type ModelCallStatus =
  'OK' | 'SCHEMA_INVALID' | 'EVIDENCE_MISMATCH' | 'TIMEOUT' | 'PROVIDER_ERROR';

export type LabCapStatus = 'OK' | 'WARNING' | 'EXCEEDED';

export type UnsureReason =
  | 'MODEL_UNSURE'
  | 'SCHEMA_INVALID'
  | 'EVIDENCE_MISMATCH'
  | 'TIMEOUT'
  | 'COST_CAP_EXCEEDED'
  | 'MODEL_OFF'
  | 'PROVIDER_ERROR';

export type ObservabilityServiceName = 'gateway' | 'judge-worker' | 'checker';
export type ObservabilityLogLevel = 'debug' | 'info' | 'warn' | 'error';

export type TraceSpanName =
  | 'http.submit'
  | 'queue.wait_judge'
  | 'judge.sandbox'
  | 'queue.wait_check'
  | 'checker.hard_rules'
  | 'checker.llm_call'
  | 'store.verdict';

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

export interface HttpWindowMetrics {
  windowSec: number | null;
  requestCount: number;
  reqPerMin: number;
  status4xx: number;
  status5xx: number;
  error4xxRatePct: number;
  error5xxRatePct: number;
  latencyAvgMs: number | null;
  latencyP50Ms: number | null;
  latencyP95Ms: number | null;
}

export interface HttpMetrics {
  window1m: HttpWindowMetrics;
  window5m: HttpWindowMetrics;
  window15m: HttpWindowMetrics;
  total: HttpWindowMetrics;
}

export interface UnsureMetrics {
  totalFindings: number;
  unsureCount: number;
  unsureRatePct: number;
  byReason: Record<UnsureReason, number>;
}

export interface ObservabilityLogEntry {
  id: string;
  ts: string;
  level: ObservabilityLogLevel;
  service: ObservabilityServiceName;
  traceId: string | null;
  requestId: string | null;
  submissionId: string | null;
  labId: string | null;
  event: string;
  durationMs: number | null;
  metadata: Record<string, unknown>;
}

export interface ObservabilityLogsResponse {
  items: ObservabilityLogEntry[];
}

export interface SubmissionTraceSpan {
  id: string;
  submissionId: string;
  traceId: string;
  service: ObservabilityServiceName;
  spanName: TraceSpanName;
  status: 'OK' | 'ERROR' | 'SKIPPED';
  startedAt: string;
  endedAt: string;
  durationMs: number;
  metadata: Record<string, unknown>;
}

export interface SubmissionTraceView {
  submissionId: string;
  traceId: string | null;
  totalDurationMs: number;
  spans: SubmissionTraceSpan[];
}

export interface RecentObservabilityWindow {
  windowSec: number;
  judgedCount: number;
  endToEndP95Ms: number | null;
  findingsCount: number;
  unsureCount: number;
  unsureRatePct: number;
  costCapExceededCount: number;
}

export type SloKey =
  | 'judge_latency_p95'
  | 'queue_oldest_pending_age'
  | 'http_5xx_error_rate'
  | 'llm_budget_spend'
  | 'unsure_rate';

export type SloLiveStatus = 'OK' | 'BREACHING';
export type SloAlertState = 'FIRING' | 'RESOLVED';

export interface SloStatusItem {
  key: SloKey;
  name: string;
  objective: string;
  unit: 'ms' | 's' | '%';
  operator: '<=' | '<';
  threshold: number;
  measured: number | null;
  status: SloLiveStatus;
  summary: string;
}

export interface SloAlertEventRecord {
  id: string;
  sloKey: string;
  state: SloAlertState;
  measuredValue: number;
  thresholdValue: number;
  summary: string;
  webhookDelivered: boolean;
  metadata: Record<string, unknown>;
  triggeredAt: string;
}

export interface SloAlertsResponse {
  evaluatedAt: string;
  webhookConfigured: boolean;
  slos: SloStatusItem[];
  history: SloAlertEventRecord[];
}

export interface AdminObservabilitySnapshot {
  generatedAt: string;
  persistenceMode: 'postgres' | 'memory';
  queue: QueueMetrics;
  grading: GradingMetrics;
  llm: LlmMetrics;
  usage: UsageMetrics;
  taReview: TaReviewMetrics;
  http?: HttpMetrics;
  unsure?: UnsureMetrics;
  recentWindow?: RecentObservabilityWindow;
}
