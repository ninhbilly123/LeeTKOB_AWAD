import type { AuthSession, LoginInput, RegisterInput, SessionUser, UserRole } from '../types/auth';
import type {
  ClassSummary,
  CreateClassInput,
  CreateLabInput,
  EnrollStudentsResult,
  LabConstraintRevisionsResponse,
  LabSummary,
  ParsedTestCasesZipResult,
  StudentLabDetail,
  TaLabDetail,
  UpdateLabConstraintItem,
  UpdateLabConstraintsResult,
} from '../types/lab';
import type {
  AdminObservabilitySnapshot,
  ObservabilityLogsResponse,
  SloAlertsResponse,
  SubmissionTraceView,
} from '../types/observability';
import type { PaginatedResponse } from '../types/problem-details';
import type {
  BulkApproveHardRuleInput,
  BulkApproveHardRuleResult,
  ConstraintVerdictDetail,
  LabSubmissionLookupItem,
  PublishLabResult,
  ReviewQueuePageResult,
  ReviewQueueQuery,
  SetManualScoreResult,
  TaReviewDecisionInput,
  TaSubmissionReviewView,
} from '../types/review';
import type {
  CreateSubmissionInput,
  GradeAppealItem,
  GradeAppealStatus,
  LabAppealsResponse,
  StudentSubmissionSummary,
  StudentSubmissionView,
  SubmissionAcceptedDto,
  SubmissionEventHandlers,
  SubmissionEventSubscription,
  SubmissionSourceView,
} from '../types/submission';

export type ApiMode = 'mock' | 'http';

export interface LeeTkobApiClient {
  readonly mode: ApiMode;

  // Auth & Users
  login(input: LoginInput): Promise<AuthSession>;
  register?(input: RegisterInput): Promise<AuthSession>;
  refreshSession?(refreshToken: string): Promise<AuthSession>;
  logoutSession?(refreshToken: string): Promise<void>;
  setTokenRefreshHandler?(handler: ((failedToken?: string) => Promise<string | null>) | null): void;
  getCurrentUser(token: string): Promise<SessionUser>;
  listUsers(token: string, role?: UserRole): Promise<SessionUser[]>;

  // Classes & Enrollment (FAQ-01)
  listClasses(token: string, cursor?: string): Promise<PaginatedResponse<ClassSummary>>;
  createClass(token: string, input: CreateClassInput): Promise<ClassSummary>;
  joinClassByInviteCode?(token: string, inviteCode: string): Promise<ClassSummary>;
  enrollStudents?(
    token: string,
    classId: string,
    identifiers: string[],
  ): Promise<EnrollStudentsResult>;

  // Labs
  listClassLabs(
    token: string,
    classId: string,
    cursor?: string,
  ): Promise<PaginatedResponse<LabSummary>>;
  createLab(token: string, classId: string, input: CreateLabInput): Promise<TaLabDetail>;
  parseTestCasesZip?(token: string, file: Blob): Promise<ParsedTestCasesZipResult>;
  getStudentLab(token: string, labId: string): Promise<StudentLabDetail>;
  getTaLab(token: string, labId: string): Promise<TaLabDetail>;
  updateLabConstraints?(
    token: string,
    labId: string,
    constraints: UpdateLabConstraintItem[],
    reason?: string | null,
  ): Promise<UpdateLabConstraintsResult>;
  listLabConstraintRevisions?(
    token: string,
    labId: string,
  ): Promise<LabConstraintRevisionsResponse>;

  // Submissions (POST matches docs/contract/post-submissions.md)
  createSubmission(
    token: string,
    labId: string,
    input: CreateSubmissionInput,
    idempotencyKey: string,
  ): Promise<SubmissionAcceptedDto>;
  listMySubmissions(
    token: string,
    labId: string,
    cursor?: string,
  ): Promise<PaginatedResponse<StudentSubmissionSummary>>;
  getStudentSubmission(token: string, submissionId: string): Promise<StudentSubmissionView>;
  getSubmissionSource?(token: string, submissionId: string): Promise<SubmissionSourceView>;
  subscribeSubmissionEvents?(
    token: string,
    submissionId: string,
    handlers: SubmissionEventHandlers,
  ): SubmissionEventSubscription;

  // TA Review Queue, Submission Lookup & Grade Publish (Task D2)
  listLabSubmissions(
    token: string,
    labId: string,
  ): Promise<{ labId: string; isPublished: boolean; submissions: LabSubmissionLookupItem[] }>;
  listReviewQueue(
    token: string,
    labId: string,
    query: ReviewQueueQuery,
  ): Promise<ReviewQueuePageResult>;
  getTaSubmissionReview(token: string, submissionId: string): Promise<TaSubmissionReviewView>;
  reviewFinding(
    token: string,
    labId: string,
    submissionId: string,
    findingId: string,
    input: TaReviewDecisionInput,
  ): Promise<ConstraintVerdictDetail>;
  bulkApproveHardRuleViolations?(
    token: string,
    labId: string,
    input?: BulkApproveHardRuleInput,
  ): Promise<BulkApproveHardRuleResult>;
  setSubmissionManualScore?(
    token: string,
    labId: string,
    submissionId: string,
    score: number | null,
    reason: string,
  ): Promise<SetManualScoreResult>;
  publishLab(token: string, labId: string): Promise<PublishLabResult>;

  // Grade Appeals (FAQ-13, FAQ-14)
  submitGradeAppeal?(
    token: string,
    labId: string,
    submissionId: string,
    findingId: string,
    reason: string,
  ): Promise<GradeAppealItem>;
  listLabAppeals?(
    token: string,
    labId: string,
    status?: GradeAppealStatus | 'ALL',
  ): Promise<LabAppealsResponse>;
  resolveGradeAppeal?(
    token: string,
    labId: string,
    appealId: string,
    decision: 'ACCEPTED' | 'REJECTED',
    reason: string,
  ): Promise<GradeAppealItem>;

  // Admin & Read-Only Observer Observability, Logs, Traces & SLO Alerts (I4, E3, I1, PA#5 D4)
  getAdminObservability?(token: string): Promise<AdminObservabilitySnapshot>;
  getObservabilityLogs?(
    token: string,
    query?: { submissionId?: string; traceId?: string; limit?: number },
  ): Promise<ObservabilityLogsResponse>;
  getSubmissionTrace?(token: string, submissionId: string): Promise<SubmissionTraceView>;
  getObservabilityAlerts?(token: string, limit?: number): Promise<SloAlertsResponse>;
  triggerSloEvaluation?(token: string, limit?: number): Promise<SloAlertsResponse>;
}
