import type { CheckerClient } from '../checker/checker-http.client';
import { toCheckerConstraints } from '../checker/checker-http.client';
import type { SandboxRunner } from '../sandbox/runner.interface';
import type { SubmissionJob, SubmissionJobStage } from '../types';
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
    this.logger = options.logger ?? ((msg) => console.log(`[judge-worker] ${msg}`));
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

  private startLeaseHeartbeat(jobId: string): NodeJS.Timeout | null {
    if (!this.jobStore.renewJobLease) {
      return null;
    }
    const renew = this.jobStore.renewJobLease.bind(this.jobStore);
    return setInterval(() => {
      void renew(jobId, this.workerId).catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        this.logger(`Lease renewal error job=${jobId}: ${message}`);
      });
    }, this.leaseRenewIntervalMs);
  }

  private async handleJudgeJob(job: SubmissionJob): Promise<void> {
    const leaseTimer = this.startLeaseHeartbeat(job.id);
    try {
      const execResult = await this.sandboxRunner.evaluate(job);
      await this.jobStore.recordJudgeResult({
        submissionId: job.submissionId,
        workerId: this.workerId,
        overallVerdict: execResult.overallVerdict,
        compileOutput: execResult.compileOutput,
        testResults: execResult.testResults,
        maxTimeMs: execResult.maxTimeMs,
        maxMemoryKb: execResult.maxMemoryKb,
        judgedAt: new Date().toISOString(),
      });
      this.logger(
        `Judged submission=${job.submissionId} verdict=${execResult.overallVerdict} tests=${execResult.testResults.length}`,
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const outcome = await this.jobStore.recordJobFailure(
        job.id,
        job.submissionId,
        message,
        this.retryBackoffSec,
        this.workerId,
      );
      this.logger(
        `Judge failure job=${job.id} submission=${job.submissionId} outcome=${outcome} error=${message}`,
      );
    } finally {
      if (leaseTimer) {
        clearInterval(leaseTimer);
      }
    }
  }

  private async handleCheckJob(job: SubmissionJob): Promise<void> {
    const leaseTimer = this.startLeaseHeartbeat(job.id);
    try {
      const constraints = toCheckerConstraints(job.constraints ?? []);
      if (constraints.length === 0) {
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
        this.logger(`Checked submission=${job.submissionId} findings=0 (no constraints)`);
        return;
      }

      const usage = this.jobStore.getLlmUsageSummary
        ? await this.jobStore.getLlmUsageSummary(job.labId)
        : {
            labCalls: await this.jobStore.countLabModelCalls(job.labId),
            labCostMicros: 0,
            totalCostMicros: 0,
          };
      const maxLabCostMicros = Math.round(this.maxLlmCostUsdPerLab * 1_000_000);
      const maxTotalCostMicros = Math.round(this.maxLlmCostUsdTotal * 1_000_000);
      const capReason =
        usage.labCalls >= this.maxLlmCallsPerLab
          ? 'calls_per_lab'
          : usage.labCostMicros >= maxLabCostMicros
            ? 'usd_per_lab'
            : usage.totalCostMicros >= maxTotalCostMicros
              ? 'usd_total'
              : null;
      const costCapExceeded = capReason !== null;
      const traceId = `job:${job.id}:sub:${job.submissionId}`;
      const checkerResult = await this.checkerClient.check({
        submissionId: job.submissionId,
        statement: job.statement ?? '',
        sourceCode: job.code,
        constraints,
        studentIdentifiers: job.studentIdentifiers ?? [job.studentId],
        costCapExceeded,
        requestId: traceId,
      });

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
      this.logger(
        JSON.stringify({
          ts: new Date().toISOString(),
          service: 'judge-worker',
          event: 'check_completed',
          requestId: traceId,
          jobId: job.id,
          submissionId: job.submissionId,
          labId: job.labId,
          findings: checkerResult.results.length,
          calls: checkerResult.callLogs.length,
          costCapExceeded,
          capReason,
          labCostUsd: Number((usage.labCostMicros / 1_000_000).toFixed(6)),
          totalCostUsd: Number((usage.totalCostMicros / 1_000_000).toFixed(6)),
        }),
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const outcome = await this.jobStore.recordJobFailure(
        job.id,
        job.submissionId,
        message,
        this.retryBackoffSec,
        this.workerId,
      );
      this.logger(
        `Check failure job=${job.id} submission=${job.submissionId} outcome=${outcome} error=${message}`,
      );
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
          this.logger(`Worker loop error: ${message}`);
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
        this.logger(`Reclaimed ${reclaimed} stale job(s) on startup.`);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger(`Startup stale-job sweep error: ${message}`);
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
            this.logger(`Reclaimed ${count} stale job(s).`);
            this.triggerCycle();
          }
        })
        .catch((err) => {
          const message = err instanceof Error ? err.message : String(err);
          this.logger(`Stale-job sweep error: ${message}`);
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
