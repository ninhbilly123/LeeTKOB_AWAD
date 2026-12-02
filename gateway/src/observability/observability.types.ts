import { JudgeVerdict, ModelCallStatus } from '../submissions/submissions.types';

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

  return `${lines.join('\n')}\n`;
}
