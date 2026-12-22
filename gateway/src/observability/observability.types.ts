import { JudgeVerdict, ModelCallStatus, UnsureReason } from '../submissions/submissions.types';

export const UNSURE_REASONS: ReadonlyArray<UnsureReason> = [
  'MODEL_UNSURE',
  'SCHEMA_INVALID',
  'EVIDENCE_MISMATCH',
  'TIMEOUT',
  'COST_CAP_EXCEEDED',
  'MODEL_OFF',
  'PROVIDER_ERROR',
];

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

export interface RecordSloAlertEventInput {
  id?: string;
  sloKey: string;
  state: SloAlertState;
  measuredValue: number;
  thresholdValue: number;
  summary: string;
  webhookDelivered?: boolean;
  metadata?: Record<string, unknown>;
  triggeredAt?: string;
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
  http: HttpMetrics;
  unsure: UnsureMetrics;
  recentWindow?: RecentObservabilityWindow;
}

export function resolveSloWindowSec(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.SLO_WINDOW_SEC?.trim();
  if (!raw) return 900;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 900;
}

export function resolveLlmBudgetLimits(env: NodeJS.ProcessEnv = process.env): {
  maxCallsPerLab: number;
  maxCostUsdPerLab: number;
  maxCostUsdTotal: number;
} {
  const parsePosInt = (raw: string | undefined, fallback: number): number => {
    if (!raw || !raw.trim()) return fallback;
    const n = Number.parseInt(raw.trim(), 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };
  const parsePosFloat = (raw: string | undefined, fallback: number): number => {
    if (!raw || !raw.trim()) return fallback;
    const n = Number.parseFloat(raw.trim());
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };
  return {
    maxCallsPerLab: parsePosInt(env.MAX_LLM_CALLS_PER_LAB, 200),
    maxCostUsdPerLab: parsePosFloat(env.MAX_LLM_COST_USD_PER_LAB, 2.0),
    maxCostUsdTotal: parsePosFloat(env.MAX_LLM_COST_USD_TOTAL, 100.0),
  };
}

export function computeLabCapStatus(params: {
  calls: number;
  labCostUsd: number;
  totalCostUsd: number;
  maxCallsPerLab: number;
  maxCostUsdPerLab: number;
  maxCostUsdTotal: number;
}): LabCapStatus {
  if (
    params.calls >= params.maxCallsPerLab ||
    params.labCostUsd >= params.maxCostUsdPerLab ||
    params.totalCostUsd >= params.maxCostUsdTotal
  ) {
    return 'EXCEEDED';
  }
  if (
    params.calls >= params.maxCallsPerLab * 0.8 ||
    params.labCostUsd >= params.maxCostUsdPerLab * 0.8 ||
    params.totalCostUsd >= params.maxCostUsdTotal * 0.8
  ) {
    return 'WARNING';
  }
  return 'OK';
}

export function computePercentile(sortedAscending: number[], quantile: number): number | null {
  if (sortedAscending.length === 0) return null;
  if (sortedAscending.length === 1) return Math.round(sortedAscending[0]);
  const pos = (sortedAscending.length - 1) * quantile;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return Math.round(sortedAscending[lo]);
  const weight = pos - lo;
  return Math.round(sortedAscending[lo] * (1 - weight) + sortedAscending[hi] * weight);
}

export function computeAverage(values: number[]): number | null {
  if (values.length === 0) return null;
  const total = values.reduce((acc, v) => acc + v, 0);
  return Math.round(total / values.length);
}

export function buildTaReviewMetrics(counts: {
  llmViolationReviewed: number;
  llmViolationRejectedToPass: number;
  llmPassReviewed: number;
  llmPassOverriddenToViolation: number;
}): TaReviewMetrics {
  const totalReviewedLlmFindings = counts.llmViolationReviewed + counts.llmPassReviewed;
  const totalRejectedOrOverridden =
    counts.llmViolationRejectedToPass + counts.llmPassOverriddenToViolation;
  const rejectionRatePct =
    totalReviewedLlmFindings > 0
      ? Number(((totalRejectedOrOverridden / totalReviewedLlmFindings) * 100).toFixed(2))
      : null;
  const violationRejectionRatePct =
    counts.llmViolationReviewed > 0
      ? Number(((counts.llmViolationRejectedToPass / counts.llmViolationReviewed) * 100).toFixed(2))
      : null;
  // Proposal §2.5: near-0% rejection rate across meaningful review volume signals possible blind approval
  const blindReviewWarning =
    totalReviewedLlmFindings >= 10 && rejectionRatePct !== null && rejectionRatePct < 2.0;

  return {
    totalReviewedLlmFindings,
    llmViolationReviewed: counts.llmViolationReviewed,
    llmViolationRejectedToPass: counts.llmViolationRejectedToPass,
    llmPassReviewed: counts.llmPassReviewed,
    llmPassOverriddenToViolation: counts.llmPassOverriddenToViolation,
    rejectionRatePct,
    violationRejectionRatePct,
    blindReviewWarning,
  };
}

export function buildUnsureMetrics(params: {
  totalFindings: number;
  unsureCount: number;
  byReason?: Partial<Record<UnsureReason, number>>;
}): UnsureMetrics {
  const byReason: Record<UnsureReason, number> = {
    MODEL_UNSURE: Number(params.byReason?.MODEL_UNSURE ?? 0),
    SCHEMA_INVALID: Number(params.byReason?.SCHEMA_INVALID ?? 0),
    EVIDENCE_MISMATCH: Number(params.byReason?.EVIDENCE_MISMATCH ?? 0),
    TIMEOUT: Number(params.byReason?.TIMEOUT ?? 0),
    COST_CAP_EXCEEDED: Number(params.byReason?.COST_CAP_EXCEEDED ?? 0),
    MODEL_OFF: Number(params.byReason?.MODEL_OFF ?? 0),
    PROVIDER_ERROR: Number(params.byReason?.PROVIDER_ERROR ?? 0),
  };
  const totalFindings = Math.max(0, Number(params.totalFindings ?? 0));
  const unsureCount = Math.max(0, Number(params.unsureCount ?? 0));
  const unsureRatePct =
    totalFindings > 0 ? Number(((unsureCount / totalFindings) * 100).toFixed(2)) : 0;
  return {
    totalFindings,
    unsureCount,
    unsureRatePct,
    byReason,
  };
}

function escapePromLabel(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"');
}

/** Formats an AdminObservabilitySnapshot in Prometheus text exposition format (0.0.4). */
export function formatPrometheusMetrics(snapshot: AdminObservabilitySnapshot): string {
  const lines: string[] = [];

  lines.push('# HELP leetkob_queue_depth Current number of submission jobs by stage and status.');
  lines.push('# TYPE leetkob_queue_depth gauge');
  lines.push(`leetkob_queue_depth{stage="judge",status="pending"} ${snapshot.queue.judgePending}`);
  lines.push(
    `leetkob_queue_depth{stage="judge",status="processing"} ${snapshot.queue.judgeProcessing}`,
  );
  lines.push(
    `leetkob_queue_depth{stage="judge",status="retrying"} ${snapshot.queue.judgeRetrying}`,
  );
  lines.push(`leetkob_queue_depth{stage="judge",status="failed"} ${snapshot.queue.judgeFailed}`);
  lines.push(`leetkob_queue_depth{stage="check",status="pending"} ${snapshot.queue.checkPending}`);
  lines.push(
    `leetkob_queue_depth{stage="check",status="processing"} ${snapshot.queue.checkProcessing}`,
  );
  lines.push(
    `leetkob_queue_depth{stage="check",status="retrying"} ${snapshot.queue.checkRetrying}`,
  );
  lines.push(`leetkob_queue_depth{stage="check",status="failed"} ${snapshot.queue.checkFailed}`);

  lines.push(
    '# HELP leetkob_queue_oldest_pending_age_seconds Age in seconds of the oldest pending job.',
  );
  lines.push('# TYPE leetkob_queue_oldest_pending_age_seconds gauge');
  lines.push(`leetkob_queue_oldest_pending_age_seconds ${snapshot.queue.oldestPendingAgeSec ?? 0}`);

  lines.push('# HELP leetkob_grading_submissions_total Total judged submissions by verdict.');
  lines.push('# TYPE leetkob_grading_submissions_total counter');
  for (const verdict of ['AC', 'WA', 'TLE', 'MLE', 'RE', 'CE'] as const) {
    lines.push(
      `leetkob_grading_submissions_total{verdict="${verdict}"} ${snapshot.grading.verdictBreakdown[verdict]}`,
    );
  }

  lines.push('# HELP leetkob_grading_end_to_end_ms Submission end-to-end grading latency in ms.');
  lines.push('# TYPE leetkob_grading_end_to_end_ms gauge');
  lines.push(`leetkob_grading_end_to_end_ms{stat="avg"} ${snapshot.grading.endToEndAvgMs ?? 0}`);
  lines.push(`leetkob_grading_end_to_end_ms{stat="p50"} ${snapshot.grading.endToEndP50Ms ?? 0}`);
  lines.push(`leetkob_grading_end_to_end_ms{stat="p95"} ${snapshot.grading.endToEndP95Ms ?? 0}`);

  lines.push('# HELP leetkob_grading_sandbox_ms Sandbox C++ execution time in ms.');
  lines.push('# TYPE leetkob_grading_sandbox_ms gauge');
  lines.push(`leetkob_grading_sandbox_ms{stat="avg"} ${snapshot.grading.sandboxAvgMs ?? 0}`);
  lines.push(`leetkob_grading_sandbox_ms{stat="p95"} ${snapshot.grading.sandboxP95Ms ?? 0}`);

  lines.push('# HELP leetkob_llm_calls_total Total LLM constraint checker calls by call status.');
  lines.push('# TYPE leetkob_llm_calls_total counter');
  for (const status of [
    'OK',
    'SCHEMA_INVALID',
    'EVIDENCE_MISMATCH',
    'TIMEOUT',
    'PROVIDER_ERROR',
  ] as const) {
    lines.push(
      `leetkob_llm_calls_total{status="${status}"} ${snapshot.llm.statusBreakdown[status]}`,
    );
  }

  lines.push('# HELP leetkob_llm_latency_ms LLM API call latency in ms.');
  lines.push('# TYPE leetkob_llm_latency_ms gauge');
  lines.push(`leetkob_llm_latency_ms{stat="avg"} ${snapshot.llm.latencyAvgMs ?? 0}`);
  lines.push(`leetkob_llm_latency_ms{stat="p50"} ${snapshot.llm.latencyP50Ms ?? 0}`);
  lines.push(`leetkob_llm_latency_ms{stat="p95"} ${snapshot.llm.latencyP95Ms ?? 0}`);

  lines.push('# HELP leetkob_llm_tokens_total Total LLM tokens consumed by direction.');
  lines.push('# TYPE leetkob_llm_tokens_total counter');
  lines.push(`leetkob_llm_tokens_total{direction="input"} ${snapshot.usage.totalInputTokens}`);
  lines.push(`leetkob_llm_tokens_total{direction="output"} ${snapshot.usage.totalOutputTokens}`);

  lines.push('# HELP leetkob_llm_estimated_cost_usd Total estimated LLM cost in USD.');
  lines.push('# TYPE leetkob_llm_estimated_cost_usd gauge');
  lines.push(`leetkob_llm_estimated_cost_usd ${snapshot.usage.totalEstimatedCostUsd}`);

  lines.push('# HELP leetkob_llm_budget_limit_usd Configured LLM USD spending caps.');
  lines.push('# TYPE leetkob_llm_budget_limit_usd gauge');
  lines.push(
    `leetkob_llm_budget_limit_usd{scope="per_lab"} ${snapshot.usage.budget.maxCostUsdPerLab}`,
  );
  lines.push(
    `leetkob_llm_budget_limit_usd{scope="total"} ${snapshot.usage.budget.maxCostUsdTotal}`,
  );

  lines.push('# HELP leetkob_llm_lab_estimated_cost_usd Estimated LLM cost per lab in USD.');
  lines.push('# TYPE leetkob_llm_lab_estimated_cost_usd gauge');
  for (const lab of snapshot.usage.byLab) {
    lines.push(
      `leetkob_llm_lab_estimated_cost_usd{lab_id="${escapePromLabel(lab.labId)}"} ${lab.estimatedCostUsd}`,
    );
  }

  lines.push(
    '# HELP leetkob_ta_llm_reviewed_findings_total Total LLM findings reviewed by TAs (violation or sampled pass).',
  );
  lines.push('# TYPE leetkob_ta_llm_reviewed_findings_total counter');
  lines.push(
    `leetkob_ta_llm_reviewed_findings_total ${snapshot.taReview.totalReviewedLlmFindings}`,
  );

  lines.push(
    '# HELP leetkob_ta_llm_rejection_rate_ratio Share of reviewed LLM proposals rejected/overridden by TAs (0-1).',
  );
  lines.push('# TYPE leetkob_ta_llm_rejection_rate_ratio gauge');
  const ratio =
    snapshot.taReview.rejectionRatePct !== null
      ? Number((snapshot.taReview.rejectionRatePct / 100).toFixed(4))
      : 0;
  lines.push(`leetkob_ta_llm_rejection_rate_ratio ${ratio}`);

  lines.push(
    '# HELP leetkob_ta_blind_review_warning 1 when reviewed LLM findings >= 10 and TA rejection rate < 2%.',
  );
  lines.push('# TYPE leetkob_ta_blind_review_warning gauge');
  lines.push(`leetkob_ta_blind_review_warning ${snapshot.taReview.blindReviewWarning ? 1 : 0}`);

  lines.push('# HELP leetkob_http_requests_total Cumulative HTTP requests served by Gateway.');
  lines.push('# TYPE leetkob_http_requests_total counter');
  lines.push(`leetkob_http_requests_total ${snapshot.http.total.requestCount}`);

  lines.push('# HELP leetkob_http_errors_total Cumulative HTTP 4xx and 5xx responses by class.');
  lines.push('# TYPE leetkob_http_errors_total counter');
  lines.push(`leetkob_http_errors_total{class="4xx"} ${snapshot.http.total.status4xx}`);
  lines.push(`leetkob_http_errors_total{class="5xx"} ${snapshot.http.total.status5xx}`);

  lines.push('# HELP leetkob_http_requests_window Sliding-window HTTP request counts.');
  lines.push('# TYPE leetkob_http_requests_window gauge');
  lines.push(`leetkob_http_requests_window{window="1m"} ${snapshot.http.window1m.requestCount}`);
  lines.push(`leetkob_http_requests_window{window="5m"} ${snapshot.http.window5m.requestCount}`);
  lines.push(`leetkob_http_requests_window{window="15m"} ${snapshot.http.window15m.requestCount}`);

  lines.push('# HELP leetkob_http_request_rate_per_minute HTTP request rate (req/min) by window.');
  lines.push('# TYPE leetkob_http_request_rate_per_minute gauge');
  lines.push(
    `leetkob_http_request_rate_per_minute{window="1m"} ${snapshot.http.window1m.reqPerMin}`,
  );
  lines.push(
    `leetkob_http_request_rate_per_minute{window="5m"} ${snapshot.http.window5m.reqPerMin}`,
  );
  lines.push(
    `leetkob_http_request_rate_per_minute{window="15m"} ${snapshot.http.window15m.reqPerMin}`,
  );

  lines.push('# HELP leetkob_http_error_rate_pct HTTP 4xx/5xx error rate (%) by window.');
  lines.push('# TYPE leetkob_http_error_rate_pct gauge');
  lines.push(
    `leetkob_http_error_rate_pct{window="1m",class="4xx"} ${snapshot.http.window1m.error4xxRatePct}`,
  );
  lines.push(
    `leetkob_http_error_rate_pct{window="1m",class="5xx"} ${snapshot.http.window1m.error5xxRatePct}`,
  );
  lines.push(
    `leetkob_http_error_rate_pct{window="5m",class="4xx"} ${snapshot.http.window5m.error4xxRatePct}`,
  );
  lines.push(
    `leetkob_http_error_rate_pct{window="5m",class="5xx"} ${snapshot.http.window5m.error5xxRatePct}`,
  );
  lines.push(
    `leetkob_http_error_rate_pct{window="15m",class="4xx"} ${snapshot.http.window15m.error4xxRatePct}`,
  );
  lines.push(
    `leetkob_http_error_rate_pct{window="15m",class="5xx"} ${snapshot.http.window15m.error5xxRatePct}`,
  );

  lines.push('# HELP leetkob_http_latency_ms Gateway HTTP response latency (5m window) in ms.');
  lines.push('# TYPE leetkob_http_latency_ms gauge');
  lines.push(
    `leetkob_http_latency_ms{window="5m",stat="avg"} ${snapshot.http.window5m.latencyAvgMs ?? 0}`,
  );
  lines.push(
    `leetkob_http_latency_ms{window="5m",stat="p50"} ${snapshot.http.window5m.latencyP50Ms ?? 0}`,
  );
  lines.push(
    `leetkob_http_latency_ms{window="5m",stat="p95"} ${snapshot.http.window5m.latencyP95Ms ?? 0}`,
  );

  lines.push('# HELP leetkob_checker_findings_total Total constraint findings produced.');
  lines.push('# TYPE leetkob_checker_findings_total counter');
  lines.push(`leetkob_checker_findings_total ${snapshot.unsure.totalFindings}`);

  lines.push('# HELP leetkob_checker_unsure_total Total constraint findings with verdict unsure.');
  lines.push('# TYPE leetkob_checker_unsure_total counter');
  lines.push(`leetkob_checker_unsure_total ${snapshot.unsure.unsureCount}`);

  lines.push(
    '# HELP leetkob_checker_unsure_rate_pct Share of constraint findings rated unsure (%).',
  );
  lines.push('# TYPE leetkob_checker_unsure_rate_pct gauge');
  lines.push(`leetkob_checker_unsure_rate_pct ${snapshot.unsure.unsureRatePct}`);

  lines.push(
    '# HELP leetkob_checker_unsure_by_reason_total Unsure constraint findings grouped by FAQ-09 unsureReason.',
  );
  lines.push('# TYPE leetkob_checker_unsure_by_reason_total counter');
  for (const reason of UNSURE_REASONS) {
    lines.push(
      `leetkob_checker_unsure_by_reason_total{reason="${reason}"} ${snapshot.unsure.byReason[reason]}`,
    );
  }

  if (snapshot.recentWindow) {
    const w = `${snapshot.recentWindow.windowSec}s`;
    lines.push(
      '# HELP leetkob_grading_end_to_end_recent_p95_ms Rolling-window end-to-end grading p95 latency in ms.',
    );
    lines.push('# TYPE leetkob_grading_end_to_end_recent_p95_ms gauge');
    lines.push(
      `leetkob_grading_end_to_end_recent_p95_ms{window="${w}"} ${snapshot.recentWindow.endToEndP95Ms ?? 0}`,
    );

    lines.push(
      '# HELP leetkob_checker_recent_unsure_rate_pct Rolling-window share of findings rated unsure (%).',
    );
    lines.push('# TYPE leetkob_checker_recent_unsure_rate_pct gauge');
    lines.push(
      `leetkob_checker_recent_unsure_rate_pct{window="${w}"} ${snapshot.recentWindow.unsureRatePct}`,
    );

    lines.push(
      '# HELP leetkob_checker_recent_cost_cap_exceeded_total Rolling-window COST_CAP_EXCEEDED findings.',
    );
    lines.push('# TYPE leetkob_checker_recent_cost_cap_exceeded_total gauge');
    lines.push(
      `leetkob_checker_recent_cost_cap_exceeded_total{window="${w}"} ${snapshot.recentWindow.costCapExceededCount}`,
    );
  }

  return `${lines.join('\n')}\n`;
}
