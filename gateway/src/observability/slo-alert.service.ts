import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { SubmissionStore } from '../submissions/submissions.store';
import { formatStructuredLogJson, normalizeObservabilityLogEntry } from './log-redactor';
import { ObservabilityService } from './observability.service';
import type {
  AdminObservabilitySnapshot,
  SloAlertEventRecord,
  SloAlertState,
  SloAlertsResponse,
  SloStatusItem,
} from './observability.types';

export interface SloThresholds {
  windowSec: number;
  judgeP95MaxMs: number;
  queueAgeMaxSec: number;
  http5xxMaxPct: number;
  httpMinSamples: number;
  llmBudgetWarnPct: number;
  unsureMaxPct: number;
  unsureMinFindings: number;
  evalIntervalMs: number;
}

export type WebhookFetchFn = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
    signal?: AbortSignal;
  },
) => Promise<{ ok: boolean; status: number }>;

function parsePosInt(raw: string | undefined, fallback: number): number {
  if (!raw || !raw.trim()) return fallback;
  const n = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function parseNonNegInt(raw: string | undefined, fallback: number): number {
  if (!raw || !raw.trim()) return fallback;
  const n = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function parsePosFloat(raw: string | undefined, fallback: number): number {
  if (!raw || !raw.trim()) return fallback;
  const n = Number.parseFloat(raw.trim());
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function resolveSloThresholds(env: NodeJS.ProcessEnv = process.env): SloThresholds {
  return {
    windowSec: parsePosInt(env.SLO_WINDOW_SEC, 900),
    judgeP95MaxMs: parsePosInt(env.SLO_JUDGE_P95_MAX_MS, 60_000),
    queueAgeMaxSec: parsePosInt(env.SLO_QUEUE_AGE_MAX_SEC, 45),
    http5xxMaxPct: parsePosFloat(env.SLO_HTTP_5XX_MAX_PCT, 1.0),
    httpMinSamples: parsePosInt(env.SLO_HTTP_MIN_SAMPLES, 10),
    llmBudgetWarnPct: parsePosFloat(env.SLO_LLM_BUDGET_WARN_PCT, 80.0),
    unsureMaxPct: parsePosFloat(env.SLO_UNSURE_MAX_PCT, 20.0),
    unsureMinFindings: parsePosInt(env.SLO_UNSURE_MIN_FINDINGS, 10),
    evalIntervalMs: parseNonNegInt(env.SLO_EVAL_INTERVAL_MS, 30_000),
  };
}

export function evaluateSlos(
  snapshot: AdminObservabilitySnapshot,
  env: NodeJS.ProcessEnv = process.env,
): SloStatusItem[] {
  const t = resolveSloThresholds(env);

  const recent = snapshot.recentWindow;
  const windowSec = recent?.windowSec ?? t.windowSec;
  const windowLabel = windowSec % 60 === 0 ? `${Math.round(windowSec / 60)}m` : `${windowSec}s`;

  // Rolling-window evaluation so judge_latency_p95 auto-resolves after a load burst subsides
  // (Post-mortem 2026-12-21 Follow-up #6).
  const judgedCount = recent ? recent.judgedCount : snapshot.grading.totalJudged;
  const p95 = recent ? recent.endToEndP95Ms : snapshot.grading.endToEndP95Ms;
  const judgeBreaching = judgedCount > 0 && p95 !== null && p95 > t.judgeP95MaxMs;

  const oldestAge = snapshot.queue.oldestPendingAgeSec;
  const queueBreaching = oldestAge !== null && oldestAge > t.queueAgeMaxSec;

  const http5m = snapshot.http.window5m;
  const httpBreaching =
    http5m.requestCount >= t.httpMinSamples && http5m.error5xxRatePct >= t.http5xxMaxPct;

  const budgetPct = snapshot.usage.budget.totalBudgetUsedPct;
  const budgetBreaching = budgetPct >= t.llmBudgetWarnPct;

  // Rolling-window unsure-rate SLO catches premature COST_CAP_EXCEEDED or model degradation spikes
  // (Post-mortem 2026-12-21 Follow-up #6).
  const findingsCount = recent ? recent.findingsCount : snapshot.unsure.totalFindings;
  const unsureCount = recent ? recent.unsureCount : snapshot.unsure.unsureCount;
  const unsureRatePct = recent ? recent.unsureRatePct : snapshot.unsure.unsureRatePct;
  const costCapExceededCount = recent
    ? recent.costCapExceededCount
    : snapshot.unsure.byReason.COST_CAP_EXCEEDED;
  const unsureBreaching = findingsCount >= t.unsureMinFindings && unsureRatePct >= t.unsureMaxPct;
  const costCapNote =
    costCapExceededCount > 0 ? `, incl. ${costCapExceededCount} COST_CAP_EXCEEDED` : '';

  return [
    {
      key: 'judge_latency_p95',
      name: `Judge End-to-End p95 Latency (${windowLabel})`,
      objective: `95% of judged submissions (${windowLabel} window) complete within <= ${t.judgeP95MaxMs} ms`,
      unit: 'ms',
      operator: '<=',
      threshold: t.judgeP95MaxMs,
      measured: p95,
      status: judgeBreaching ? 'BREACHING' : 'OK',
      summary: judgeBreaching
        ? `Rolling ${windowLabel} judge p95 latency ${p95} ms (${judgedCount} judged) exceeded ${t.judgeP95MaxMs} ms SLO target.`
        : p95 !== null
          ? `Rolling ${windowLabel} judge p95 latency ${p95} ms (${judgedCount} judged) is within <= ${t.judgeP95MaxMs} ms target.`
          : `No submissions judged in the last ${windowLabel} window.`,
    },
    {
      key: 'queue_oldest_pending_age',
      name: 'Oldest Pending Queue Job Age',
      objective: `Oldest pending JUDGE/CHECK job waits <= ${t.queueAgeMaxSec} s`,
      unit: 's',
      operator: '<=',
      threshold: t.queueAgeMaxSec,
      measured: oldestAge ?? 0,
      status: queueBreaching ? 'BREACHING' : 'OK',
      summary: queueBreaching
        ? `Oldest pending queue job age ${oldestAge}s exceeded ${t.queueAgeMaxSec}s SLO threshold.`
        : `Oldest pending queue job age ${oldestAge ?? 0}s is within <= ${t.queueAgeMaxSec}s target.`,
    },
    {
      key: 'http_5xx_error_rate',
      name: 'Gateway HTTP 5xx Error Rate (5m)',
      objective: `5m HTTP 5xx error rate < ${t.http5xxMaxPct}% (min ${t.httpMinSamples} requests)`,
      unit: '%',
      operator: '<',
      threshold: t.http5xxMaxPct,
      measured: http5m.error5xxRatePct,
      status: httpBreaching ? 'BREACHING' : 'OK',
      summary: httpBreaching
        ? `5m HTTP 5xx rate ${http5m.error5xxRatePct}% (${http5m.status5xx}/${http5m.requestCount}) breached < ${t.http5xxMaxPct}% SLO.`
        : `5m HTTP 5xx rate ${http5m.error5xxRatePct}% (${http5m.status5xx}/${http5m.requestCount}) is within target.`,
    },
    {
      key: 'llm_budget_spend',
      name: 'LLM Total Budget Consumption',
      objective: `Total LLM spend remains < ${t.llmBudgetWarnPct}% of configured budget cap`,
      unit: '%',
      operator: '<',
      threshold: t.llmBudgetWarnPct,
      measured: budgetPct,
      status: budgetBreaching ? 'BREACHING' : 'OK',
      summary: budgetBreaching
        ? `LLM spend reached ${budgetPct}% ($${snapshot.usage.totalEstimatedCostUsd.toFixed(4)} / $${snapshot.usage.budget.maxCostUsdTotal.toFixed(2)}), breaching ${t.llmBudgetWarnPct}% warning SLO.`
        : `LLM spend is at ${budgetPct}% ($${snapshot.usage.totalEstimatedCostUsd.toFixed(4)} / $${snapshot.usage.budget.maxCostUsdTotal.toFixed(2)}).`,
    },
    {
      key: 'unsure_rate',
      name: `Checker Unsure / Cost-Cap Rate (${windowLabel})`,
      objective: `${windowLabel} unsure finding share < ${t.unsureMaxPct}% (min ${t.unsureMinFindings} findings)`,
      unit: '%',
      operator: '<',
      threshold: t.unsureMaxPct,
      measured: unsureRatePct,
      status: unsureBreaching ? 'BREACHING' : 'OK',
      summary: unsureBreaching
        ? `Rolling ${windowLabel} unsure rate reached ${unsureRatePct}% (${unsureCount}/${findingsCount}${costCapNote}), breaching < ${t.unsureMaxPct}% SLO.`
        : findingsCount > 0
          ? `Rolling ${windowLabel} unsure rate is ${unsureRatePct}% (${unsureCount}/${findingsCount}${costCapNote}), within < ${t.unsureMaxPct}% target.`
          : `No constraint findings recorded in the last ${windowLabel} window.`,
    },
  ];
}

/**
 * Periodic SLO evaluator & alert transition recorder (PA#5 Task D4).
 * Records FIRING / RESOLVED transitions in slo_alert_events + structured JSON logs
 * with identical timestamps, and optionally dispatches a Discord/Slack/HTTP webhook.
 */
@Injectable()
export class SloAlertService implements OnModuleInit, OnModuleDestroy {
  private readonly activeFiringSlos = new Set<string>();
  private hydrated = false;
  private timer: NodeJS.Timeout | null = null;
  private evaluationInFlight = false;
  private customFetchFn: WebhookFetchFn | null = null;

  constructor(
    private readonly observabilityService: ObservabilityService,
    private readonly submissionStore: SubmissionStore,
  ) {}

  onModuleInit(): void {
    const isTestEnv = process.env.NODE_ENV === 'test' || process.env.JEST_WORKER_ID !== undefined;
    const { evalIntervalMs } = resolveSloThresholds();
    if (isTestEnv || evalIntervalMs <= 0) {
      return;
    }
    this.timer = setInterval(() => {
      void this.evaluateNow().catch(() => {
        // Never allow background SLO polling errors to crash Gateway.
      });
    }, evalIntervalMs);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  setWebhookFetchForTesting(fetchFn: WebhookFetchFn | null): void {
    this.customFetchFn = fetchFn;
  }

  resetStateForTesting(): void {
    this.activeFiringSlos.clear();
    this.hydrated = false;
  }

  private resolveWebhookUrl(): string | null {
    const raw = process.env.ALERT_WEBHOOK_URL?.trim();
    if (!raw) {
      return null;
    }
    if (!/^https?:\/\//i.test(raw)) {
      return null;
    }
    return raw;
  }

  private async hydrateActiveStateOnce(): Promise<void> {
    if (this.hydrated) {
      return;
    }
    this.hydrated = true;
    try {
      const recent = await this.submissionStore.listSloAlertEventsAsync(200);
      const latestBySlo = new Map<string, SloAlertState>();
      for (const evt of recent) {
        if (!latestBySlo.has(evt.sloKey)) {
          latestBySlo.set(evt.sloKey, evt.state);
        }
      }
      for (const [sloKey, state] of latestBySlo.entries()) {
        if (state === 'FIRING') {
          this.activeFiringSlos.add(sloKey);
        }
      }
    } catch {
      // Safe fallback when starting against an uninitialized store.
    }
  }

  private async dispatchWebhook(payload: {
    sloKey: string;
    state: SloAlertState;
    measuredValue: number;
    thresholdValue: number;
    summary: string;
    triggeredAt: string;
  }): Promise<boolean> {
    const webhookUrl = this.resolveWebhookUrl();
    if (!webhookUrl) {
      return false;
    }
    const fetchImpl: WebhookFetchFn | undefined =
      this.customFetchFn ?? (typeof fetch === 'function' ? (fetch as WebhookFetchFn) : undefined);
    if (!fetchImpl) {
      return false;
    }

    const headline = `[${payload.state}] LeeTKOB SLO Alert (${payload.sloKey}): ${payload.summary}`;
    const body = JSON.stringify({
      content: headline,
      text: headline,
      service: 'leetkob-gateway',
      sloKey: payload.sloKey,
      state: payload.state,
      measuredValue: payload.measuredValue,
      thresholdValue: payload.thresholdValue,
      summary: payload.summary,
      triggeredAt: payload.triggeredAt,
    });

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5_000);
    timeout.unref?.();
    try {
      const response = await fetchImpl(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal: controller.signal,
      });
      return Boolean(response?.ok);
    } catch {
      return false;
    } finally {
      clearTimeout(timeout);
    }
  }

  /** Read-only view for GET /admin/alerts (never mutates alert state). */
  async getAlertsStatus(limit = 50): Promise<SloAlertsResponse> {
    const [snapshot, history] = await Promise.all([
      this.observabilityService.getSnapshot(),
      this.submissionStore.listSloAlertEventsAsync(limit),
    ]);
    return {
      evaluatedAt: snapshot.generatedAt,
      webhookConfigured: this.resolveWebhookUrl() !== null,
      slos: evaluateSlos(snapshot),
      history,
    };
  }

  /**
   * Evaluates all SLOs, persists FIRING / RESOLVED transitions with matching structured
   * log timestamps, and optionally sends webhook notifications.
   */
  async evaluateNow(limit = 50): Promise<SloAlertsResponse> {
    if (this.evaluationInFlight) {
      return this.getAlertsStatus(limit);
    }
    this.evaluationInFlight = true;
    try {
      await this.hydrateActiveStateOnce();
      const snapshot = await this.observabilityService.getSnapshot();
      const slos = evaluateSlos(snapshot);
      const transitions: SloAlertEventRecord[] = [];

      for (const slo of slos) {
        const wasFiring = this.activeFiringSlos.has(slo.key);
        const isBreaching = slo.status === 'BREACHING';

        let nextState: SloAlertState | null = null;
        if (isBreaching && !wasFiring) {
          nextState = 'FIRING';
          this.activeFiringSlos.add(slo.key);
        } else if (!isBreaching && wasFiring) {
          nextState = 'RESOLVED';
          this.activeFiringSlos.delete(slo.key);
        }

        if (!nextState) {
          continue;
        }

        const triggeredAt = new Date().toISOString();
        const measuredValue = slo.measured ?? 0;
        const webhookDelivered = await this.dispatchWebhook({
          sloKey: slo.key,
          state: nextState,
          measuredValue,
          thresholdValue: slo.threshold,
          summary: slo.summary,
          triggeredAt,
        });

        const metadata = {
          sloKey: slo.key,
          state: nextState,
          unit: slo.unit,
          measuredValue,
          thresholdValue: slo.threshold,
          webhookDelivered,
          queueDepth: snapshot.queue.totalDepth,
          http5mRequests: snapshot.http.window5m.requestCount,
        };

        const recorded = await this.submissionStore.recordSloAlertEventAsync({
          sloKey: slo.key,
          state: nextState,
          measuredValue,
          thresholdValue: slo.threshold,
          summary: slo.summary,
          webhookDelivered,
          metadata,
          triggeredAt,
        });
        transitions.push(recorded);

        const logEntry = await this.submissionStore.recordObservabilityLogAsync({
          ts: triggeredAt,
          level: nextState === 'FIRING' ? 'warn' : 'info',
          service: 'gateway',
          event: nextState === 'FIRING' ? 'slo_alert_firing' : 'slo_alert_resolved',
          metadata: {
            alertId: recorded.id,
            ...metadata,
            summary: slo.summary,
          },
        });

        const shouldLogStdout =
          process.env.LOG_HTTP_REQUESTS === 'true' ||
          (process.env.NODE_ENV !== 'test' && process.env.JEST_WORKER_ID === undefined);
        if (shouldLogStdout) {
          process.stdout.write(
            `${formatStructuredLogJson(normalizeObservabilityLogEntry(logEntry))}\n`,
          );
        }
      }

      const history = await this.submissionStore.listSloAlertEventsAsync(limit);
      return {
        evaluatedAt: transitions[0]?.triggeredAt ?? snapshot.generatedAt,
        webhookConfigured: this.resolveWebhookUrl() !== null,
        slos,
        history,
      };
    } finally {
      this.evaluationInFlight = false;
    }
  }
}
