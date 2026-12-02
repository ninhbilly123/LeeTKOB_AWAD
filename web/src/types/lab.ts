import type { JudgeVerdict } from './submission';

export const MAX_CPP_CODE_BYTES = 65536; // Fixed 64 KiB limit per FAQ-05 & post-submissions.md
export const MAX_TEST_CASES_ZIP_BYTES = 2 * 1024 * 1024; // 2 MiB compressed ZIP cap (C2)
export const MAX_ZIP_TEST_CASES = 50;
export const DEFAULT_CPU_LIMIT_SEC = 1; // 1–5s per FAQ-05
export const DEFAULT_MEMORY_LIMIT_MB = 256; // 64–512 MB per FAQ-05

export interface ClassSummary {
  id: string;
  code: string;
  name: string;
  term: string;
  inviteCode?: string | null;
  taIds: string[];
  studentCount: number;
  labCount: number;
}

export interface EnrollStudentsResult {
  classId: string;
  enrolledCount: number;
  enrolledStudentIds: string[];
  unknownIdentifiers: string[];
}

export interface CreateClassInput {
  code: string;
  name: string;
  term: string;
  taIds: string[];
}

export interface TestCaseInput {
  ordinal: number;
  isSample: boolean;
  input: string;
  expectedOutput: string;
}

export interface ParsedZipTestCaseItem extends TestCaseInput {
  name: string;
  inputFile: string;
  outputFile: string;
  isHidden: boolean;
  inputBytes: number;
  outputBytes: number;
}

export interface ParsedTestCasesZipSummary {
  totalTests: number;
  sampleCount: number;
  hiddenCount: number;
  compressedBytes: number;
  uncompressedBytes: number;
}

export interface ParsedTestCasesZipResult {
  testCases: ParsedZipTestCaseItem[];
  summary: ParsedTestCasesZipSummary;
  warnings: string[];
}

export interface SampleTestCase {
  ordinal: number;
  input: string;
  expectedOutput: string;
}

export type ConstraintType = 'BAN_LIST' | 'SEMANTIC_LLM';

export interface ConstraintInput {
  code: string;
  type: ConstraintType;
  description: string;
  patterns: string[];
  deduction: number;
}

export interface PublicConstraint {
  id: string;
  code: string;
  description: string;
  deduction: number;
}

export interface TaConstraint extends PublicConstraint {
  type: ConstraintType;
  patterns: string[];
}

export type ConstraintRevisionAction = 'CREATE' | 'UPDATE' | 'DELETE';

export interface ConstraintRevisionItem {
  id: string;
  labId: string;
  constraintId: string | null;
  constraintCode: string;
  action: ConstraintRevisionAction;
  isPostOpen: boolean;
  previousText: string;
  newText: string;
  previousDeduction: number;
  newDeduction: number;
  changedBy: string;
  reason: string | null;
  createdAt: string;
}

export interface LabConstraintRevisionsResponse {
  labId: string;
  constraintsUpdatedAt: string | null;
  revisions: ConstraintRevisionItem[];
}

export interface UpdateLabConstraintItem {
  id?: string;
  code: string;
  type: ConstraintType;
  description: string;
  patterns: string[];
  deduction: number;
}

export interface UpdateLabConstraintsResult {
  lab: TaLabDetail;
  revisions: ConstraintRevisionItem[];
  recheckQueuedCount: number;
}

export interface LabSummary {
  id: string;
  classId: string;
  classCode: string;
  title: string;
  openedAt: string;
  deadline: string;
  publishedAt: string | null;
  submissionCount: number;
  pendingReviewCount: number;
  latestStudentVerdict?: JudgeVerdict | null;
}

export interface CreateLabInput {
  title: string;
  statement: string;
  openedAt: string;
  deadline: string;
  cpuTimeLimitSec: number;
  memoryLimitMb: number;
  testCases: TestCaseInput[];
  constraints: ConstraintInput[];
}

/**
 * Student-safe lab detail (FAQ-02, FAQ-05, FAQ-06):
 * Contains only sample tests from the problem statement and public constraint descriptions/deductions.
 */
export interface StudentLabDetail {
  id: string;
  classId: string;
  classCode: string;
  title: string;
  statement: string;
  openedAt: string;
  deadline: string;
  cpuTimeLimitSec: number;
  memoryLimitMb: number;
  maxCodeBytes: number;
  publishedAt: string | null;
  constraintsUpdatedAt?: string | null;
  reviewNotice?: string;
  sampleTests: SampleTestCase[];
  constraints: PublicConstraint[];
}

/**
 * TA/Admin lab detail: includes hidden test cases and internal constraint patterns.
 */
export interface TaLabDetail extends Omit<StudentLabDetail, 'sampleTests' | 'constraints'> {
  testCases: Array<TestCaseInput & { id: string }>;
  constraints: TaConstraint[];
}
