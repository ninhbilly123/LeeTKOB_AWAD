import { HttpStatus, Injectable, Optional } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AuthStore } from '../auth/auth.store';
import { problemException } from '../common/http-problems';
import { compareDescTimestampId, isAfterDescKeyset, KeysetCursor } from '../common/pagination';
import {
  AtomicCreateSubmissionParams,
  PostgresPersistence,
  buildSubmissionJob,
} from '../persistence/postgres.store';
import { LabsStore } from '../labs/labs.store';
import { ClassesStore } from '../classes/classes.store';
import {
  type AdminObservabilitySnapshot,
  type LabUsageMetricItem,
  type RecordSloAlertEventInput,
  type SloAlertEventRecord,
  buildTaReviewMetrics,
  buildUnsureMetrics,
  computeAverage,
  computeLabCapStatus,
  computePercentile,
  resolveLlmBudgetLimits,
  resolveSloWindowSec,
} from '../observability/observability.types';
import { getHttpMetricsSnapshot } from '../observability/http-metrics.tracker';
import {
  type ObservabilityLogEntry,
  type ObservabilityLogQuery,
  type RecordObservabilityLogInput,
  type RecordTraceSpanInput,
  type SubmissionTraceSpanRecord,
  type SubmissionTraceView,
  normalizeObservabilityLogEntry,
  normalizeTraceSpanRecord,
  sanitizeObservabilityMetadata,
} from '../observability/log-redactor';
import { computeSeededPassSampleUpdates, generateLabSampleSeed } from './pass-sampling';
import {
  CheckerCompletionInput,
  ConstraintFindingRecord,
  CreateGradeAppealInput,
  GradeAppealRecord,
  GradeAppealStatus,
  IdempotencyRecord,
  JudgeCompletionInput,
  JudgeVerdict,
  ManualScoreResult,
  ModelCallLogInput,
  ModelCallStatus,
  ResolveGradeAppealInput,
  SetManualScoreInput,
  StudentScoreAdjustmentItem,
  Submission,
  SubmissionJob,
  SubmissionJobStage,
  SubmissionResponse,
  SubmissionTestResult,
  TaFindingReviewInput,
  TaReviewQueueEntry,
} from './submissions.types';

export interface InMemoryAuditLogEntry {
  id: string;
  labId: string;
  submissionId: string | null;
  actorId: string;
  action:
    | 'TA_REVIEW_FINDING'
    | 'SET_MANUAL_SCORE'
    | 'PUBLISH_LAB_GRADES'
    | 'SUBMIT_GRADE_APPEAL'
    | 'RESOLVE_GRADE_APPEAL';
  beforeState: Record<string, unknown> | null;
  afterState: Record<string, unknown> | null;
  reason: string | null;
  createdAt: string;
}

/** Dual-mode submission & worker outbox store: PostgreSQL when enabled, in-memory for offline tests. */
@Injectable()
export class SubmissionStore {
  private readonly submissions = new Map<string, Submission>();
  private readonly testResults = new Map<string, SubmissionTestResult[]>();
  private readonly findings = new Map<string, ConstraintFindingRecord[]>();
  private readonly appeals = new Map<string, GradeAppealRecord>();
  private readonly jobs = new Map<string, SubmissionJob>();
  private readonly modelCallLogs = new Map<
    string,
    Array<ModelCallLogInput & { labId: string; submissionId: string; createdAt: string }>
  >();
  private readonly idempotencyRecords = new Map<string, IdempotencyRecord<unknown>>();
  private readonly auditLogs: InMemoryAuditLogEntry[] = [];
  private readonly observabilityLogs: ObservabilityLogEntry[] = [];
  private readonly traceSpans: SubmissionTraceSpanRecord[] = [];
  private readonly sloAlertEvents: SloAlertEventRecord[] = [];
  private readonly localUpdateListeners = new Set<(submissionId: string) => void>();
  private readonly labSampleSeeds = new Map<string, string>();
  private overrideSampleSeed?: string;

  constructor(
    private readonly labsStore: LabsStore,
    @Optional() private readonly postgres?: PostgresPersistence,
    @Optional() private readonly authStore?: AuthStore,
  ) {}

  private get usePostgres(): boolean {
    return Boolean(this.postgres?.isEnabled());
  }

  subscribeLocalSubmissionUpdates(listener: (submissionId: string) => void): () => void {
    this.localUpdateListeners.add(listener);
    return () => {
      this.localUpdateListeners.delete(listener);
    };
  }

  private emitLocalSubmissionUpdate(submissionId: string): void {
    for (const listener of this.localUpdateListeners) {
      listener(submissionId);
    }
  }

  resetSubmissions(): void {
    this.submissions.clear();
    this.testResults.clear();
    this.findings.clear();
    this.appeals.clear();
    this.jobs.clear();
    this.modelCallLogs.clear();
    this.idempotencyRecords.clear();
    this.auditLogs.length = 0;
    this.observabilityLogs.length = 0;
    this.traceSpans.length = 0;
    this.sloAlertEvents.length = 0;
    this.labSampleSeeds.clear();
    this.overrideSampleSeed = undefined;
  }

  private getOrCreateLabSampleSeed(labId: string): string {
    const existing = this.labSampleSeeds.get(labId);
    if (existing) {
      return existing;
    }
    const created = generateLabSampleSeed();
    this.labSampleSeeds.set(labId, created);
    return created;
  }

  /**
   * Configures a deterministic sample seed for 10% pass sampling tests (PA#4 Criterion 4).
   * Pass `undefined` to restore per-lab server-generated random seeds.
   */
  setPassSamplingSeed(seed?: number | string): void {
    this.overrideSampleSeed = seed === undefined ? undefined : String(seed);
  }

  async setLabSampleSeedAsync(labId: string, sampleSeed: string): Promise<void> {
    if (this.usePostgres) {
      await this.postgres!.setLabSampleSeed(labId, sampleSeed);
      return;
    }
    this.labSampleSeeds.set(labId, sampleSeed);
  }

  getAuditLogs(): InMemoryAuditLogEntry[] {
    return this.auditLogs.map((entry) => ({ ...entry }));
  }

  // --- Submissions ---

  saveSubmission(submission: Submission): void {
    this.submissions.set(submission.id, submission);
  }

  seedFindingsForTest(submissionId: string, records: ConstraintFindingRecord[]): void {
    this.findings.set(submissionId, records);
  }

  getSubmission(id: string): Submission | undefined {
    return this.submissions.get(id);
  }

  async getSubmissionAsync(id: string): Promise<Submission | undefined> {
    if (this.usePostgres) {
      return this.postgres!.getSubmission(id);
    }
    return this.getSubmission(id);
  }

  getAllSubmissions(): Submission[] {
    return [...this.submissions.values()];
  }

  async listStudentSubmissionsAsync(labId: string, studentId: string): Promise<Submission[]> {
    if (this.usePostgres) {
      return this.postgres!.listStudentSubmissions(labId, studentId);
    }
    return [...this.submissions.values()]
      .filter((s) => s.labId === labId && s.studentId === studentId)
      .sort((a, b) => compareDescTimestampId(a.submittedAt, a.id, b.submittedAt, b.id));
  }

  async listLabSubmissionsAsync(labId: string): Promise<Submission[]> {
    if (this.usePostgres) {
      return this.postgres!.listLabSubmissions(labId);
    }
    return [...this.submissions.values()]
      .filter((s) => s.labId === labId)
      .sort((a, b) => compareDescTimestampId(a.submittedAt, a.id, b.submittedAt, b.id));
  }

  /** Keyset-paginated submissions lookup returning up to limit + 1 records. */
  async listSubmissionsPageAsync(
    labId: string,
    studentId: string | null,
    cursor: KeysetCursor | null,
    limit: number,
  ): Promise<Submission[]> {
    if (this.usePostgres) {
      return this.postgres!.listSubmissionsPage(labId, studentId, cursor, limit);
    }
    const all = studentId
      ? await this.listStudentSubmissionsAsync(labId, studentId)
      : await this.listLabSubmissionsAsync(labId);
    const filtered = cursor
      ? all.filter((s) => isAfterDescKeyset(s.submittedAt, s.id, cursor))
      : all;
    return filtered.slice(0, limit + 1);
  }

  async getSubmissionFindingsAsync(submissionId: string): Promise<ConstraintFindingRecord[]> {
    if (this.usePostgres) {
      return this.postgres!.getSubmissionFindings(submissionId);
    }
    return [...(this.findings.get(submissionId) ?? [])]
      .map((f) => ({ ...f }))
      .sort((a, b) => a.constraintCode.localeCompare(b.constraintCode));
  }

  async publishLabAtomicAsync(
    labId: string,
    actorId: string,
    nowMs: number = Date.now(),
  ): Promise<string> {
    if (this.usePostgres) {
      return this.postgres!.publishLabAtomic(labId, actorId, nowMs);
    }
    const lab = this.labsStore.getLab(labId);
    if (!lab) {
      throw problemException(HttpStatus.NOT_FOUND, `The requested lab '${labId}' does not exist.`);
    }
    if (lab.isPublished && lab.publishedAt) {
      return lab.publishedAt;
    }
    if (nowMs < Date.parse(lab.deadline)) {
      throw problemException(
        HttpStatus.CONFLICT,
        'Cannot publish grades before the lab deadline has passed (FAQ-12).',
      );
    }

    const countingSubs = [...this.submissions.values()].filter(
      (s) => s.labId === labId && Boolean(s.isCounting),
    );
    const unjudgedCount = countingSubs.filter((s) => s.status !== 'COMPLETED').length;
    if (unjudgedCount > 0) {
      throw problemException(
        HttpStatus.CONFLICT,
        `Cannot publish grades while ${unjudgedCount} counted submission(s) have not finished judging (FAQ-03, FAQ-12).`,
      );
    }

    const uncheckedAcCount = countingSubs.filter(
      (s) => s.overallVerdict === 'AC' && s.checkerStatus !== 'COMPLETED',
    ).length;
    if (uncheckedAcCount > 0) {
      throw problemException(
        HttpStatus.CONFLICT,
        `Cannot publish grades while ${uncheckedAcCount} counted AC submission(s) have not finished constraint checking.`,
      );
    }

    // Ensure FAQ-10 10% pass sampling is balanced across counting AC submissions before publish
    this.rebalanceLabPassSampleInMemory(labId);

    let pendingCount = 0;
    for (const sub of countingSubs) {
      const subFindings = this.findings.get(sub.id) ?? [];
      pendingCount += subFindings.filter((f) => f.reviewStatus === 'PENDING_REVIEW').length;
    }
    if (pendingCount > 0) {
      throw problemException(
        HttpStatus.CONFLICT,
        `Cannot publish grades while ${pendingCount} review item(s) remain PENDING_REVIEW (FAQ-12).`,
      );
    }

    const reviewerSet = new Set<string>();
    const modelSet = new Set<string>();
    const promptVersionSet = new Set<string>();
    for (const sub of countingSubs) {
      if (sub.checkerModel && sub.checkerModel.trim().length > 0) {
        modelSet.add(sub.checkerModel.trim());
      }
      if (sub.promptVersion && sub.promptVersion.trim().length > 0) {
        promptVersionSet.add(sub.promptVersion.trim());
      }
      for (const f of this.findings.get(sub.id) ?? []) {
        if (f.reviewedBy && f.reviewedBy.trim().length > 0) {
          reviewerSet.add(f.reviewedBy.trim());
        }
      }
    }

    const publishedAt = new Date(nowMs).toISOString();
    this.labsStore.saveLab({
      ...lab,
      isPublished: true,
      publishedAt,
    });
    this.auditLogs.push({
      id: `aud_${randomUUID()}`,
      labId,
      submissionId: null,
      actorId,
      action: 'PUBLISH_LAB_GRADES',
      beforeState: { isPublished: false, publishedAt: null },
      afterState: {
        isPublished: true,
        publishedAt,
        publishedBy: actorId,
        reviewers: [...reviewerSet].sort(),
        models: [...modelSet].sort(),
        promptVersions: [...promptVersionSet].sort(),
      },
      reason: null,
      createdAt: publishedAt,
    });
    return publishedAt;
  }

  async getSubmissionTestResultsAsync(submissionId: string): Promise<SubmissionTestResult[]> {
    if (this.usePostgres) {
      return this.postgres!.getSubmissionTestResults(submissionId);
    }
    return [...(this.testResults.get(submissionId) ?? [])].sort((a, b) => a.ordinal - b.ordinal);
  }

  // --- Jobs (Worker Outbox for Task N1) ---

  getJobsForSubmission(submissionId: string): SubmissionJob[] {
    return [...this.jobs.values()].filter((job) => job.submissionId === submissionId);
  }

  async getJobsForSubmissionAsync(submissionId: string): Promise<SubmissionJob[]> {
    if (this.usePostgres) {
      return this.postgres!.getJobsForSubmission(submissionId);
    }
    return this.getJobsForSubmission(submissionId);
  }

  getAllJobs(): SubmissionJob[] {
    return [...this.jobs.values()];
  }

  async claimNextJobAsync(
    workerId: string,
    stage: SubmissionJobStage = 'JUDGE',
  ): Promise<SubmissionJob | null> {
    if (this.usePostgres) {
      return this.postgres!.claimNextJob(workerId, stage);
    }
    const candidate = [...this.jobs.values()]
      .filter((j) => (j.stage ?? 'JUDGE') === stage && j.status === 'PENDING')
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
    if (!candidate) {
      return null;
    }
    candidate.status = 'PROCESSING';
    candidate.attempts = (candidate.attempts ?? 0) + 1;
    const sub = this.submissions.get(candidate.submissionId);
    if (stage === 'JUDGE' && sub && sub.status === 'QUEUED') {
      sub.status = 'JUDGING';
      this.emitLocalSubmissionUpdate(sub.id);
    }
    return { ...candidate };
  }

  async recordJobFailureAsync(
    jobId: string,
    submissionId: string,
    errorMessage: string,
    backoffSeconds = 5,
  ): Promise<'RETRYING' | 'FAILED'> {
    if (this.usePostgres) {
      return this.postgres!.recordJobFailure(jobId, submissionId, errorMessage, backoffSeconds);
    }
    const job = this.jobs.get(jobId);
    if (!job) {
      return 'FAILED';
    }
    job.lastError = errorMessage;
    if ((job.attempts ?? 1) >= 3) {
      job.status = 'FAILED';
      const sub = this.submissions.get(submissionId);
      if (sub && sub.status !== 'COMPLETED') {
        sub.status = 'JUDGE_ERROR';
        this.emitLocalSubmissionUpdate(sub.id);
      }
      return 'FAILED';
    }
    job.status = 'PENDING';
    return 'RETRYING';
  }

  rebalanceLabPassSampleInMemory(labId: string): void {
    const countingSubs = [...this.submissions.values()].filter(
      (s) => s.labId === labId && s.isCounting && s.overallVerdict === 'AC',
    );
    const allPassFindings = countingSubs.flatMap((s) =>
      (this.findings.get(s.id) ?? []).filter((f) => f.verdict === 'pass'),
    );
    const sampleSeed = this.overrideSampleSeed ?? this.getOrCreateLabSampleSeed(labId);
    const updates = computeSeededPassSampleUpdates(allPassFindings, sampleSeed);
    if (updates.length === 0) {
      return;
    }
    const byId = new Map(allPassFindings.map((f) => [f.id, f]));
    for (const upd of updates) {
      const finding = byId.get(upd.id);
      if (finding) {
        finding.isSampledPass = upd.isSampledPass;
        finding.reviewStatus = upd.reviewStatus;
      }
    }
  }

  async recordJudgeResultAsync(input: JudgeCompletionInput): Promise<void> {
    if (this.usePostgres) {
      await this.postgres!.recordJudgeResult(input);
      return;
    }
    const sub = this.submissions.get(input.submissionId);
    if (sub) {
      sub.status = 'COMPLETED';
      sub.overallVerdict = input.overallVerdict;
      sub.compileOutput = input.compileOutput;
      sub.passedTests = input.testResults.filter((t) => t.verdict === 'AC').length;
      sub.totalTests = input.testResults.length;
      sub.maxTimeMs = input.maxTimeMs;
      sub.maxMemoryKb = input.maxMemoryKb;
      sub.judgedAt = input.judgedAt;
      sub.checkerStatus = input.overallVerdict === 'AC' ? 'PENDING' : 'NOT_APPLICABLE';
    }
    // Idempotent overwrite by ordinal (N1 redelivery invariant)
    const dedup = new Map<number, SubmissionTestResult>();
    for (const tr of input.testResults) {
      dedup.set(tr.ordinal, { ...tr });
    }
    this.testResults.set(
      input.submissionId,
      [...dedup.values()].sort((a, b) => a.ordinal - b.ordinal),
    );
    const job = [...this.jobs.values()].find((j) => j.submissionId === input.submissionId);
    if (job) {
      if (input.overallVerdict === 'AC') {
        job.stage = 'CHECK';
        job.status = 'PENDING';
      } else {
        job.status = 'DONE';
      }
    }
    if (sub && input.overallVerdict !== 'AC') {
      this.rebalanceLabPassSampleInMemory(sub.labId);
    }
    this.emitLocalSubmissionUpdate(input.submissionId);
  }

  async recordCheckerResultAsync(input: CheckerCompletionInput): Promise<void> {
    if (this.usePostgres) {
      await this.postgres!.recordCheckerResult(input);
      return;
    }
    const findingCreatedAt = input.checkedAt ?? new Date().toISOString();
    const records: ConstraintFindingRecord[] = input.findings.map((f) => {
      const isQueued =
        f.verdict === 'violation' || f.verdict === 'unsure' || Boolean(f.isSampledPass);
      return {
        id: `fnd_${input.submissionId}_${f.constraintCode}`,
        submissionId: input.submissionId,
        labId: input.labId,
        constraintId: `con_${input.labId}_${f.constraintCode}`,
        constraintCode: f.constraintCode,
        source: f.source,
        verdict: f.verdict,
        unsureReason: f.unsureReason,
        evidence: f.evidence.map((e) => ({ ...e })),
        reason: f.reason,
        isSampledPass: Boolean(f.isSampledPass),
        reviewStatus: isQueued ? 'PENDING_REVIEW' : 'NOT_QUEUED',
        taDecision: null,
        taDeduction: null,
        taEvidence: null,
        taReason: null,
        reviewedBy: null,
        reviewedAt: null,
        createdAt: findingCreatedAt,
      };
    });
    this.findings.set(input.submissionId, records);

    const callTimestamp = input.checkedAt ?? new Date().toISOString();
    const storedLogs = (input.callLogs ?? []).map((log, idx) => ({
      ...log,
      callOrdinal: log.callOrdinal ?? idx + 1,
      labId: input.labId,
      submissionId: input.submissionId,
      createdAt: callTimestamp,
    }));
    this.modelCallLogs.set(input.submissionId, storedLogs);

    const sub = this.submissions.get(input.submissionId);
    if (sub) {
      const firstCall = input.callLogs?.[0];
      sub.checkerStatus = 'COMPLETED';
      sub.checkerModel = input.model ?? firstCall?.model ?? null;
      sub.promptVersion = input.promptVersion ?? firstCall?.promptVersion ?? null;
      sub.checkedAt = input.checkedAt ?? new Date().toISOString();
    }
    this.rebalanceLabPassSampleInMemory(input.labId);

    const job = [...this.jobs.values()].find((j) => j.submissionId === input.submissionId);
    if (job) {
      job.status = 'DONE';
    }
  }

  async listLabReviewQueueAsync(
    labId: string,
    scope: 'counted' | 'all' = 'counted',
  ): Promise<TaReviewQueueEntry[]> {
    if (this.usePostgres) {
      return this.postgres!.listLabReviewQueue(labId, scope);
    }
    return [...this.submissions.values()]
      .filter((s) => s.labId === labId && s.overallVerdict === 'AC')
      .filter((s) => (scope === 'counted' ? Boolean(s.isCounting) : true))
      .sort((a, b) => compareDescTimestampId(a.submittedAt, a.id, b.submittedAt, b.id))
      .map((sub) => ({
        submission: { ...sub },
        findings: (this.findings.get(sub.id) ?? [])
          .map((f) => ({ ...f }))
          .sort((a, b) =>
            a.constraintCode < b.constraintCode ? -1 : a.constraintCode > b.constraintCode ? 1 : 0,
          ),
      }));
  }

  async reviewConstraintFindingAsync(
    input: TaFindingReviewInput,
  ): Promise<ConstraintFindingRecord> {
    if (this.usePostgres) {
      return this.postgres!.reviewConstraintFinding(input);
    }
    if (input.decision === 'VIOLATION' && (!input.evidence || input.evidence.length === 0)) {
      throw problemException(
        HttpStatus.BAD_REQUEST,
        'Selecting VIOLATION requires at least one evidence line (FAQ-09).',
      );
    }
    const list = this.findings.get(input.submissionId) ?? [];
    const target = list.find((f) => f.id === input.findingId);
    if (!target) {
      throw problemException(
        HttpStatus.NOT_FOUND,
        `Constraint finding '${input.findingId}' was not found.`,
      );
    }
    const beforeState = {
      reviewStatus: target.reviewStatus,
      taDecision: target.taDecision,
      taDeduction: target.taDeduction,
      taReason: target.taReason,
    };
    const reviewedAt = new Date().toISOString();
    target.reviewStatus = input.decision === 'VIOLATION' ? 'APPROVED_VIOLATION' : 'DISMISSED_PASS';
    target.taDecision = input.decision;
    target.taDeduction = input.decision === 'VIOLATION' ? input.deduction : 0;
    target.taEvidence = input.evidence ? input.evidence.map((e) => ({ ...e })) : null;
    target.taReason = input.reason ?? null;
    target.reviewedBy = input.actorId;
    target.reviewedAt = reviewedAt;

    const reviewedSub = this.submissions.get(input.submissionId);
    const isPostPublish = Boolean(this.labsStore.getLab(input.labId)?.isPublished);
    this.auditLogs.push({
      id: `aud_${randomUUID()}`,
      labId: input.labId,
      submissionId: input.submissionId,
      actorId: input.actorId,
      action: 'TA_REVIEW_FINDING',
      beforeState,
      afterState: {
        findingId: target.id,
        constraintCode: target.constraintCode,
        reviewStatus: target.reviewStatus,
        decision: target.taDecision,
        deduction: target.taDeduction,
        isPostPublish,
        reviewedBy: input.actorId,
        reviewedAt,
        checkerModel: reviewedSub?.checkerModel ?? null,
        promptVersion: reviewedSub?.promptVersion ?? null,
      },
      reason: target.taReason,
      createdAt: reviewedAt,
    });

    return { ...target };
  }

  async setSubmissionManualScoreAtomicAsync(
    input: SetManualScoreInput,
  ): Promise<ManualScoreResult> {
    if (this.usePostgres) {
      return this.postgres!.setSubmissionManualScoreAtomic(input);
    }
    const sub = this.submissions.get(input.submissionId);
    if (!sub || sub.labId !== input.labId) {
      throw problemException(
        HttpStatus.NOT_FOUND,
        `Submission '${input.submissionId}' was not found in lab '${input.labId}'.`,
      );
    }
    const lab = this.labsStore.getLab(input.labId);
    const isPostPublish = Boolean(lab?.isPublished);
    const constraintByCode = new Map((lab?.constraints ?? []).map((c) => [c.code ?? c.id, c]));
    const findings = this.findings.get(sub.id) ?? [];
    const seenCodes = new Set<string>();
    let totalDeduction = 0;
    for (const f of findings) {
      if (f.reviewStatus !== 'APPROVED_VIOLATION' || f.taDecision !== 'VIOLATION') continue;
      if (seenCodes.has(f.constraintCode)) continue;
      seenCodes.add(f.constraintCode);
      totalDeduction += f.taDeduction ?? constraintByCode.get(f.constraintCode)?.deduction ?? 0;
    }
    const formulaScore =
      sub.overallVerdict === 'AC' ? Math.max(0, Math.round((10 - totalDeduction) * 100) / 100) : 0;

    const previousManualScore = sub.manualScore ?? null;
    const previousManualReason = sub.manualScoreReason ?? null;
    const previousFinalScore = previousManualScore !== null ? previousManualScore : formulaScore;

    const trimmedReason = input.reason.trim();
    const nowIso = new Date().toISOString();

    if (input.score !== null) {
      const normalizedScore = Math.round(input.score * 100) / 100;
      sub.manualScore = normalizedScore;
      sub.manualScoreReason = trimmedReason;
      sub.manualScoredBy = input.actorId;
      sub.manualScoredAt = nowIso;
    } else {
      sub.manualScore = null;
      sub.manualScoreReason = null;
      sub.manualScoredBy = null;
      sub.manualScoredAt = null;
    }

    const newFinalScore = sub.manualScore !== null ? sub.manualScore : formulaScore;

    this.auditLogs.push({
      id: `aud_${randomUUID()}`,
      labId: input.labId,
      submissionId: sub.id,
      actorId: input.actorId,
      action: 'SET_MANUAL_SCORE',
      beforeState: {
        manualScore: previousManualScore,
        manualScoreReason: previousManualReason,
        finalScore: previousFinalScore,
      },
      afterState: {
        manualScore: sub.manualScore,
        manualScoreReason: sub.manualScoreReason,
        finalScore: newFinalScore,
        manualScoredBy: sub.manualScoredBy,
        manualScoredAt: sub.manualScoredAt,
        isPostPublish,
      },
      reason: trimmedReason,
      createdAt: nowIso,
    });

    return {
      submissionId: sub.id,
      labId: sub.labId,
      manualScore: sub.manualScore ?? null,
      manualScoreReason: sub.manualScoreReason ?? null,
      manualScoredBy: sub.manualScoredBy ?? null,
      manualScoredAt: sub.manualScoredAt ?? null,
      finalScore: newFinalScore,
    };
  }

  async listPostPublishScoreAdjustmentsAsync(
    submissionId: string,
    publishedAt: string,
  ): Promise<StudentScoreAdjustmentItem[]> {
    if (this.usePostgres) {
      return this.postgres!.listPostPublishScoreAdjustments(submissionId, publishedAt);
    }
    const publishedMs = Date.parse(publishedAt);
    return this.auditLogs
      .filter((entry) => {
        if (entry.submissionId !== submissionId) return false;
        if (entry.action !== 'SET_MANUAL_SCORE' && entry.action !== 'TA_REVIEW_FINDING') {
          return false;
        }
        if (!entry.reason || entry.reason.trim().length === 0) return false;
        const flag = entry.afterState?.isPostPublish;
        if (flag === true) return true;
        if (flag === false) return false;
        return Date.parse(entry.createdAt) >= publishedMs;
      })
      .sort((a, b) => compareDescTimestampId(a.createdAt, a.id, b.createdAt, b.id))
      .map<StudentScoreAdjustmentItem>((entry) => {
        if (entry.action === 'SET_MANUAL_SCORE') {
          return {
            id: entry.id,
            type: 'MANUAL_SCORE',
            constraintCode: null,
            previousScore:
              typeof entry.beforeState?.finalScore === 'number'
                ? entry.beforeState.finalScore
                : null,
            newScore:
              typeof entry.afterState?.finalScore === 'number' ? entry.afterState.finalScore : null,
            decision: null,
            deduction: null,
            reason: entry.reason!,
            adjustedAt: entry.createdAt,
          };
        }
        return {
          id: entry.id,
          type: 'FINDING_UPDATE',
          constraintCode:
            typeof entry.afterState?.constraintCode === 'string'
              ? entry.afterState.constraintCode
              : null,
          previousScore: null,
          newScore: null,
          decision:
            entry.afterState?.decision === 'PASS' || entry.afterState?.decision === 'VIOLATION'
              ? entry.afterState.decision
              : null,
          deduction:
            typeof entry.afterState?.deduction === 'number' ? entry.afterState.deduction : null,
          reason: entry.reason!,
          adjustedAt: entry.createdAt,
        };
      });
  }

  async bulkApproveHardRuleViolationsAsync(
    labId: string,
    actorId: string,
    constraintCode?: string,
    reason?: string | null,
  ): Promise<{ labId: string; approvedCount: number; findingIds: string[] }> {
    if (this.usePostgres) {
      return this.postgres!.bulkApproveHardRuleViolations(labId, actorId, constraintCode, reason);
    }
    const lab = this.labsStore.getLab(labId);
    const constraintByCode = new Map((lab?.constraints ?? []).map((c) => [c.code ?? c.id, c]));
    const filterCode = constraintCode?.trim() || null;
    const reviewedAt = new Date().toISOString();
    const findingIds: string[] = [];

    for (const sub of this.submissions.values()) {
      if (sub.labId !== labId || !sub.isCounting || sub.overallVerdict !== 'AC') {
        continue;
      }
      const list = this.findings.get(sub.id) ?? [];
      for (const f of list) {
        if (
          f.source !== 'HARD_RULE' ||
          f.verdict !== 'violation' ||
          f.reviewStatus !== 'PENDING_REVIEW' ||
          f.evidence.length === 0
        ) {
          continue;
        }
        if (filterCode && f.constraintCode !== filterCode) {
          continue;
        }
        const beforeState = {
          reviewStatus: f.reviewStatus,
          taDecision: f.taDecision,
          taDeduction: f.taDeduction,
          taReason: f.taReason,
        };
        const configuredDeduction = constraintByCode.get(f.constraintCode)?.deduction ?? 0;
        const effectiveReason =
          reason && reason.trim().length > 0
            ? reason.trim()
            : (f.reason ?? 'Bulk-approved HARD_RULE AST violation (Proposal §2.5).');

        f.reviewStatus = 'APPROVED_VIOLATION';
        f.taDecision = 'VIOLATION';
        f.taDeduction = configuredDeduction;
        f.taEvidence = f.evidence.map((e) => ({ ...e }));
        f.taReason = effectiveReason;
        f.reviewedBy = actorId;
        f.reviewedAt = reviewedAt;

        this.auditLogs.push({
          id: `aud_${randomUUID()}`,
          labId,
          submissionId: sub.id,
          actorId,
          action: 'TA_REVIEW_FINDING',
          beforeState,
          afterState: {
            findingId: f.id,
            constraintCode: f.constraintCode,
            reviewStatus: f.reviewStatus,
            decision: f.taDecision,
            deduction: f.taDeduction,
            bulkHardRule: true,
            isPostPublish: Boolean(lab?.isPublished),
            reviewedBy: actorId,
            reviewedAt,
            checkerModel: sub.checkerModel ?? null,
            promptVersion: sub.promptVersion ?? null,
          },
          reason: effectiveReason,
          createdAt: reviewedAt,
        });
        findingIds.push(f.id);
      }
    }

    return { labId, approvedCount: findingIds.length, findingIds };
  }

  // --- Grade Appeals (FAQ-13, FAQ-14) ---

  async createGradeAppealAsync(input: CreateGradeAppealInput): Promise<GradeAppealRecord> {
    if (this.usePostgres) {
      return this.postgres!.createGradeAppeal(input);
    }
    const appealWindowMs = 7 * 24 * 60 * 60 * 1000;
    const nowMs = input.nowMs ?? Date.now();
    const lab = this.labsStore.getLab(input.labId);
    if (!lab) {
      throw problemException(
        HttpStatus.NOT_FOUND,
        `The requested lab '${input.labId}' does not exist.`,
      );
    }
    if (!lab.isPublished || !lab.publishedAt) {
      throw problemException(
        HttpStatus.CONFLICT,
        'Appeals can only be submitted after lab grades are published (FAQ-13).',
        'lab-not-published',
      );
    }
    if (nowMs > Date.parse(lab.publishedAt) + appealWindowMs) {
      throw problemException(
        HttpStatus.CONFLICT,
        'The 7-day appeal window for this lab has expired (FAQ-13).',
        'appeal-window-expired',
      );
    }

    const sub = this.submissions.get(input.submissionId);
    if (!sub || sub.labId !== input.labId) {
      throw problemException(
        HttpStatus.NOT_FOUND,
        `Submission '${input.submissionId}' was not found in lab '${input.labId}'.`,
      );
    }
    if (sub.studentId !== input.studentId) {
      throw problemException(
        HttpStatus.FORBIDDEN,
        'Students may only appeal deductions on their own submissions.',
      );
    }
    if (!sub.isCounting || sub.overallVerdict !== 'AC' || sub.manualScore != null) {
      throw problemException(
        HttpStatus.CONFLICT,
        'Only constraint deductions on counted AC submissions without manual scores can be appealed (FAQ-13).',
        'appeal-not-eligible',
      );
    }

    const finding = (this.findings.get(input.submissionId) ?? []).find(
      (f) => f.id === input.findingId,
    );
    if (!finding) {
      throw problemException(
        HttpStatus.NOT_FOUND,
        `Constraint finding '${input.findingId}' was not found for submission '${input.submissionId}'.`,
      );
    }
    if (finding.reviewStatus !== 'APPROVED_VIOLATION' || finding.taDecision !== 'VIOLATION') {
      throw problemException(
        HttpStatus.CONFLICT,
        'Only confirmed constraint deductions can be appealed (FAQ-13).',
        'finding-not-deducted',
      );
    }

    const duplicate = [...this.appeals.values()].find((a) => a.findingId === input.findingId);
    if (duplicate) {
      throw problemException(
        HttpStatus.CONFLICT,
        'An appeal has already been submitted for this deduction and cannot be reopened (FAQ-14).',
        'appeal-already-exists',
      );
    }

    const createdAt = new Date(nowMs).toISOString();
    const record: GradeAppealRecord = {
      id: `apl_${randomUUID()}`,
      labId: input.labId,
      submissionId: input.submissionId,
      findingId: input.findingId,
      studentId: input.studentId,
      studentReason: input.reason.trim(),
      status: 'PENDING',
      taDecisionReason: null,
      resolvedBy: null,
      createdAt,
      resolvedAt: null,
    };
    this.appeals.set(record.id, record);
    this.auditLogs.push({
      id: `aud_${randomUUID()}`,
      labId: input.labId,
      submissionId: input.submissionId,
      actorId: input.studentId,
      action: 'SUBMIT_GRADE_APPEAL',
      beforeState: null,
      afterState: {
        appealId: record.id,
        findingId: record.findingId,
        status: 'PENDING',
        createdAt,
      },
      reason: record.studentReason,
      createdAt,
    });
    return { ...record };
  }

  async listGradeAppealsForSubmissionAsync(submissionId: string): Promise<GradeAppealRecord[]> {
    if (this.usePostgres) {
      return this.postgres!.listGradeAppealsForSubmission(submissionId);
    }
    return [...this.appeals.values()]
      .filter((a) => a.submissionId === submissionId)
      .sort((a, b) => compareDescTimestampId(a.createdAt, a.id, b.createdAt, b.id))
      .map((a) => ({ ...a }));
  }

  async listGradeAppealsForLabAsync(
    labId: string,
    status?: GradeAppealStatus,
  ): Promise<GradeAppealRecord[]> {
    if (this.usePostgres) {
      return this.postgres!.listGradeAppealsForLab(labId, status);
    }
    return [...this.appeals.values()]
      .filter((a) => a.labId === labId && (!status || a.status === status))
      .sort((a, b) => {
        const aRank = a.status === 'PENDING' ? 0 : 1;
        const bRank = b.status === 'PENDING' ? 0 : 1;
        if (aRank !== bRank) return aRank - bRank;
        return compareDescTimestampId(a.createdAt, a.id, b.createdAt, b.id);
      })
      .map((a) => ({ ...a }));
  }

  async resolveGradeAppealAsync(input: ResolveGradeAppealInput): Promise<GradeAppealRecord> {
    if (this.usePostgres) {
      return this.postgres!.resolveGradeAppeal(input);
    }
    const appeal = this.appeals.get(input.appealId);
    if (!appeal || appeal.labId !== input.labId) {
      throw problemException(
        HttpStatus.NOT_FOUND,
        `Grade appeal '${input.appealId}' was not found in lab '${input.labId}'.`,
      );
    }
    if (appeal.status !== 'PENDING') {
      throw problemException(
        HttpStatus.CONFLICT,
        `Grade appeal '${input.appealId}' has already been resolved (${appeal.status}) and cannot be re-decided (FAQ-14).`,
        'appeal-already-resolved',
      );
    }

    const nowMs = input.nowMs ?? Date.now();
    const resolvedAt = new Date(nowMs).toISOString();
    const trimmedReason = input.reason.trim();
    const beforeStatus = appeal.status;

    appeal.status = input.decision;
    appeal.taDecisionReason = trimmedReason;
    appeal.resolvedBy = input.actorId;
    appeal.resolvedAt = resolvedAt;

    let findingBefore: Record<string, unknown> | null = null;
    let findingAfter: Record<string, unknown> | null = null;

    if (input.decision === 'ACCEPTED') {
      const target = (this.findings.get(appeal.submissionId) ?? []).find(
        (f) => f.id === appeal.findingId,
      );
      if (target) {
        findingBefore = {
          reviewStatus: target.reviewStatus,
          taDecision: target.taDecision,
          taDeduction: target.taDeduction,
          taReason: target.taReason,
        };
        target.reviewStatus = 'DISMISSED_PASS';
        target.taDecision = 'PASS';
        target.taDeduction = 0;
        target.taReason = trimmedReason;
        target.reviewedBy = input.actorId;
        target.reviewedAt = resolvedAt;
        findingAfter = {
          reviewStatus: target.reviewStatus,
          taDecision: target.taDecision,
          taDeduction: target.taDeduction,
          taReason: target.taReason,
        };
      }
    }

    this.auditLogs.push({
      id: `aud_${randomUUID()}`,
      labId: input.labId,
      submissionId: appeal.submissionId,
      actorId: input.actorId,
      action: 'RESOLVE_GRADE_APPEAL',
      beforeState: {
        appealId: appeal.id,
        findingId: appeal.findingId,
        status: beforeStatus,
        finding: findingBefore,
      },
      afterState: {
        appealId: appeal.id,
        findingId: appeal.findingId,
        status: appeal.status,
        resolvedBy: input.actorId,
        resolvedAt,
        finding: findingAfter,
      },
      reason: trimmedReason,
      createdAt: resolvedAt,
    });

    return { ...appeal };
  }

  // --- Idempotency ---

  getIdempotencyRecord<TBody = SubmissionResponse>(
    actorId: string,
    key: string,
    nowMs: number = Date.now(),
  ): IdempotencyRecord<TBody> | undefined {
    const scopedKey = JSON.stringify([actorId, key]);
    const record = this.idempotencyRecords.get(scopedKey);
    if (record && Date.parse(record.expiresAt) <= nowMs) {
      this.idempotencyRecords.delete(scopedKey);
      return undefined;
    }
    return record as IdempotencyRecord<TBody> | undefined;
  }

  saveIdempotencyRecord<TBody = SubmissionResponse>(record: IdempotencyRecord<TBody>): void {
    this.idempotencyRecords.set(JSON.stringify([record.studentId, record.key]), record);
  }

  // --- Atomic Submission Creation ---

  async createSubmissionAtomicAsync(
    params: AtomicCreateSubmissionParams,
  ): Promise<SubmissionResponse> {
    if (this.usePostgres) {
      return this.postgres!.createSubmissionAtomic(params);
    }

    const cached = this.getIdempotencyRecord(
      params.studentId,
      params.idempotencyKey,
      params.receivedAt,
    );
    if (cached) {
      if (cached.payloadHash !== params.payloadHash) {
        throw problemException(
          HttpStatus.CONFLICT,
          'The provided Idempotency-Key has already been used with different request parameters.',
          'idempotency-conflict',
        );
      }
      return cached.responseBody;
    }

    const lab = this.labsStore.getLab(params.labId);
    if (!lab) {
      throw problemException(
        HttpStatus.NOT_FOUND,
        `The requested lab with ID '${params.labId}' does not exist.`,
      );
    }
    if (lab.openedAt && params.receivedAt < Date.parse(lab.openedAt)) {
      throw problemException(
        HttpStatus.CONFLICT,
        'This lab is not open for submissions yet (FAQ-03).',
        'lab-not-open',
      );
    }
    if (Date.parse(lab.deadline) <= params.receivedAt) {
      throw problemException(
        HttpStatus.CONFLICT,
        'The submission deadline for this lab has passed. Late submissions are not accepted.',
        'deadline-passed',
      );
    }

    for (const existing of this.submissions.values()) {
      if (existing.labId === params.labId && existing.studentId === params.studentId) {
        existing.isCounting = false;
      }
    }

    const studentUser = this.authStore?.findUserById(params.studentId);
    const studentIdentifiers = studentUser
      ? [studentUser.id, studentUser.username, studentUser.email, studentUser.displayName]
      : [params.studentId];

    const submittedAt = new Date(params.receivedAt).toISOString();
    const nowIso = new Date().toISOString();
    const traceId = params.traceId?.trim() || randomUUID();
    const submission: Submission = {
      id: `sub_${randomUUID()}`,
      labId: params.labId,
      studentId: params.studentId,
      code: params.code,
      status: 'QUEUED',
      isCounting: true,
      traceId,
      submittedAt,
      idempotencyKey: params.idempotencyKey,
    };
    this.saveSubmission(submission);

    const job = buildSubmissionJob(submission, lab, nowIso, studentIdentifiers);
    this.jobs.set(job.id, job);

    const submitSpan = normalizeTraceSpanRecord(
      {
        submissionId: submission.id,
        traceId,
        service: 'gateway',
        spanName: 'http.submit',
        status: 'OK',
        startedAt: submittedAt,
        endedAt: nowIso,
        metadata: {
          labId: submission.labId,
          jobId: job.id,
          codeBytes: Buffer.byteLength(submission.code, 'utf8'),
          testCaseCount: (lab.testCases ?? []).length,
          constraintCount: (lab.constraints ?? []).length,
        },
      },
      studentIdentifiers,
    );
    this.traceSpans.push(submitSpan);

    this.observabilityLogs.push(
      normalizeObservabilityLogEntry(
        {
          ts: nowIso,
          level: 'info',
          service: 'gateway',
          traceId,
          requestId: traceId,
          submissionId: submission.id,
          labId: submission.labId,
          event: 'submission_accepted',
          durationMs: submitSpan.durationMs,
          metadata: {
            jobId: job.id,
            status: submission.status,
            testCaseCount: (lab.testCases ?? []).length,
            constraintCount: (lab.constraints ?? []).length,
          },
        },
        studentIdentifiers,
      ),
    );

    const result: SubmissionResponse = {
      id: submission.id,
      labId: submission.labId,
      studentId: submission.studentId,
      status: submission.status,
      submittedAt: submission.submittedAt,
      idempotencyKey: submission.idempotencyKey,
    };

    this.saveIdempotencyRecord({
      key: params.idempotencyKey,
      studentId: params.studentId,
      labId: params.labId,
      payloadHash: params.payloadHash,
      statusCode: 201,
      responseHeaders: {
        Location: `/labs/${params.labId}/submissions/${submission.id}`,
        'Content-Type': 'application/json',
      },
      responseBody: result,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(params.receivedAt + 24 * 60 * 60 * 1000).toISOString(),
    });

    return result;
  }

  /**
   * In-memory FAQ-07 & E6 helper: removes stale findings for modified/deleted constraints
   * and marks counted AC submissions as PENDING checker re-evaluation when constraints were modified.
   */
  invalidateFindingsForConstraints(
    labId: string,
    deletedConstraintIdsOrCodes: ReadonlyArray<string>,
    modifiedConstraintIdsOrCodes: ReadonlyArray<string>,
  ): number {
    const affected = new Set([...deletedConstraintIdsOrCodes, ...modifiedConstraintIdsOrCodes]);
    if (affected.size === 0) {
      return 0;
    }

    for (const [subId, list] of this.findings.entries()) {
      const sub = this.submissions.get(subId);
      if (!sub || sub.labId !== labId) continue;
      const retained = list.filter(
        (f) => !affected.has(f.constraintId) && !affected.has(f.constraintCode),
      );
      this.findings.set(subId, retained);
    }

    if (modifiedConstraintIdsOrCodes.length === 0) {
      return 0;
    }

    let recheckQueuedCount = 0;
    for (const sub of this.submissions.values()) {
      if (sub.labId === labId && sub.isCounting && sub.overallVerdict === 'AC') {
        sub.checkerStatus = 'PENDING';
        sub.checkedAt = null;
        recheckQueuedCount += 1;
      }
    }
    return recheckQueuedCount;
  }

  /** Aggregates all 5 I4 observability dimensions (Postgres when enabled, in-memory in tests). */
  async getObservabilitySnapshotAsync(
    classesStore: ClassesStore,
  ): Promise<AdminObservabilitySnapshot> {
    if (this.usePostgres) {
      return this.postgres!.getObservabilitySnapshot();
    }

    const nowMs = Date.now();
    const budget = resolveLlmBudgetLimits();

    let judgePending = 0;
    let judgeProcessing = 0;
    let judgeRetrying = 0;
    let judgeFailed = 0;
    let checkPending = 0;
    let checkProcessing = 0;
    let checkRetrying = 0;
    let checkFailed = 0;
    let oldestPendingMs: number | null = null;

    for (const job of this.jobs.values()) {
      const stage = job.stage ?? 'JUDGE';
      const status = job.status ?? 'PENDING';
      const attempts = job.attempts ?? 0;
      if (status === 'PENDING') {
        const createdMs = Date.parse(job.createdAt);
        if (Number.isFinite(createdMs)) {
          oldestPendingMs =
            oldestPendingMs === null ? createdMs : Math.min(oldestPendingMs, createdMs);
        }
        if (stage === 'CHECK') {
          if (attempts > 0) checkRetrying += 1;
          else checkPending += 1;
        } else {
          if (attempts > 0) judgeRetrying += 1;
          else judgePending += 1;
        }
      } else if (status === 'PROCESSING') {
        if (stage === 'CHECK') checkProcessing += 1;
        else judgeProcessing += 1;
      } else if (status === 'FAILED') {
        if (stage === 'CHECK') checkFailed += 1;
        else judgeFailed += 1;
      }
    }

    const verdictBreakdown: Record<JudgeVerdict, number> = {
      AC: 0,
      WA: 0,
      TLE: 0,
      MLE: 0,
      RE: 0,
      CE: 0,
    };
    const sloWindowSec = resolveSloWindowSec();
    const windowCutoffMs = nowMs - sloWindowSec * 1000;
    let totalJudged = 0;
    const e2eDurations: number[] = [];
    const recentE2eDurations: number[] = [];
    const sandboxDurations: number[] = [];

    for (const sub of this.submissions.values()) {
      if (sub.overallVerdict) {
        totalJudged += 1;
        verdictBreakdown[sub.overallVerdict] += 1;
      }
      if (sub.judgedAt && sub.submittedAt) {
        const judgedMs = Date.parse(sub.judgedAt);
        const diff = judgedMs - Date.parse(sub.submittedAt);
        if (Number.isFinite(diff)) {
          const clamped = Math.max(0, diff);
          e2eDurations.push(clamped);
          if (Number.isFinite(judgedMs) && judgedMs >= windowCutoffMs) {
            recentE2eDurations.push(clamped);
          }
        }
      }
      if (typeof sub.maxTimeMs === 'number' && Number.isFinite(sub.maxTimeMs)) {
        sandboxDurations.push(Math.max(0, sub.maxTimeMs));
      }
    }
    e2eDurations.sort((a, b) => a - b);
    recentE2eDurations.sort((a, b) => a - b);
    sandboxDurations.sort((a, b) => a - b);

    const statusBreakdown: Record<ModelCallStatus, number> = {
      OK: 0,
      SCHEMA_INVALID: 0,
      EVIDENCE_MISMATCH: 0,
      TIMEOUT: 0,
      PROVIDER_ERROR: 0,
    };
    const latencies: number[] = [];
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let totalCostMicros = 0;
    const labUsageMap = new Map<
      string,
      { calls: number; inputTokens: number; outputTokens: number; costMicros: number }
    >();

    for (const logs of this.modelCallLogs.values()) {
      for (const log of logs) {
        statusBreakdown[log.status] += 1;
        latencies.push(Math.max(0, log.latencyMs));
        totalInputTokens += Math.max(0, log.inputTokens);
        totalOutputTokens += Math.max(0, log.outputTokens);
        const micros = Math.round(Math.max(0, log.estimatedCostUsd) * 1_000_000);
        totalCostMicros += micros;
        const slot = labUsageMap.get(log.labId) ?? {
          calls: 0,
          inputTokens: 0,
          outputTokens: 0,
          costMicros: 0,
        };
        slot.calls += 1;
        slot.inputTokens += Math.max(0, log.inputTokens);
        slot.outputTokens += Math.max(0, log.outputTokens);
        slot.costMicros += micros;
        labUsageMap.set(log.labId, slot);
      }
    }
    latencies.sort((a, b) => a - b);

    const totalEstimatedCostUsd = Number((totalCostMicros / 1_000_000).toFixed(6));
    const totalBudgetUsedPct =
      budget.maxCostUsdTotal > 0
        ? Number(((totalEstimatedCostUsd / budget.maxCostUsdTotal) * 100).toFixed(2))
        : 0;

    const allLabs = this.labsStore.getAllLabs();
    const byLab: LabUsageMetricItem[] = [];
    for (const lab of allLabs) {
      const cls = await classesStore.getClassByIdAsync(lab.classId);
      const agg = labUsageMap.get(lab.id) ?? {
        calls: 0,
        inputTokens: 0,
        outputTokens: 0,
        costMicros: 0,
      };
      const labCostUsd = Number((agg.costMicros / 1_000_000).toFixed(6));
      byLab.push({
        labId: lab.id,
        labTitle: lab.title,
        classCode: cls?.code ?? lab.classId,
        calls: agg.calls,
        inputTokens: agg.inputTokens,
        outputTokens: agg.outputTokens,
        estimatedCostUsd: labCostUsd,
        capStatus: computeLabCapStatus({
          calls: agg.calls,
          labCostUsd,
          totalCostUsd: totalEstimatedCostUsd,
          maxCallsPerLab: budget.maxCallsPerLab,
          maxCostUsdPerLab: budget.maxCostUsdPerLab,
          maxCostUsdTotal: budget.maxCostUsdTotal,
        }),
      });
    }
    byLab.sort((a, b) => b.estimatedCostUsd - a.estimatedCostUsd || b.calls - a.calls);

    let llmViolationReviewed = 0;
    let llmViolationRejectedToPass = 0;
    let llmPassReviewed = 0;
    let llmPassOverriddenToViolation = 0;
    let totalFindings = 0;
    let unsureCount = 0;
    let recentFindingsCount = 0;
    let recentUnsureCount = 0;
    let recentCostCapExceededCount = 0;
    const unsureByReason: Partial<
      Record<NonNullable<ConstraintFindingRecord['unsureReason']>, number>
    > = {};

    for (const [subId, list] of this.findings.entries()) {
      const parentSub = this.submissions.get(subId);
      const fallbackTs = parentSub?.checkedAt ?? parentSub?.judgedAt ?? parentSub?.submittedAt;
      for (const f of list) {
        totalFindings += 1;
        const tsMs = Date.parse(f.createdAt ?? fallbackTs ?? '');
        const inRecentWindow = Number.isFinite(tsMs) ? tsMs >= windowCutoffMs : true;
        if (inRecentWindow) {
          recentFindingsCount += 1;
        }
        if (f.verdict === 'unsure') {
          unsureCount += 1;
          if (inRecentWindow) {
            recentUnsureCount += 1;
            if (f.unsureReason === 'COST_CAP_EXCEEDED') {
              recentCostCapExceededCount += 1;
            }
          }
          if (f.unsureReason) {
            unsureByReason[f.unsureReason] = (unsureByReason[f.unsureReason] ?? 0) + 1;
          }
        }
        if (f.source !== 'LLM' || !f.taDecision) continue;
        if (f.verdict === 'violation') {
          llmViolationReviewed += 1;
          if (f.taDecision === 'PASS') llmViolationRejectedToPass += 1;
        } else if (f.verdict === 'pass') {
          llmPassReviewed += 1;
          if (f.taDecision === 'VIOLATION') llmPassOverriddenToViolation += 1;
        }
      }
    }

    return {
      generatedAt: new Date(nowMs).toISOString(),
      persistenceMode: 'memory',
      queue: {
        judgePending,
        judgeProcessing,
        judgeRetrying,
        judgeFailed,
        checkPending,
        checkProcessing,
        checkRetrying,
        checkFailed,
        totalDepth:
          judgePending +
          judgeProcessing +
          judgeRetrying +
          checkPending +
          checkProcessing +
          checkRetrying,
        oldestPendingAgeSec:
          oldestPendingMs === null
            ? null
            : Math.max(0, Math.round((nowMs - oldestPendingMs) / 1000)),
      },
      grading: {
        totalSubmissions: this.submissions.size,
        totalJudged,
        verdictBreakdown,
        endToEndAvgMs: computeAverage(e2eDurations),
        endToEndP50Ms: computePercentile(e2eDurations, 0.5),
        endToEndP95Ms: computePercentile(e2eDurations, 0.95),
        sandboxAvgMs: computeAverage(sandboxDurations),
        sandboxP95Ms: computePercentile(sandboxDurations, 0.95),
      },
      llm: {
        totalCalls: latencies.length,
        statusBreakdown,
        latencyAvgMs: computeAverage(latencies),
        latencyP50Ms: computePercentile(latencies, 0.5),
        latencyP95Ms: computePercentile(latencies, 0.95),
      },
      usage: {
        totalInputTokens,
        totalOutputTokens,
        totalEstimatedCostUsd,
        budget: {
          ...budget,
          totalBudgetUsedPct,
        },
        byLab,
      },
      taReview: buildTaReviewMetrics({
        llmViolationReviewed,
        llmViolationRejectedToPass,
        llmPassReviewed,
        llmPassOverriddenToViolation,
      }),
      http: getHttpMetricsSnapshot(nowMs),
      unsure: buildUnsureMetrics({
        totalFindings,
        unsureCount,
        byReason: unsureByReason,
      }),
      recentWindow: {
        windowSec: sloWindowSec,
        judgedCount: recentE2eDurations.length,
        endToEndP95Ms: computePercentile(recentE2eDurations, 0.95),
        findingsCount: recentFindingsCount,
        unsureCount: recentUnsureCount,
        unsureRatePct:
          recentFindingsCount > 0
            ? Number(((recentUnsureCount / recentFindingsCount) * 100).toFixed(2))
            : 0,
        costCapExceededCount: recentCostCapExceededCount,
      },
    };
  }

  async recordObservabilityLogAsync(
    input: RecordObservabilityLogInput,
    extraPii?: ReadonlyArray<string>,
  ): Promise<ObservabilityLogEntry> {
    if (this.usePostgres) {
      return this.postgres!.recordObservabilityLog(input, extraPii);
    }
    const entry = normalizeObservabilityLogEntry(input, extraPii);
    this.observabilityLogs.push(entry);
    return { ...entry, metadata: { ...entry.metadata } };
  }

  async recordTraceSpanAsync(
    input: RecordTraceSpanInput,
    extraPii?: ReadonlyArray<string>,
  ): Promise<SubmissionTraceSpanRecord> {
    if (this.usePostgres) {
      return this.postgres!.recordTraceSpan(input, extraPii);
    }
    const span = normalizeTraceSpanRecord(input, extraPii);
    this.traceSpans.push(span);
    return { ...span, metadata: { ...span.metadata } };
  }

  async getSubmissionLogsAsync(query: ObservabilityLogQuery): Promise<ObservabilityLogEntry[]> {
    if (this.usePostgres) {
      return this.postgres!.getSubmissionLogs(query);
    }
    const limit = Math.min(500, Math.max(1, Math.floor(query.limit ?? 200)));
    const subId = query.submissionId?.trim();
    const traceId = query.traceId?.trim();

    let filtered = this.observabilityLogs;
    if (subId) {
      filtered = filtered.filter((entry) => entry.submissionId === subId);
    }
    if (traceId) {
      filtered = filtered.filter((entry) => entry.traceId === traceId);
    }

    const sorted = [...filtered].sort((a, b) =>
      subId || traceId
        ? a.ts.localeCompare(b.ts) || a.id.localeCompare(b.id)
        : b.ts.localeCompare(a.ts) || b.id.localeCompare(a.id),
    );
    return sorted.slice(0, limit).map((entry) => ({
      ...entry,
      metadata: sanitizeObservabilityMetadata(entry.metadata),
    }));
  }

  async getSubmissionTraceAsync(submissionId: string): Promise<SubmissionTraceView> {
    if (this.usePostgres) {
      return this.postgres!.getSubmissionTrace(submissionId);
    }
    const trimmedId = submissionId.trim();
    const spans = this.traceSpans
      .filter((s) => s.submissionId === trimmedId)
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id))
      .map((s) => ({
        ...s,
        metadata: sanitizeObservabilityMetadata(s.metadata),
      }));

    const traceId = spans[0]?.traceId ?? this.submissions.get(trimmedId)?.traceId ?? null;
    let totalDurationMs = 0;
    if (spans.length > 0) {
      const minStart = Math.min(...spans.map((s) => Date.parse(s.startedAt)));
      const maxEnd = Math.max(...spans.map((s) => Date.parse(s.endedAt)));
      if (Number.isFinite(minStart) && Number.isFinite(maxEnd) && maxEnd >= minStart) {
        totalDurationMs = Math.round(maxEnd - minStart);
      }
    }

    return {
      submissionId: trimmedId,
      traceId,
      totalDurationMs,
      spans,
    };
  }

  async recordSloAlertEventAsync(input: RecordSloAlertEventInput): Promise<SloAlertEventRecord> {
    if (this.usePostgres) {
      return this.postgres!.recordSloAlertEvent(input);
    }
    const record: SloAlertEventRecord = {
      id: input.id?.trim() || `alt_${randomUUID()}`,
      sloKey: input.sloKey,
      state: input.state,
      measuredValue: input.measuredValue,
      thresholdValue: input.thresholdValue,
      summary: String(input.summary).trim() || `${input.sloKey} transitioned to ${input.state}`,
      webhookDelivered: Boolean(input.webhookDelivered),
      metadata: sanitizeObservabilityMetadata(input.metadata ?? {}),
      triggeredAt: input.triggeredAt?.trim() || new Date().toISOString(),
    };
    this.sloAlertEvents.push(record);
    return { ...record, metadata: { ...record.metadata } };
  }

  async listSloAlertEventsAsync(limit = 50): Promise<SloAlertEventRecord[]> {
    if (this.usePostgres) {
      return this.postgres!.listSloAlertEvents(limit);
    }
    const safeLimit = Math.min(500, Math.max(1, Math.floor(limit)));
    return [...this.sloAlertEvents]
      .sort((a, b) => b.triggeredAt.localeCompare(a.triggeredAt) || b.id.localeCompare(a.id))
      .slice(0, safeLimit)
      .map((item) => ({
        ...item,
        metadata: sanitizeObservabilityMetadata(item.metadata),
      }));
  }
}
