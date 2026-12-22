/**
 * Pipeline status vs Judge verdict separated strictly per FAQ-02, FAQ-04, FAQ-05.
 */
export type SubmissionPipelineStatus = 'QUEUED' | 'JUDGING' | 'COMPLETED' | 'JUDGE_ERROR';

export type JudgeVerdict = 'AC' | 'WA' | 'TLE' | 'MLE' | 'RE' | 'CE';

export interface CreateSubmissionInput {
  code: string;
}

/**
 * Matches docs/contract/post-submissions.md 201 Created response shape.
 */
export interface SubmissionAcceptedDto {
  id: string;
  labId: string;
  studentId: string;
  status: 'QUEUED';
  submittedAt: string;
  idempotencyKey: string;
}

/**
 * Per-test verdict visible to students (FAQ-02): strictly no test input, expectedOutput, or actualOutput.
 */
export interface StudentTestVerdict {
  ordinal: number;
  verdict: JudgeVerdict;
  timeMs?: number;
}

export interface StudentSubmissionSummary {
  id: string;
  labId: string;
  submittedAt: string;
  status: SubmissionPipelineStatus;
  overallVerdict: JudgeVerdict | null;
  passedTests: number;
  totalTests: number;
  maxTimeMs: number | null;
  maxMemoryKb: number | null;
  isCountedForGrade: boolean; // FAQ-04: latest valid pre-deadline submission
}

export type GradeAppealStatus = 'PENDING' | 'ACCEPTED' | 'REJECTED';

export interface GradeAppealItem {
  id: string;
  labId: string;
  submissionId: string;
  findingId: string;
  studentId: string;
  studentName?: string;
  constraintCode: string;
  constraintText: string;
  deduction: number;
  evidence: Array<{ line: number; text: string }>;
  studentReason: string;
  status: GradeAppealStatus;
  taDecisionReason: string | null;
  resolvedBy: string | null;
  resolvedByName?: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface LabAppealsResponse {
  labId: string;
  labTitle: string;
  isPublished: boolean;
  publishedAt: string | null;
  pendingCount: number;
  appeals: GradeAppealItem[];
}

export interface PublishedDeductionItem {
  findingId?: string;
  constraintCode: string;
  description: string;
  deduction: number;
  evidenceLines: number[];
  evidence?: Array<{ line: number; text: string }>;
  taNote?: string;
}

export interface StudentScoreAdjustmentItem {
  id: string;
  type: 'MANUAL_SCORE' | 'FINDING_UPDATE';
  constraintCode: string | null;
  previousScore: number | null;
  newScore: number | null;
  decision: 'PASS' | 'VIOLATION' | null;
  deduction: number | null;
  reason: string;
  adjustedAt: string;
}

export interface PublishedGradeView {
  rawScore: number;
  totalDeductions: number;
  finalScore: number;
  publishedAt: string;
  manualScore?: number | null;
  manualScoreReason?: string | null;
  confirmedDeductions: PublishedDeductionItem[];
  appeals?: GradeAppealItem[];
  scoreAdjustments?: StudentScoreAdjustmentItem[];
}

/**
 * Student-facing submission detail (FAQ-02, FAQ-08, Syllabus Rule):
 * Before Publish (`publishedGrade === null`), constraint verdicts, evidence, unsureReason,
 * and proposed deductions do not exist on this type.
 */
export interface StudentSubmissionView extends StudentSubmissionSummary {
  studentId: string;
  code: string;
  compileOutput: string | null;
  testVerdicts: StudentTestVerdict[];
  publishedGrade: PublishedGradeView | null;
}

/**
 * Lazy-loaded raw C++17 source code for a submission (`GET /submissions/:submissionId/source`).
 */
export interface SubmissionSourceView {
  submissionId: string;
  labId: string;
  studentId: string;
  code: string;
  submittedAt: string;
}

export type SubmissionSseEventType = 'snapshot' | 'update' | 'done';

export interface SubmissionEventHandlers {
  onUpdate: (submission: StudentSubmissionView, eventType: SubmissionSseEventType) => void;
  onDone?: (submission: StudentSubmissionView) => void;
  onError?: (error: unknown) => void;
}

export interface SubmissionEventSubscription {
  close: () => void;
}
