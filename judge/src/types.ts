/**
 * Shared types for the standalone Judge & Checker Queue Worker (Task N1).
 * Aligned with docs/contract/queue-and-judge.md, docs/contract/checker-output.md,
 * and gateway/src/submissions/submissions.types.ts.
 */

export type JudgeVerdict = 'AC' | 'WA' | 'TLE' | 'MLE' | 'RE' | 'CE';
export type SubmissionJobStage = 'JUDGE' | 'CHECK';
export type SubmissionJobStatus = 'PENDING' | 'PROCESSING' | 'DONE' | 'FAILED';

export interface SubmissionJobLimits {
  cpuTimeSec: number;
  wallTimeSec: number;
  memoryMb: number;
  maxProcesses: number;
  outputLimitBytes: number;
}

export interface JobTestCase {
  id: string;
  input: string;
  expectedOutput: string;
}

export interface JobConstraint {
  id: string;
  code?: string;
  text: string;
  deduction?: number;
}

export interface SubmissionJob {
  id: string;
  submissionId: string;
  traceId?: string | null;
  labId: string;
  studentId: string;
  studentIdentifiers?: string[];
  statement?: string;
  code: string;
  submittedAt: string;
  limits: SubmissionJobLimits;
  testCases: JobTestCase[];
  constraints: JobConstraint[];
  stage?: SubmissionJobStage;
  status: SubmissionJobStatus;
  attempts?: number;
  lastError?: string | null;
  createdAt: string;
  stageEnqueuedAt?: string;
}

export interface SubmissionTestResult {
  ordinal: number;
  verdict: JudgeVerdict;
  timeMs: number | null;
  memoryKb: number | null;
}

export interface SandboxExecutionResult {
  overallVerdict: JudgeVerdict;
  compileOutput: string | null;
  testResults: SubmissionTestResult[];
  maxTimeMs: number | null;
  maxMemoryKb: number | null;
}

export interface JudgeCompletionInput extends SandboxExecutionResult {
  submissionId: string;
  judgedAt: string;
  workerId?: string;
}

export type FindingSource = 'HARD_RULE' | 'LLM';
export type FindingVerdict = 'pass' | 'violation' | 'unsure';
export type UnsureReason =
  | 'MODEL_UNSURE'
  | 'SCHEMA_INVALID'
  | 'EVIDENCE_MISMATCH'
  | 'TIMEOUT'
  | 'COST_CAP_EXCEEDED'
  | 'MODEL_OFF'
  | 'PROVIDER_ERROR';

export interface EvidenceLine {
  line: number;
  text: string;
}

export interface CheckerFinding {
  constraint: string;
  source: FindingSource;
  verdict: FindingVerdict;
  evidence: EvidenceLine[];
  unsureReason: UnsureReason | null;
  reason: string | null;
}

export type ModelCallStatus =
  'OK' | 'SCHEMA_INVALID' | 'EVIDENCE_MISMATCH' | 'TIMEOUT' | 'PROVIDER_ERROR';

export interface ModelCallLog {
  callOrdinal?: number;
  requestId: string;
  model: string;
  promptVersion?: string;
  constraints: string[];
  sanitizedPrompt: string;
  rawResponse?: string | null;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
  estimatedCostUsd: number;
  status: ModelCallStatus;
  startedAt?: string;
  endedAt?: string;
}

export interface CheckerResult {
  submissionId: string;
  results: CheckerFinding[];
  model: string | null;
  promptVersion: string | null;
  checkedAt: string;
  callLogs: ModelCallLog[];
  hardRulesMs?: number;
  hardRulesStartedAt?: string;
  hardRulesEndedAt?: string;
}

export type ObservabilityLogLevel = 'debug' | 'info' | 'warn' | 'error';
export type ObservabilityServiceName = 'gateway' | 'judge-worker' | 'checker';
export type TraceSpanName =
  | 'http.submit'
  | 'queue.wait_judge'
  | 'judge.sandbox'
  | 'queue.wait_check'
  | 'checker.hard_rules'
  | 'checker.llm_call'
  | 'store.verdict';
export type TraceSpanStatus = 'OK' | 'ERROR' | 'SKIPPED';

export interface WorkerObservabilityLogInput {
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

export interface WorkerTraceSpanInput {
  id: string;
  submissionId: string;
  traceId: string;
  service: ObservabilityServiceName;
  spanName: TraceSpanName;
  status: TraceSpanStatus;
  startedAt: string;
  endedAt: string;
  durationMs: number;
  metadata: Record<string, unknown>;
}

export interface CheckerCompletionInput {
  submissionId: string;
  labId: string;
  workerId?: string;
  model: string | null;
  promptVersion: string | null;
  checkedAt: string;
  findings: Array<{
    constraintCode: string;
    source: FindingSource;
    verdict: FindingVerdict;
    unsureReason: UnsureReason | null;
    evidence: EvidenceLine[];
    reason: string | null;
  }>;
  callLogs: ModelCallLog[];
}
