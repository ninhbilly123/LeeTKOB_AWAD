import type { CheckerClient } from '../checker/checker-http.client';
import { toCheckerConstraints } from '../checker/checker-http.client';
import {
  type BuildWorkerLogOptions,
  buildSanitizedSpan,
  buildSanitizedWorkerLog,
} from '../observability/structured-logger';
import type { SandboxRunner } from '../sandbox/runner.interface';
import type {
  SubmissionJob,
  SubmissionJobStage,
  WorkerObservabilityLogInput,
  WorkerTraceSpanInput,
} from '../types';
import type { WorkerJobStore } from './job-store';

export interface JudgeWorkerOptions {
  workerId: string;
  jobStore: WorkerJobStore;
  sandboxRunner: SandboxRunner;
  checkerClient: CheckerClient;
  pollIntervalMs?: number;
  concurrency?: number;
  staleJobAfterSec?: number;
  staleSweepIntervalMs?: number;
  leaseRenewIntervalMs?: number;
  retryBackoffSec?: number;
  maxLlmCallsPerLab?: number;
  maxLlmCostUsdPerLab?: number;
  maxLlmCostUsdTotal?: number;
  logger?: (message: string) => void;
}

/**
 * Standalone queue worker executing two short-transaction stages:
 *   1. JUDGE: compiles & runs C++17 tests via SandboxRunner, records verdicts, promotes AC -> CHECK.
 *   2. CHECK: calls internal checker HTTP service for Accepted submissions, records findings/logs.
 *
 * Gracefully drains in-flight work on stop() (SIGTERM/SIGINT), renews active job leases during
 * long evaluations, enforces locked_by fencing, and tolerates stop -> submit -> start
 * plus message redelivery without ever duplicating verdicts or findings.
 */
export class JudgeWorker {
  private readonly workerId: string;
  private readonly jobStore: WorkerJobStore;
  private readonly sandboxRunner: SandboxRunner;
  private readonly checkerClient: CheckerClient;
  private readonly pollIntervalMs: number;
  private readonly concurrency: number;
  private readonly staleJobAfterSec: number;
  private readonly staleSweepIntervalMs: number;
  private readonly leaseRenewIntervalMs: number;
  private readonly retryBackoffSec: number;
  private readonly maxLlmCallsPerLab: number;
  private readonly maxLlmCostUsdPerLab: number;
  private readonly maxLlmCostUsdTotal: number;
  private readonly logger: (message: string) => void;

  private running = false;
  private draining = false;
  private readonly activeSlots = new Map<number, Promise<void>>();
  private slotCounter = 0;
  private pollTimer: NodeJS.Timeout | null = null;
  private staleTimer: NodeJS.Timeout | null = null;
  private readonly inFlightLlmCallsByLab = new Map<string, number>();
  private readonly labBudgetLocks = new Map<string, Promise<void>>();

  constructor(options: JudgeWorkerOptions) {
    this.workerId = options.workerId;
    this.jobStore = options.jobStore;
    this.sandboxRunner = options.sandboxRunner;
    this.checkerClient = options.checkerClient;
    this.pollIntervalMs = options.pollIntervalMs ?? 1000;
    this.concurrency = Math.min(8, Math.max(1, Math.floor(options.concurrency ?? 1)));
    this.staleJobAfterSec = options.staleJobAfterSec ?? 120;
    this.staleSweepIntervalMs = options.staleSweepIntervalMs ?? 30_000;
    this.leaseRenewIntervalMs =
      options.leaseRenewIntervalMs ??
      Math.max(5_000, Math.floor((this.staleJobAfterSec * 1000) / 3));
    this.retryBackoffSec = options.retryBackoffSec ?? 5;
    this.maxLlmCallsPerLab = options.maxLlmCallsPerLab ?? 200;
    this.maxLlmCostUsdPerLab = options.maxLlmCostUsdPerLab ?? 2.0;
    this.maxLlmCostUsdTotal = options.maxLlmCostUsdTotal ?? 100.0;
    this.logger = options.logger ?? ((line) => process.stdout.write(`${line}\n`));
  }

  private estimateSemanticCallSlots(
    constraints: ReadonlyArray<{ id: string; text: string }>,
  ): number {
    let semanticCount = 0;
    for (const c of constraints) {
      const isBanList = /^\s*do\s+not\s+(?:use|call)\b/i.test(c.text) && /`[^`]+`/.test(c.text);
      if (!isBanList) {
        semanticCount += 1;
      }
    }
    return semanticCount;
  }

  private async withLabBudgetLock<T>(labId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.labBudgetLocks.get(labId) ?? Promise.resolve();
    let releaseLock!: () => void;
    const current = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    const tail = prev.then(() => current);
    this.labBudgetLocks.set(labId, tail);

    await prev;
    try {
      return await fn();
    } finally {
      releaseLock();
      if (this.labBudgetLocks.get(labId) === tail) {
        this.labBudgetLocks.delete(labId);
      }
    }
  }

  private releaseLabLlmReservation(labId: string, reservedCalls: number): void {
    if (reservedCalls <= 0) return;
    const current = this.inFlightLlmCallsByLab.get(labId) ?? 0;
    const next = Math.max(0, current - reservedCalls);
    if (next === 0) {
      this.inFlightLlmCallsByLab.delete(labId);
    } else {
      this.inFlightLlmCallsByLab.set(labId, next);
    }
  }

  private resolveJobTraceId(job: SubmissionJob): string {
    const existing = job.traceId?.trim();
    return existing && existing.length > 0 ? existing : `job:${job.id}:sub:${job.submissionId}`;
  }

  private emitStructuredLog(
    options: BuildWorkerLogOptions,
    extraPii?: ReadonlyArray<string>,
  ): WorkerObservabilityLogInput {
    const { record, jsonLine } = buildSanitizedWorkerLog(options, extraPii);
    this.logger(jsonLine);
    return record;
  }

  private async persistObservabilityBestEffort(
    spans: WorkerTraceSpanInput[],
    logs: WorkerObservabilityLogInput[],
  ): Promise<void> {
    try {
      if (spans.length > 0 && this.jobStore.recordTraceSpans) {
        await this.jobStore.recordTraceSpans(spans);
      }
      if (logs.length > 0 && this.jobStore.recordObservabilityLogs) {
        await this.jobStore.recordObservabilityLogs(logs);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.emitStructuredLog({
        level: 'warn',
        event: 'observability_persist_failed',
        metadata: { workerId: this.workerId, error: message },
      });
    }
  }

  isRunning(): boolean {
    return this.running;
  }

  /**
   * Claims and executes at most one queued job (respecting stage preference, falling back to the other stage).
   * Returns true if a job was processed, false if the queue was empty.
   */
  async processOnce(preferStage: SubmissionJobStage = 'JUDGE'): Promise<boolean> {
    const order: [SubmissionJobStage, SubmissionJobStage] =
      preferStage === 'CHECK' ? ['CHECK', 'JUDGE'] : ['JUDGE', 'CHECK'];

    for (const stage of order) {
      const job = await this.jobStore.claimNextJob(this.workerId, stage);
      if (job) {
        if (stage === 'JUDGE') {
          await this.handleJudgeJob(job);
        } else {
          await this.handleCheckJob(job);
        }
        return true;
      }
    }

    return false;
  }

  /** Drains all currently claimable jobs until the queue is empty or stop() is requested. */
  async drainOnce(): Promise<number> {
    let processed = 0;
    while (await this.processOnce()) {
      processed += 1;
      if (!this.running && this.draining) {
        break;
      }
    }
    return processed;
  }

  private startLeaseHeartbeat(job: SubmissionJob): NodeJS.Timeout | null {
    if (!this.jobStore.renewJobLease) {
      return null;
    }
    const renew = this.jobStore.renewJobLease.bind(this.jobStore);
    const traceId = this.resolveJobTraceId(job);
    return setInterval(() => {
      void renew(job.id, this.workerId).catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        this.emitStructuredLog(
          {
            level: 'warn',
            event: 'lease_renewal_error',
            traceId,
            jobId: job.id,
            submissionId: job.submissionId,
            labId: job.labId,
            metadata: { workerId: this.workerId, error: message },
          },
          job.studentIdentifiers,
        );
      });
    }, this.leaseRenewIntervalMs);
  }

  private async handleJudgeJob(job: SubmissionJob): Promise<void> {
    const leaseTimer = this.startLeaseHeartbeat(job);
    const traceId = this.resolveJobTraceId(job);
    const claimedMs = Date.now();
    const claimedIso = new Date(claimedMs).toISOString();
    const enqueuedMs = Number.isFinite(Date.parse(job.createdAt))
      ? Date.parse(job.createdAt)
      : claimedMs;
    const waitStartedIso = new Date(Math.min(enqueuedMs, claimedMs)).toISOString();

    const spans: WorkerTraceSpanInput[] = [
      buildSanitizedSpan(
        {
          submissionId: job.submissionId,
          traceId,
          service: 'judge-worker',
          spanName: 'queue.wait_judge',
          status: 'OK',
          startedAt: waitStartedIso,
          endedAt: claimedIso,
          metadata: { jobId: job.id, workerId: this.workerId, attempt: job.attempts ?? 1 },
        },
        job.studentIdentifiers,
      ),
    ];

    try {
      const sandboxStartMs = Date.now();
      const execResult = await this.sandboxRunner.evaluate(job);
      const sandboxEndMs = Date.now();
      const sandboxDurationMs = Math.max(0, sandboxEndMs - sandboxStartMs);
      const judgedAtIso = new Date(sandboxEndMs).toISOString();

      spans.push(
        buildSanitizedSpan(
          {
            submissionId: job.submissionId,
            traceId,
            service: 'judge-worker',
            spanName: 'judge.sandbox',
            status: 'OK',
            startedAt: new Date(sandboxStartMs).toISOString(),
            endedAt: judgedAtIso,
            durationMs: sandboxDurationMs,
            metadata: {
              jobId: job.id,
              workerId: this.workerId,
              overallVerdict: execResult.overallVerdict,
              testCount: execResult.testResults.length,
              passedTests: execResult.testResults.filter((t) => t.verdict === 'AC').length,
              maxTimeMs: execResult.maxTimeMs,
              maxMemoryKb: execResult.maxMemoryKb,
            },
          },
          job.studentIdentifiers,
        ),
      );

      const storeStartMs = Date.now();
      await this.jobStore.recordJudgeResult({
        submissionId: job.submissionId,
        workerId: this.workerId,
        overallVerdict: execResult.overallVerdict,
        compileOutput: execResult.compileOutput,
        testResults: execResult.testResults,
        maxTimeMs: execResult.maxTimeMs,
        maxMemoryKb: execResult.maxMemoryKb,
        judgedAt: judgedAtIso,
      });
      const storeEndMs = Date.now();

      // Non-AC submissions finish the pipeline here (FAQ-04); AC submissions record store.verdict in handleCheckJob.
      if (execResult.overallVerdict !== 'AC') {
        spans.push(
          buildSanitizedSpan(
            {
              submissionId: job.submissionId,
              traceId,
              service: 'judge-worker',
              spanName: 'store.verdict',
              status: 'OK',
              startedAt: new Date(storeStartMs).toISOString(),
              endedAt: new Date(storeEndMs).toISOString(),
              durationMs: Math.max(0, storeEndMs - storeStartMs),
              metadata: {
                stage: 'JUDGE',
                overallVerdict: execResult.overallVerdict,
                checkerSkipped: true,
              },
            },
            job.studentIdentifiers,
          ),
        );
      }

      const logRecord = this.emitStructuredLog(
        {
          level: 'info',
          event: 'judge_completed',
          traceId,
          jobId: job.id,
          submissionId: job.submissionId,
          labId: job.labId,
          durationMs: sandboxDurationMs,
          metadata: {
            workerId: this.workerId,
            verdict: execResult.overallVerdict,
            tests: execResult.testResults.length,
            passedTests: execResult.testResults.filter((t) => t.verdict === 'AC').length,
            maxTimeMs: execResult.maxTimeMs,
            maxMemoryKb: execResult.maxMemoryKb,
          },
        },
        job.studentIdentifiers,
      );
      await this.persistObservabilityBestEffort(spans, [logRecord]);
    } catch (err) {
      const errorEndIso = new Date().toISOString();
      const message = err instanceof Error ? err.message : String(err);
      const outcome = await this.jobStore.recordJobFailure(
        job.id,
        job.submissionId,
        message,
        this.retryBackoffSec,
        this.workerId,
      );
      spans.push(
        buildSanitizedSpan(
          {
            submissionId: job.submissionId,
            traceId,
            service: 'judge-worker',
            spanName: 'judge.sandbox',
            status: 'ERROR',
            startedAt: claimedIso,
            endedAt: errorEndIso,
            metadata: { jobId: job.id, outcome, error: message },
          },
          job.studentIdentifiers,
        ),
      );
      const logRecord = this.emitStructuredLog(
        {
          level: 'error',
          event: 'judge_failed',
          traceId,
          jobId: job.id,
          submissionId: job.submissionId,
          labId: job.labId,
          metadata: { workerId: this.workerId, outcome, error: message },
        },
        job.studentIdentifiers,
      );
      await this.persistObservabilityBestEffort(spans, [logRecord]);
    } finally {
      if (leaseTimer) {
        clearInterval(leaseTimer);
      }
    }
  }

  private async handleCheckJob(job: SubmissionJob): Promise<void> {
    const leaseTimer = this.startLeaseHeartbeat(job);
    const traceId = this.resolveJobTraceId(job);
    const claimedMs = Date.now();
    const claimedIso = new Date(claimedMs).toISOString();
    const checkEnqueuedRaw = job.stageEnqueuedAt ?? job.createdAt;
    const checkEnqueuedMs = Number.isFinite(Date.parse(checkEnqueuedRaw))
      ? Date.parse(checkEnqueuedRaw)
      : claimedMs;
    const waitStartedIso = new Date(Math.min(checkEnqueuedMs, claimedMs)).toISOString();

    const spans: WorkerTraceSpanInput[] = [
      buildSanitizedSpan(
        {
          submissionId: job.submissionId,
          traceId,
          service: 'judge-worker',
          spanName: 'queue.wait_check',
          status: 'OK',
          startedAt: waitStartedIso,
          endedAt: claimedIso,
          metadata: { jobId: job.id, workerId: this.workerId, attempt: job.attempts ?? 1 },
        },
        job.studentIdentifiers,
      ),
    ];

    try {
      const constraints = toCheckerConstraints(job.constraints ?? []);
      if (constraints.length === 0) {
        const storeStartMs = Date.now();
        await this.jobStore.recordCheckerResult({
          submissionId: job.submissionId,
          labId: job.labId,
          workerId: this.workerId,
          model: null,
          promptVersion: null,
          checkedAt: new Date().toISOString(),
          findings: [],
          callLogs: [],
        });
        const storeEndMs = Date.now();
        spans.push(
          buildSanitizedSpan(
            {
              submissionId: job.submissionId,
              traceId,
              service: 'judge-worker',
              spanName: 'store.verdict',
              status: 'OK',
              startedAt: new Date(storeStartMs).toISOString(),
              endedAt: new Date(storeEndMs).toISOString(),
              durationMs: Math.max(0, storeEndMs - storeStartMs),
              metadata: { stage: 'CHECK', findings: 0 },
            },
            job.studentIdentifiers,
          ),
        );
        const logRecord = this.emitStructuredLog(
          {
            level: 'info',
            event: 'check_completed',
            traceId,
            jobId: job.id,
            submissionId: job.submissionId,
            labId: job.labId,
            durationMs: Math.max(0, storeEndMs - claimedMs),
            metadata: { workerId: this.workerId, findings: 0, calls: 0, reason: 'no_constraints' },
          },
          job.studentIdentifiers,
        );
        await this.persistObservabilityBestEffort(spans, [logRecord]);
        return;
      }

      const maxLabCostMicros = Math.round(this.maxLlmCostUsdPerLab * 1_000_000);
      const maxTotalCostMicros = Math.round(this.maxLlmCostUsdTotal * 1_000_000);
      const estimatedSemanticCalls = this.estimateSemanticCallSlots(constraints);

      // Serialize per-lab cap inspection + in-flight call reservation to prevent TOCTOU overshoot
      // when WORKER_CONCURRENCY > 1 (Post-mortem 2026-12-21 Follow-up #5).
      const reservation = await this.withLabBudgetLock(job.labId, async () => {
        const usage = this.jobStore.getLlmUsageSummary
          ? await this.jobStore.getLlmUsageSummary(job.labId)
          : {
              labCalls: await this.jobStore.countLabModelCalls(job.labId),
              labCostMicros: 0,
              totalCostMicros: 0,
            };
        const inFlightCalls = this.inFlightLlmCallsByLab.get(job.labId) ?? 0;
        const effectiveLabCalls = usage.labCalls + inFlightCalls;
        const capReason =
          effectiveLabCalls >= this.maxLlmCallsPerLab
            ? 'calls_per_lab'
            : usage.labCostMicros >= maxLabCostMicros
              ? 'usd_per_lab'
              : usage.totalCostMicros >= maxTotalCostMicros
                ? 'usd_total'
                : null;
        const costCapExceeded = capReason !== null;
        const reservedCalls =
          !costCapExceeded && estimatedSemanticCalls > 0 ? estimatedSemanticCalls : 0;
        if (reservedCalls > 0) {
          this.inFlightLlmCallsByLab.set(job.labId, inFlightCalls + reservedCalls);
        }
        return { usage, capReason, costCapExceeded, reservedCalls };
      });

      const { usage, capReason, costCapExceeded, reservedCalls } = reservation;

      let checkerCallStartMs = 0;
      let checkerCallEndMs = 0;
      let checkerTotalMs = 0;
      let hardRuleCount = 0;
      let storeStartMs = 0;
      let storeEndMs = 0;
      let checkerResult!: Awaited<ReturnType<CheckerClient['check']>>;
      let reservationReleased = reservedCalls === 0;

      try {
        checkerCallStartMs = Date.now();
        checkerResult = await this.checkerClient.check({
          submissionId: job.submissionId,
          statement: job.statement ?? '',
          sourceCode: job.code,
          constraints,
          studentIdentifiers: job.studentIdentifiers ?? [job.studentId],
          costCapExceeded,
          requestId: traceId,
        });
        checkerCallEndMs = Date.now();
        checkerTotalMs = Math.max(0, checkerCallEndMs - checkerCallStartMs);

        hardRuleCount = checkerResult.results.filter((r) => r.source === 'HARD_RULE').length;
        const totalLlmLatencyMs = checkerResult.callLogs.reduce(
          (sum, c) => sum + (Number.isFinite(c.latencyMs) && c.latencyMs > 0 ? c.latencyMs : 0),
          0,
        );
        const fallbackHardRulesMs = Math.max(0, checkerTotalMs - totalLlmLatencyMs);
        const hardRulesDurationMs =
          checkerResult.hardRulesMs !== undefined ? checkerResult.hardRulesMs : fallbackHardRulesMs;
        const hardRulesStartIso =
          checkerResult.hardRulesStartedAt ?? new Date(checkerCallStartMs).toISOString();
        const hardRulesEndMs = checkerResult.hardRulesEndedAt
          ? Date.parse(checkerResult.hardRulesEndedAt)
          : Math.min(checkerCallEndMs, Date.parse(hardRulesStartIso) + hardRulesDurationMs);
        const hardRulesEndIso = Number.isFinite(hardRulesEndMs)
          ? new Date(Math.max(Date.parse(hardRulesStartIso), hardRulesEndMs)).toISOString()
          : new Date(checkerCallEndMs).toISOString();

        spans.push(
          buildSanitizedSpan(
            {
              submissionId: job.submissionId,
              traceId,
              service: 'checker',
              spanName: 'checker.hard_rules',
              status: 'OK',
              startedAt: hardRulesStartIso,
              endedAt: hardRulesEndIso,
              durationMs: hardRulesDurationMs,
              metadata: {
                hardRuleCount,
                totalConstraints: constraints.length,
              },
            },
            job.studentIdentifiers,
          ),
        );

        // Record one span per LLM model call carrying model, tokens, cost, and status (never prompts/raw responses).
        let cursorMs = Date.parse(hardRulesEndIso);
        for (let idx = 0; idx < checkerResult.callLogs.length; idx += 1) {
          const call = checkerResult.callLogs[idx];
          const callLatencyMs =
            Number.isFinite(call.latencyMs) && call.latencyMs >= 0 ? Math.round(call.latencyMs) : 0;
          const spanStartMs =
            call.startedAt && Number.isFinite(Date.parse(call.startedAt))
              ? Date.parse(call.startedAt)
              : cursorMs;
          const spanEndMs =
            call.endedAt && Number.isFinite(Date.parse(call.endedAt))
              ? Math.max(spanStartMs, Date.parse(call.endedAt))
              : spanStartMs + callLatencyMs;
          cursorMs = spanEndMs;

          spans.push(
            buildSanitizedSpan(
              {
                submissionId: job.submissionId,
                traceId,
                service: 'checker',
                spanName: 'checker.llm_call',
                status: call.status === 'OK' ? 'OK' : 'ERROR',
                startedAt: new Date(spanStartMs).toISOString(),
                endedAt: new Date(spanEndMs).toISOString(),
                durationMs: callLatencyMs,
                metadata: {
                  callOrdinal: call.callOrdinal ?? idx + 1,
                  providerRequestId: call.requestId || null,
                  model: call.model,
                  promptVersion: call.promptVersion ?? checkerResult.promptVersion ?? null,
                  constraints: call.constraints,
                  inputTokens: call.inputTokens,
                  outputTokens: call.outputTokens,
                  estimatedCostUsd: Number(call.estimatedCostUsd.toFixed(6)),
                  callStatus: call.status,
                },
              },
              job.studentIdentifiers,
            ),
          );
        }

        const persistCheckerResult = async () => {
          storeStartMs = Date.now();
          await this.jobStore.recordCheckerResult({
            submissionId: job.submissionId,
            labId: job.labId,
            workerId: this.workerId,
            model: checkerResult.model,
            promptVersion: checkerResult.promptVersion,
            checkedAt: checkerResult.checkedAt,
            findings: checkerResult.results.map((r) => ({
              constraintCode: r.constraint,
              source: r.source,
              verdict: r.verdict,
              unsureReason: r.unsureReason,
              evidence: r.evidence,
              reason: r.reason,
            })),
            callLogs: checkerResult.callLogs,
          });
          storeEndMs = Date.now();
        };

        if (reservedCalls > 0) {
          // Atomically persist model_call_logs and release the in-flight reservation under
          // the per-lab budget lock so concurrent slots never observe double-counted or missed calls.
          await this.withLabBudgetLock(job.labId, async () => {
            try {
              await persistCheckerResult();
            } finally {
              if (!reservationReleased) {
                this.releaseLabLlmReservation(job.labId, reservedCalls);
                reservationReleased = true;
              }
            }
          });
        } else {
          await persistCheckerResult();
        }
      } finally {
        if (!reservationReleased) {
          await this.withLabBudgetLock(job.labId, async () => {
            if (!reservationReleased) {
              this.releaseLabLlmReservation(job.labId, reservedCalls);
              reservationReleased = true;
            }
          });
        }
      }

      spans.push(
        buildSanitizedSpan(
          {
            submissionId: job.submissionId,
            traceId,
            service: 'judge-worker',
            spanName: 'store.verdict',
            status: 'OK',
            startedAt: new Date(storeStartMs).toISOString(),
            endedAt: new Date(storeEndMs).toISOString(),
            durationMs: Math.max(0, storeEndMs - storeStartMs),
            metadata: {
              stage: 'CHECK',
              findingsCount: checkerResult.results.length,
              llmCallCount: checkerResult.callLogs.length,
            },
          },
          job.studentIdentifiers,
        ),
      );

      const totalInputTokens = checkerResult.callLogs.reduce((s, c) => s + (c.inputTokens || 0), 0);
      const totalOutputTokens = checkerResult.callLogs.reduce(
        (s, c) => s + (c.outputTokens || 0),
        0,
      );
      const totalCallCostUsd = Number(
        checkerResult.callLogs.reduce((s, c) => s + (c.estimatedCostUsd || 0), 0).toFixed(6),
      );

      const checkerLogRecord = buildSanitizedWorkerLog(
        {
          ts: new Date(checkerCallEndMs).toISOString(),
          level: checkerResult.callLogs.some((c) => c.status !== 'OK') ? 'warn' : 'info',
          service: 'checker',
          event: 'checker_completed',
          traceId,
          requestId: traceId,
          jobId: job.id,
          submissionId: job.submissionId,
          labId: job.labId,
          durationMs: checkerTotalMs,
          metadata: {
            model: checkerResult.model,
            hardRuleCount,
            findings: checkerResult.results.length,
            calls: checkerResult.callLogs.length,
            inputTokens: totalInputTokens,
            outputTokens: totalOutputTokens,
            estimatedCostUsd: totalCallCostUsd,
            costCapExceeded,
          },
        },
        job.studentIdentifiers,
      ).record;

      const workerLogRecord = this.emitStructuredLog(
        {
          level: 'info',
          service: 'judge-worker',
          event: 'check_completed',
          traceId,
          requestId: traceId,
          jobId: job.id,
          submissionId: job.submissionId,
          labId: job.labId,
          durationMs: Math.max(0, storeEndMs - claimedMs),
          metadata: {
            workerId: this.workerId,
            findings: checkerResult.results.length,
            calls: checkerResult.callLogs.length,
            costCapExceeded,
            capReason,
            labCostUsd: Number((usage.labCostMicros / 1_000_000).toFixed(6)),
            totalCostUsd: Number((usage.totalCostMicros / 1_000_000).toFixed(6)),
          },
        },
        job.studentIdentifiers,
      );

      await this.persistObservabilityBestEffort(spans, [checkerLogRecord, workerLogRecord]);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const outcome = await this.jobStore.recordJobFailure(
        job.id,
        job.submissionId,
        message,
        this.retryBackoffSec,
        this.workerId,
      );
      const logRecord = this.emitStructuredLog(
        {
          level: 'error',
          event: 'check_failed',
          traceId,
          jobId: job.id,
          submissionId: job.submissionId,
          labId: job.labId,
          metadata: { workerId: this.workerId, outcome, error: message },
        },
        job.studentIdentifiers,
      );
      await this.persistObservabilityBestEffort(spans, [logRecord]);
    } finally {
      if (leaseTimer) {
        clearInterval(leaseTimer);
      }
    }
  }

  private triggerCycle(): void {
    if (!this.running) {
      return;
    }
    while (this.activeSlots.size < this.concurrency) {
      const slotIdx = this.slotCounter++;
      const preferStage: SubmissionJobStage =
        this.concurrency > 1 && slotIdx % 2 === 1 ? 'CHECK' : 'JUDGE';

      const slotPromise = (async () => {
        try {
          while (this.running) {
            const didWork = await this.processOnce(preferStage);
            if (!didWork) {
              break;
            }
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          this.emitStructuredLog({
            level: 'error',
            event: 'worker_loop_error',
            metadata: { workerId: this.workerId, error: message },
          });
        } finally {
          this.activeSlots.delete(slotIdx);
        }
      })();
      this.activeSlots.set(slotIdx, slotPromise);
    }
  }

  async start(): Promise<void> {
    if (this.running) {
      return;
    }
    this.running = true;
    this.draining = false;

    await this.jobStore.startListening(() => this.triggerCycle());

    // Immediately reclaim stale jobs on startup and process queued work
    try {
      const reclaimed = await this.jobStore.requeueStaleJobs(this.staleJobAfterSec);
      if (reclaimed > 0) {
        this.emitStructuredLog({
          level: 'warn',
          event: 'stale_jobs_reclaimed',
          metadata: { workerId: this.workerId, reclaimed, phase: 'startup' },
        });
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.emitStructuredLog({
        level: 'error',
        event: 'stale_job_sweep_error',
        metadata: { workerId: this.workerId, phase: 'startup', error: message },
      });
    }

    this.triggerCycle();

    this.pollTimer = setInterval(() => {
      this.triggerCycle();
    }, this.pollIntervalMs);

    this.staleTimer = setInterval(() => {
      void this.jobStore
        .requeueStaleJobs(this.staleJobAfterSec)
        .then((count) => {
          if (count > 0) {
            this.emitStructuredLog({
              level: 'warn',
              event: 'stale_jobs_reclaimed',
              metadata: { workerId: this.workerId, reclaimed: count, phase: 'periodic' },
            });
            this.triggerCycle();
          }
        })
        .catch((err) => {
          const message = err instanceof Error ? err.message : String(err);
          this.emitStructuredLog({
            level: 'error',
            event: 'stale_job_sweep_error',
            metadata: { workerId: this.workerId, phase: 'periodic', error: message },
          });
        });
    }, this.staleSweepIntervalMs);
  }

  async stop(): Promise<void> {
    if (!this.running && this.activeSlots.size === 0) {
      return;
    }
    this.running = false;
    this.draining = true;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.staleTimer) {
      clearInterval(this.staleTimer);
      this.staleTimer = null;
    }
    if (this.activeSlots.size > 0) {
      await Promise.allSettled([...this.activeSlots.values()]);
    }
  }
}
