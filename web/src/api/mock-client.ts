import type { AuthSession, LoginInput, RegisterInput, SessionUser, UserRole } from '../types/auth';
import {
  MAX_CPP_CODE_BYTES,
  type ClassSummary,
  type ConstraintRevisionItem,
  type CreateClassInput,
  type CreateLabInput,
  type EnrollStudentsResult,
  type LabConstraintRevisionsResponse,
  type LabSummary,
  type ParsedTestCasesZipResult,
  type StudentLabDetail,
  type TaLabDetail,
  type UpdateLabConstraintItem,
  type UpdateLabConstraintsResult,
} from '../types/lab';
import type {
  AdminObservabilitySnapshot,
  LabCapStatus,
  ObservabilityLogEntry,
  ObservabilityLogsResponse,
  SloAlertEventRecord,
  SloAlertsResponse,
  SloStatusItem,
  SubmissionTraceSpan,
  SubmissionTraceView,
  UnsureReason,
} from '../types/observability';
import {
  ApiError,
  type FieldValidationError,
  type PaginatedResponse,
} from '../types/problem-details';
import type {
  BulkApproveHardRuleInput,
  BulkApproveHardRuleResult,
  ConstraintVerdictDetail,
  EvidenceSpan,
  LabSubmissionLookupItem,
  PublishLabResult,
  ReviewQueueBucket,
  ReviewQueueFindingItem,
  ReviewQueueItem,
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
  JudgeVerdict,
  LabAppealsResponse,
  PublishedGradeView,
  StudentScoreAdjustmentItem,
  StudentSubmissionSummary,
  StudentSubmissionView,
  SubmissionAcceptedDto,
  SubmissionEventHandlers,
  SubmissionEventSubscription,
  SubmissionSourceView,
} from '../types/submission';
import { isValidUuidV4 } from '../utils/idempotency';
import { parseTestCasesZipBytes } from '../utils/test-cases-zip';
import { parseBanListFromConstraintText } from '../utils/constraints';
import { utf8ByteLength } from '../utils/utf8';
import type { LeeTkobApiClient } from './client.interface';
import { createInitialSeed, type MockInternalSubmission, type MockUserRecord } from './mock-seed';

export interface MockApiClientOptions {
  /** Delay (ms) before simulated QUEUED -> JUDGING -> COMPLETED transitions. Use 0 in unit tests. */
  judgeStepDelayMs?: number;
  /** Optional hook to simulate a one-shot 500 error for retry/idempotency testing. */
  failNextSubmitCount?: number;
  /** Optional clock provider for deadline/publish tests. */
  nowProvider?: () => number;
}

interface IdempotencyEntry {
  key: string;
  studentId: string;
  labId: string;
  code: string;
  response: SubmissionAcceptedDto;
}

function problemError(
  status: number,
  slug: string,
  title: string,
  detail: string,
  instance: string,
  errors?: FieldValidationError[],
): ApiError {
  return new ApiError({
    type: `https://leetkob.edu.vn/errors/${slug}`,
    title,
    status,
    detail,
    instance,
    errors,
  });
}

function findMatchingLines(code: string, patterns: string[]): EvidenceSpan[] {
  const lines = code.replace(/\r\n/g, '\n').split('\n');
  const spans: EvidenceSpan[] = [];
  lines.forEach((lineText, idx) => {
    const matched = patterns.some((p) => p.trim() !== '' && lineText.includes(p.trim()));
    if (matched) {
      spans.push({
        lineStart: idx + 1,
        lineEnd: idx + 1,
        snippet: lineText.trim(),
      });
    }
  });
  return spans;
}

function evaluateMockConstraints(
  code: string,
  lab: TaLabDetail,
): { bucket: ReviewQueueBucket; verdicts: ConstraintVerdictDetail[] } {
  const verdicts: ConstraintVerdictDetail[] = lab.constraints.map((constraint) => {
    if (constraint.type === 'BAN_LIST') {
      const effectivePatterns =
        constraint.patterns.length > 0
          ? constraint.patterns
          : parseBanListFromConstraintText(constraint.description);
      const evidence = findMatchingLines(code, effectivePatterns);
      const isViolation = evidence.length > 0;
      return {
        constraintId: constraint.id,
        code: constraint.code,
        description: constraint.description,
        source: 'HARD_RULE',
        verdict: isViolation ? 'violation' : 'pass',
        unsureReason: null,
        taConfiguredDeduction: constraint.deduction,
        proposedDeduction: isViolation ? constraint.deduction : 0,
        rationale: isViolation
          ? `Phát hiện biểu thức bị cấm trong mã nguồn (${evidence.map((e) => `dòng ${e.lineStart}`).join(', ')}).`
          : 'Không phát hiện thư viện hoặc hàm bị cấm theo quy tắc cứng.',
        evidence,
      };
    }

    // Heuristic mock for semantic constraint (for offline UI preview only)
    const lower = code.toLowerCase();
    if (lower.includes('mock_unsure') || code.split('\n').length < 6) {
      return {
        constraintId: constraint.id,
        code: constraint.code,
        description: constraint.description,
        source: 'LLM',
        verdict: 'unsure',
        unsureReason: 'LOW_CONFIDENCE',
        taConfiguredDeduction: constraint.deduction,
        proposedDeduction: 0,
        rationale:
          'Mô hình không đủ độ tin cậy để kết luận; yêu cầu TA kiểm tra trực tiếp (FAQ-09).',
        evidence: [],
      };
    }

    const hasMergeRecursion =
      (lower.includes('mergesort') || lower.includes('merge_sort')) && lower.includes('mid');
    if (hasMergeRecursion) {
      const matchLines = findMatchingLines(code, ['mergeSort', 'merge_sort']);
      return {
        constraintId: constraint.id,
        code: constraint.code,
        description: constraint.description,
        source: 'LLM',
        verdict: 'pass',
        unsureReason: null,
        taConfiguredDeduction: constraint.deduction,
        proposedDeduction: 0,
        rationale: 'Phát hiện hàm đệ quy chia đôi mảng và trộn kết quả phù hợp yêu cầu ràng buộc.',
        evidence: matchLines.slice(0, 2),
      };
    }

    const firstLoop = findMatchingLines(code, ['for (', 'while (', 'std::sort']);
    return {
      constraintId: constraint.id,
      code: constraint.code,
      description: constraint.description,
      source: 'LLM',
      verdict: 'violation',
      unsureReason: null,
      taConfiguredDeduction: constraint.deduction,
      proposedDeduction: constraint.deduction,
      rationale: 'Không tìm thấy cấu trúc chia để trị đệ quy tương ứng ràng buộc ngữ nghĩa.',
      evidence: firstLoop.slice(0, 2),
    };
  });

  let bucket: ReviewQueueBucket = 'PASS_SAMPLE_10PCT';
  if (verdicts.some((v) => v.source === 'HARD_RULE' && v.verdict === 'violation')) {
    bucket = 'HARD_RULE_VIOLATION';
  } else if (verdicts.some((v) => v.source === 'LLM' && v.verdict === 'violation')) {
    bucket = 'LLM_VIOLATION';
  } else if (verdicts.some((v) => v.verdict === 'unsure')) {
    bucket = 'UNSURE';
  }

  return { bucket, verdicts };
}

export class MockApiClient implements LeeTkobApiClient {
  public readonly mode = 'mock' as const;

  private readonly users: MockUserRecord[];
  private readonly classes: ClassSummary[];
  private readonly labs: TaLabDetail[];
  private readonly submissions: MockInternalSubmission[];
  private readonly appeals: GradeAppealItem[] = [];
  private readonly constraintRevisions = new Map<string, ConstraintRevisionItem[]>();
  private readonly tokens = new Map<string, MockUserRecord>();
  private readonly refreshTokens = new Map<string, { userId: string; revoked: boolean }>();
  private readonly idempotencyStore = new Map<string, IdempotencyEntry>();
  private readonly judgeStepDelayMs: number;
  private failNextSubmitCount: number;
  private readonly nowProvider: () => number;
  private nextIdSeq = 100;
  private tokenSeq = 1;

  constructor(options: MockApiClientOptions = {}) {
    const seed = createInitialSeed();
    this.users = [
      ...seed.users,
      {
        id: 'usr_observer_01',
        email: 'observer@leetkob.edu.vn',
        password: 'demo-password',
        displayName: 'Giám sát viên (Read-Only Observer)',
        role: 'OBSERVER',
        classIds: [],
      },
    ];
    this.classes = seed.classes;
    this.labs = seed.labs;
    this.submissions = seed.submissions.map((sub) => ({
      ...sub,
      constraintVerdicts: sub.constraintVerdicts.map((cv) => ({
        ...cv,
        findingId: cv.findingId ?? `fnd_${sub.id}_${cv.code}`,
        reviewStatus:
          cv.reviewStatus ??
          (cv.verdict === 'violation' ||
          cv.verdict === 'unsure' ||
          sub.queueBucket === 'PASS_SAMPLE_10PCT'
            ? 'PENDING_REVIEW'
            : 'NOT_QUEUED'),
        taDecision: cv.taDecision ?? null,
        taDeduction: cv.taDeduction ?? null,
        taEvidence: cv.taEvidence ?? null,
        taReason: cv.taReason ?? null,
        reviewedBy: cv.reviewedBy ?? null,
        reviewedAt: cv.reviewedAt ?? null,
      })),
    }));
    this.judgeStepDelayMs = options.judgeStepDelayMs ?? 350;
    this.failNextSubmitCount = options.failNextSubmitCount ?? 0;
    this.nowProvider = options.nowProvider ?? (() => Date.now());

    // Pre-issue deterministic mock tokens for active sessions across reloads if desired
    for (const user of this.users) {
      this.tokens.set(`mock-jwt-${user.id}`, user);
    }
  }

  private authenticate(token: string, instance: string): MockUserRecord {
    const user = this.tokens.get(token);
    if (!user) {
      throw problemError(
        401,
        'unauthorized',
        'Unauthorized',
        'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.',
        instance,
      );
    }
    return user;
  }

  private getLabOrThrow(labId: string, instance: string): TaLabDetail {
    const lab = this.labs.find((item) => item.id === labId);
    if (!lab) {
      throw problemError(
        404,
        'not-found',
        'Not Found',
        `Không tìm thấy bài Lab '${labId}'.`,
        instance,
      );
    }
    return lab;
  }

  private ensureClassAccess(user: MockUserRecord, classId: string, instance: string): void {
    if (user.role === 'ADMIN') return;
    if (user.role === 'OBSERVER' || !user.classIds.includes(classId)) {
      throw problemError(
        403,
        'forbidden',
        'Forbidden',
        'Bạn không có quyền truy cập vào lớp học hoặc tài nguyên này.',
        instance,
      );
    }
  }

  private issueMockSession(user: MockUserRecord, rotated = false): AuthSession {
    const seq = ++this.tokenSeq;
    const accessToken = rotated ? `mock-jwt-${user.id}-r${seq}` : `mock-jwt-${user.id}`;
    const refreshToken = `mock-rt-${user.id}-${seq}`;
    this.tokens.set(accessToken, user);
    this.refreshTokens.set(refreshToken, { userId: user.id, revoked: false });
    return {
      accessToken,
      refreshToken,
      expiresAt: new Date(this.nowProvider() + 8 * 60 * 60 * 1000).toISOString(),
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        role: user.role,
        classIds: [...user.classIds],
      },
    };
  }

  async login(input: LoginInput): Promise<AuthSession> {
    const email = input.email.trim().toLowerCase();
    const user = this.users.find(
      (u) => u.email.toLowerCase() === email && u.password === input.password,
    );
    if (!user) {
      throw problemError(
        401,
        'unauthorized',
        'Unauthorized',
        'Email hoặc mật khẩu không đúng.',
        '/auth/login',
      );
    }
    return this.issueMockSession(user, false);
  }

  async register(input: RegisterInput): Promise<AuthSession> {
    const displayName = input.displayName.trim();
    const email = input.email.trim().toLowerCase();
    const password = input.password;
    const errors: FieldValidationError[] = [];

    if (displayName.length < 2 || displayName.length > 100) {
      errors.push({ field: 'displayName', message: 'Họ và tên phải có từ 2 đến 100 ký tự.' });
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      errors.push({ field: 'email', message: 'Email không đúng định dạng.' });
    }
    if (password.length < 8 || password.length > 128) {
      errors.push({ field: 'password', message: 'Mật khẩu phải có từ 8 đến 128 ký tự.' });
    }
    if (errors.length > 0) {
      throw problemError(
        400,
        'validation-error',
        'Validation Error',
        'Thông tin đăng ký chưa hợp lệ.',
        '/auth/register',
        errors,
      );
    }

    if (this.users.some((u) => u.email.toLowerCase() === email)) {
      throw problemError(
        409,
        'account-already-exists',
        'Conflict',
        'Email hoặc tên đăng nhập này đã được sử dụng.',
        '/auth/register',
      );
    }

    const created: MockUserRecord = {
      id: `std_${++this.nextIdSeq}`,
      email,
      password,
      displayName,
      role: 'STUDENT',
      classIds: [],
    };
    this.users.push(created);
    return this.issueMockSession(created, false);
  }

  async refreshSession(refreshToken: string): Promise<AuthSession> {
    const trimmed = refreshToken.trim();
    const record = this.refreshTokens.get(trimmed);
    if (!record) {
      throw problemError(
        401,
        'invalid-refresh-token',
        'Unauthorized',
        'Refresh token không hợp lệ hoặc đã hết hạn.',
        '/auth/refresh',
      );
    }
    if (record.revoked) {
      for (const entry of this.refreshTokens.values()) {
        if (entry.userId === record.userId) {
          entry.revoked = true;
        }
      }
      throw problemError(
        401,
        'refresh-token-reused',
        'Unauthorized',
        'Refresh token đã bị thu hồi hoặc tái sử dụng. Vui lòng đăng nhập lại.',
        '/auth/refresh',
      );
    }
    record.revoked = true;
    const user = this.users.find((u) => u.id === record.userId);
    if (!user) {
      throw problemError(
        401,
        'invalid-refresh-token',
        'Unauthorized',
        'Tài khoản không còn tồn tại.',
        '/auth/refresh',
      );
    }
    return this.issueMockSession(user, true);
  }

  async logoutSession(refreshToken: string): Promise<void> {
    const record = this.refreshTokens.get(refreshToken.trim());
    if (record) {
      record.revoked = true;
    }
  }

  async getCurrentUser(token: string): Promise<SessionUser> {
    const user = this.authenticate(token, '/auth/me');
    return {
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      role: user.role,
      classIds: [...user.classIds],
    };
  }

  async listUsers(token: string, role?: UserRole): Promise<SessionUser[]> {
    const user = this.authenticate(token, '/users');
    if (user.role !== 'ADMIN') {
      throw problemError(
        403,
        'forbidden',
        'Forbidden',
        'Chỉ quản trị viên (ADMIN) mới có quyền xem danh sách người dùng.',
        '/users',
      );
    }
    const filtered = role ? this.users.filter((u) => u.role === role) : this.users;
    return filtered.map((u) => ({
      id: u.id,
      email: u.email,
      displayName: u.displayName,
      role: u.role,
      classIds: [...u.classIds],
    }));
  }

  async listClasses(token: string): Promise<PaginatedResponse<ClassSummary>> {
    const user = this.authenticate(token, '/classes');
    if (user.role === 'OBSERVER') {
      throw problemError(
        403,
        'forbidden',
        'Forbidden',
        'Tài khoản OBSERVER chỉ có quyền đọc bảng điều khiển giám sát hệ thống.',
        '/classes',
      );
    }
    const visible =
      user.role === 'ADMIN'
        ? this.classes
        : this.classes.filter((cls) => user.classIds.includes(cls.id));
    return {
      items: visible.map((cls) => ({
        ...cls,
        labCount: this.labs.filter((lab) => lab.classId === cls.id).length,
      })),
      nextCursor: null,
    };
  }

  async createClass(token: string, input: CreateClassInput): Promise<ClassSummary> {
    const user = this.authenticate(token, '/classes');
    if (user.role !== 'ADMIN') {
      throw problemError(
        403,
        'forbidden',
        'Forbidden',
        'Chỉ quản trị viên (ADMIN) mới có quyền tạo lớp học mới.',
        '/classes',
      );
    }
    const errors: FieldValidationError[] = [];
    if (!input.code.trim()) errors.push({ field: 'code', message: 'Mã lớp không được để trống.' });
    if (!input.name.trim())
      errors.push({ field: 'name', message: 'Tên môn học không được để trống.' });
    if (!input.term.trim()) errors.push({ field: 'term', message: 'Học kỳ không được để trống.' });
    if (errors.length > 0) {
      throw problemError(
        400,
        'bad-request',
        'Bad Request',
        'Dữ liệu lớp học không hợp lệ.',
        '/classes',
        errors,
      );
    }

    const id = `cls_${++this.nextIdSeq}`;
    const created: ClassSummary = {
      id,
      code: input.code.trim(),
      name: input.name.trim(),
      term: input.term.trim(),
      inviteCode: `LK-${String(this.nextIdSeq).padStart(6, '0')}`,
      taIds: [...input.taIds],
      studentCount: 0,
      labCount: 0,
    };
    this.classes.push(created);
    for (const taId of input.taIds) {
      const ta = this.users.find((u) => u.id === taId);
      if (ta && !ta.classIds.includes(id)) {
        ta.classIds.push(id);
      }
    }
    return { ...created };
  }

  async joinClassByInviteCode(token: string, inviteCode: string): Promise<ClassSummary> {
    const instance = '/classes/join';
    const user = this.authenticate(token, instance);
    if (user.role !== 'STUDENT') {
      throw problemError(
        403,
        'forbidden',
        'Forbidden',
        'Chỉ sinh viên (STUDENT) mới có thể tham gia lớp bằng mã mời.',
        instance,
      );
    }
    const normalized = inviteCode.trim().toUpperCase();
    if (!normalized) {
      throw problemError(
        400,
        'bad-request',
        'Bad Request',
        'Vui lòng nhập mã mời lớp hợp lệ.',
        instance,
        [{ field: 'inviteCode', message: 'Mã mời lớp không được để trống.' }],
      );
    }
    const cls = this.classes.find((c) => (c.inviteCode ?? '').toUpperCase() === normalized);
    if (!cls) {
      throw problemError(
        404,
        'not-found',
        'Not Found',
        `Không tìm thấy lớp học tương ứng với mã mời '${inviteCode.trim()}'.`,
        instance,
      );
    }
    if (!user.classIds.includes(cls.id)) {
      user.classIds.push(cls.id);
      cls.studentCount = this.users.filter(
        (u) => u.role === 'STUDENT' && u.classIds.includes(cls.id),
      ).length;
    }
    return {
      ...cls,
      labCount: this.labs.filter((lab) => lab.classId === cls.id).length,
    };
  }

  async enrollStudents(
    token: string,
    classId: string,
    identifiers: string[],
  ): Promise<EnrollStudentsResult> {
    const instance = `/classes/${classId}/enrollments`;
    const user = this.authenticate(token, instance);
    if (user.role !== 'ADMIN' && user.role !== 'TA') {
      throw problemError(
        403,
        'forbidden',
        'Forbidden',
        'Chỉ Admin hoặc Trợ giảng phụ trách lớp mới có quyền ghi danh sinh viên.',
        instance,
      );
    }
    const cls = this.classes.find((c) => c.id === classId);
    if (!cls) {
      throw problemError(
        404,
        'not-found',
        'Not Found',
        `Không tìm thấy lớp '${classId}'.`,
        instance,
      );
    }
    this.ensureClassAccess(user, classId, instance);

    const cleaned = identifiers.map((item) => item.trim()).filter((item) => item.length > 0);
    if (cleaned.length === 0) {
      throw problemError(
        400,
        'bad-request',
        'Bad Request',
        'Cần cung cấp ít nhất một email hoặc tên đăng nhập sinh viên.',
        instance,
        [{ field: 'identifiers', message: 'Danh sách sinh viên không được để trống.' }],
      );
    }

    const enrolledStudentIds: string[] = [];
    const unknownIdentifiers: string[] = [];
    for (const raw of cleaned) {
      const needle = raw.toLowerCase();
      const matched = this.users.find(
        (u) =>
          u.role === 'STUDENT' &&
          (u.email.toLowerCase() === needle ||
            u.email.split('@')[0].toLowerCase() === needle ||
            u.id.toLowerCase() === needle),
      );
      if (!matched) {
        unknownIdentifiers.push(raw);
        continue;
      }
      if (!matched.classIds.includes(classId)) {
        matched.classIds.push(classId);
      }
      if (!enrolledStudentIds.includes(matched.id)) {
        enrolledStudentIds.push(matched.id);
      }
    }
    cls.studentCount = this.users.filter(
      (u) => u.role === 'STUDENT' && u.classIds.includes(classId),
    ).length;

    return {
      classId,
      enrolledCount: enrolledStudentIds.length,
      enrolledStudentIds,
      unknownIdentifiers,
    };
  }

  async listClassLabs(token: string, classId: string): Promise<PaginatedResponse<LabSummary>> {
    const instance = `/classes/${classId}/labs`;
    const user = this.authenticate(token, instance);
    const cls = this.classes.find((c) => c.id === classId);
    if (!cls) {
      throw problemError(
        404,
        'not-found',
        'Not Found',
        `Không tìm thấy lớp '${classId}'.`,
        instance,
      );
    }
    this.ensureClassAccess(user, classId, instance);

    const items: LabSummary[] = this.labs
      .filter((lab) => lab.classId === classId)
      .map((lab) => {
        const labSubs = this.submissions.filter((s) => s.labId === lab.id);
        const myLatest = labSubs
          .filter((s) => s.studentId === user.id)
          .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt))[0];
        return {
          id: lab.id,
          classId: lab.classId,
          classCode: lab.classCode,
          title: lab.title,
          openedAt: lab.openedAt,
          deadline: lab.deadline,
          publishedAt: lab.publishedAt,
          submissionCount: labSubs.length,
          pendingReviewCount: labSubs.filter((s) => s.overallVerdict === 'AC').length,
          latestStudentVerdict:
            user.role === 'STUDENT' ? (myLatest?.overallVerdict ?? null) : undefined,
        };
      });

    return { items, nextCursor: null };
  }

  async createLab(token: string, classId: string, input: CreateLabInput): Promise<TaLabDetail> {
    const instance = `/classes/${classId}/labs`;
    const user = this.authenticate(token, instance);
    if (user.role !== 'TA') {
      throw problemError(
        403,
        'forbidden',
        'Forbidden',
        'Chỉ Trợ giảng (TA) mới được tạo bài Lab.',
        instance,
      );
    }
    const cls = this.classes.find((c) => c.id === classId);
    if (!cls) {
      throw problemError(
        404,
        'not-found',
        'Not Found',
        `Không tìm thấy lớp '${classId}'.`,
        instance,
      );
    }
    this.ensureClassAccess(user, classId, instance);

    const errors: FieldValidationError[] = [];
    if (!input.title.trim())
      errors.push({ field: 'title', message: 'Tiêu đề bài Lab là bắt buộc.' });
    if (!input.statement.trim()) {
      errors.push({ field: 'statement', message: 'Nội dung đề bài Markdown không được để trống.' });
    }
    if (new Date(input.deadline).getTime() <= new Date(input.openedAt).getTime()) {
      errors.push({ field: 'deadline', message: 'Hạn nộp phải sau thời điểm mở bài.' });
    }
    if (input.cpuTimeLimitSec < 1 || input.cpuTimeLimitSec > 5) {
      errors.push({
        field: 'cpuTimeLimitSec',
        message: 'Giới hạn thời gian CPU phải trong khoảng 1 đến 5 giây (FAQ-05).',
      });
    }
    if (input.memoryLimitMb < 64 || input.memoryLimitMb > 512) {
      errors.push({
        field: 'memoryLimitMb',
        message: 'Giới hạn bộ nhớ phải trong khoảng 64 đến 512 MB (FAQ-05).',
      });
    }
    if (input.testCases.length === 0) {
      errors.push({ field: 'testCases', message: 'Cần ít nhất 1 test case.' });
    }
    input.constraints.forEach((c, idx) => {
      if (!c.description.trim()) {
        errors.push({
          field: `constraints.${idx}.description`,
          message: `Ràng buộc #${idx + 1} cần mô tả rõ cho sinh viên.`,
        });
      }
      if (c.deduction <= 0 || c.deduction > 10) {
        errors.push({
          field: `constraints.${idx}.deduction`,
          message: `Mức trừ của ràng buộc #${idx + 1} phải trong khoảng (0, 10].`,
        });
      }
    });

    if (errors.length > 0) {
      throw problemError(
        400,
        'bad-request',
        'Bad Request',
        'Thông tin bài Lab chưa hợp lệ. Vui lòng kiểm tra lại các trường bị báo lỗi.',
        instance,
        errors,
      );
    }

    const labId = `lab_${++this.nextIdSeq}`;
    const created: TaLabDetail = {
      id: labId,
      classId: cls.id,
      classCode: cls.code,
      title: input.title.trim(),
      statement: input.statement,
      openedAt: input.openedAt,
      deadline: input.deadline,
      cpuTimeLimitSec: input.cpuTimeLimitSec,
      memoryLimitMb: input.memoryLimitMb,
      maxCodeBytes: MAX_CPP_CODE_BYTES,
      publishedAt: null,
      testCases: input.testCases.map((tc, idx) => ({
        ...tc,
        ordinal: idx + 1,
        id: `tc_${labId}_${idx + 1}`,
      })),
      constraints: input.constraints.map((c, idx) => ({
        id: `con_${labId}_${idx + 1}`,
        code: c.code.trim() || `C${idx + 1}`,
        type: c.type,
        description: c.description.trim(),
        patterns: c.patterns.filter((p) => p.trim().length > 0),
        deduction: c.deduction,
      })),
    };
    this.labs.unshift(created);
    return structuredClone(created);
  }

  async parseTestCasesZip(token: string, file: Blob): Promise<ParsedTestCasesZipResult> {
    const instance = '/labs/test-cases/parse-zip';
    const user = this.authenticate(token, instance);
    if (user.role !== 'TA' && user.role !== 'ADMIN') {
      throw problemError(
        403,
        'forbidden',
        'Forbidden',
        'Chỉ Trợ giảng hoặc Admin mới được tải lên file .zip bộ test.',
        instance,
      );
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    return parseTestCasesZipBytes(bytes);
  }

  async getStudentLab(token: string, labId: string): Promise<StudentLabDetail> {
    const instance = `/labs/${labId}`;
    const user = this.authenticate(token, instance);
    const lab = this.getLabOrThrow(labId, instance);
    this.ensureClassAccess(user, lab.classId, instance);

    // Strictly strip hidden test cases & internal ban patterns (FAQ-02, FAQ-06)
    return {
      id: lab.id,
      classId: lab.classId,
      classCode: lab.classCode,
      title: lab.title,
      statement: lab.statement,
      openedAt: lab.openedAt,
      deadline: lab.deadline,
      cpuTimeLimitSec: lab.cpuTimeLimitSec,
      memoryLimitMb: lab.memoryLimitMb,
      maxCodeBytes: MAX_CPP_CODE_BYTES,
      publishedAt: lab.publishedAt,
      constraintsUpdatedAt: lab.constraintsUpdatedAt ?? null,
      sampleTests: lab.testCases
        .filter((tc) => tc.isSample)
        .map((tc) => ({
          ordinal: tc.ordinal,
          input: tc.input,
          expectedOutput: tc.expectedOutput,
        })),
      constraints: lab.constraints.map((c) => ({
        id: c.id,
        code: c.code,
        description: c.description,
        deduction: c.deduction,
      })),
    };
  }

  async getTaLab(token: string, labId: string): Promise<TaLabDetail> {
    const instance = `/labs/${labId}`;
    const user = this.authenticate(token, instance);
    if (user.role !== 'TA' && user.role !== 'ADMIN') {
      throw problemError(
        403,
        'forbidden',
        'Forbidden',
        'Chỉ Trợ giảng hoặc Admin được xem cấu hình đầy đủ của bài Lab.',
        instance,
      );
    }
    const lab = this.getLabOrThrow(labId, instance);
    this.ensureClassAccess(user, lab.classId, instance);
    return structuredClone(lab);
  }

  async createSubmission(
    token: string,
    labId: string,
    input: CreateSubmissionInput,
    idempotencyKey: string,
  ): Promise<SubmissionAcceptedDto> {
    const instance = `/labs/${labId}/submissions`;
    const user = this.authenticate(token, instance);

    if (user.role !== 'STUDENT') {
      throw problemError(
        403,
        'forbidden',
        'Forbidden',
        'Chỉ sinh viên ghi danh trong lớp mới được nộp mã nguồn.',
        instance,
      );
    }

    const lab = this.getLabOrThrow(labId, instance);
    this.ensureClassAccess(user, lab.classId, instance);

    if (!isValidUuidV4(idempotencyKey)) {
      throw problemError(
        400,
        'bad-request',
        'Bad Request',
        "Header 'Idempotency-Key' bắt buộc phải là UUID v4 hợp lệ.",
        instance,
      );
    }

    if (!input.code || input.code.trim().length === 0) {
      throw problemError(
        400,
        'bad-request',
        'Bad Request',
        'Mã nguồn C++ không được để trống hoặc chỉ chứa khoảng trắng.',
        instance,
      );
    }

    const byteLength = utf8ByteLength(input.code);
    if (byteLength > MAX_CPP_CODE_BYTES) {
      throw problemError(
        400,
        'bad-request',
        'Bad Request',
        `Mã nguồn vượt quá giới hạn 64 KB (hiện tại: ${byteLength} bytes).`,
        instance,
      );
    }

    const nowMs = this.nowProvider();
    if (lab.openedAt && nowMs < new Date(lab.openedAt).getTime()) {
      throw problemError(
        409,
        'lab-not-open',
        'Conflict',
        'Bài Lab chưa tới thời điểm mở nộp (FAQ-03).',
        instance,
      );
    }

    if (nowMs > new Date(lab.deadline).getTime()) {
      throw problemError(
        409,
        'deadline-passed',
        'Conflict',
        'Đã quá hạn nộp của bài Lab này.',
        instance,
      );
    }

    // Scoped idempotency key per (studentId, labId, key) — AGENTS.md §4.2
    const compositeKey = `${user.id}:${labId}:${idempotencyKey}`;
    const existing = this.idempotencyStore.get(compositeKey);
    if (existing) {
      if (existing.code !== input.code) {
        throw problemError(
          409,
          'idempotency-conflict',
          'Conflict',
          'Idempotency-Key này đã được dùng với nội dung mã nguồn khác.',
          instance,
        );
      }
      return { ...existing.response };
    }

    if (this.failNextSubmitCount > 0) {
      this.failNextSubmitCount -= 1;
      throw problemError(
        500,
        'internal-server-error',
        'Internal Server Error',
        'Lỗi tạm thời từ máy chủ. Vui lòng thử gửi lại với cùng Idempotency-Key.',
        instance,
      );
    }

    // Clear previous counted flag for this student on this lab (FAQ-04)
    for (const prev of this.submissions) {
      if (prev.labId === labId && prev.studentId === user.id) {
        prev.isCountedForGrade = false;
      }
    }

    const subId = `sub_${++this.nextIdSeq}`;
    const submittedAt = new Date().toISOString();
    const record: MockInternalSubmission = {
      id: subId,
      labId,
      studentId: user.id,
      studentName: user.displayName,
      code: input.code,
      submittedAt,
      idempotencyKey,
      status: 'QUEUED',
      overallVerdict: null,
      compileOutput: null,
      maxTimeMs: null,
      maxMemoryKb: null,
      isCountedForGrade: true,
      internalTestRuns: [],
      checkerStatus: 'PENDING',
      queueBucket: 'PASS_SAMPLE_10PCT',
      constraintVerdicts: [],
    };
    this.submissions.unshift(record);

    const response: SubmissionAcceptedDto = {
      id: subId,
      labId,
      studentId: user.id,
      status: 'QUEUED',
      submittedAt,
      idempotencyKey,
    };
    this.idempotencyStore.set(compositeKey, {
      key: idempotencyKey,
      studentId: user.id,
      labId,
      code: input.code,
      response,
    });

    const finalizeSubmission = () => {
      const hasMain = record.code.includes('main(') || record.code.includes('main (');
      let overall: JudgeVerdict = 'AC';
      let compileOutput: string | null = null;

      if (!hasMain || record.code.includes('SYNTAX_ERROR')) {
        overall = 'CE';
        compileOutput = 'solution.cpp: error: expected valid C++17 main() entry point.';
      } else if (record.code.includes('MOCK_TLE')) {
        overall = 'TLE';
      } else if (record.code.includes('MOCK_WA')) {
        overall = 'WA';
      }

      record.status = 'COMPLETED';
      record.overallVerdict = overall;
      record.compileOutput = compileOutput;
      record.maxTimeMs =
        overall === 'CE' ? null : overall === 'TLE' ? lab.cpuTimeLimitSec * 1000 : 28;
      record.maxMemoryKb = overall === 'CE' ? null : 3960;
      record.internalTestRuns =
        overall === 'CE'
          ? []
          : lab.testCases.map((tc, idx) => ({
              ordinal: tc.ordinal,
              verdict: overall === 'AC' ? 'AC' : idx === lab.testCases.length - 1 ? overall : 'AC',
              timeMs: 6 + idx * 4,
              input: tc.input,
              expectedOutput: tc.expectedOutput,
              actualOutput: overall === 'AC' ? tc.expectedOutput : 'MISMATCH',
            }));

      if (overall === 'AC') {
        const checked = evaluateMockConstraints(record.code, lab);
        record.checkerStatus = 'COMPLETED';
        record.queueBucket = checked.bucket;
        record.constraintVerdicts = checked.verdicts.map((cv) => ({
          ...cv,
          findingId: `fnd_${record.id}_${cv.code}`,
          reviewStatus:
            cv.verdict === 'violation' ||
            cv.verdict === 'unsure' ||
            checked.bucket === 'PASS_SAMPLE_10PCT'
              ? 'PENDING_REVIEW'
              : 'NOT_QUEUED',
          taDecision: null,
          taDeduction: null,
          taEvidence: null,
          taReason: null,
          reviewedBy: null,
          reviewedAt: null,
        }));
      } else {
        record.checkerStatus = 'COMPLETED';
        record.constraintVerdicts = [];
      }
    };

    if (this.judgeStepDelayMs <= 0) {
      finalizeSubmission();
    } else {
      setTimeout(() => {
        record.status = 'JUDGING';
      }, this.judgeStepDelayMs);
      setTimeout(() => {
        finalizeSubmission();
      }, this.judgeStepDelayMs * 2);
    }

    return response;
  }

  async listMySubmissions(
    token: string,
    labId: string,
  ): Promise<PaginatedResponse<StudentSubmissionSummary>> {
    const instance = `/labs/${labId}/submissions/me`;
    const user = this.authenticate(token, instance);
    const lab = this.getLabOrThrow(labId, instance);
    this.ensureClassAccess(user, lab.classId, instance);

    const mine = this.submissions
      .filter((s) => s.labId === labId && s.studentId === user.id)
      .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt))
      .map((s) => ({
        id: s.id,
        labId: s.labId,
        submittedAt: s.submittedAt,
        status: s.status,
        overallVerdict: s.overallVerdict,
        passedTests: s.internalTestRuns.filter((t) => t.verdict === 'AC').length,
        totalTests: lab.testCases.length,
        maxTimeMs: s.maxTimeMs,
        maxMemoryKb: s.maxMemoryKb,
        isCountedForGrade: s.isCountedForGrade,
      }));

    return { items: mine, nextCursor: null };
  }

  async getStudentSubmission(token: string, submissionId: string): Promise<StudentSubmissionView> {
    const instance = `/submissions/${submissionId}`;
    const user = this.authenticate(token, instance);
    const sub = this.submissions.find((s) => s.id === submissionId);
    if (!sub) {
      throw problemError(
        404,
        'not-found',
        'Not Found',
        `Không tìm thấy bài nộp '${submissionId}'.`,
        instance,
      );
    }
    const lab = this.getLabOrThrow(sub.labId, instance);
    this.ensureClassAccess(user, lab.classId, instance);
    if (user.role === 'STUDENT' && sub.studentId !== user.id) {
      throw problemError(
        403,
        'forbidden',
        'Forbidden',
        'Bạn không thể xem bài nộp của sinh viên khác.',
        instance,
      );
    }

    // STRICT FAQ-02 & FAQ-08 PROJECTION:
    // Strip test inputs/outputs AND strip all constraintVerdicts/evidence/unsureReason before Publish.
    let publishedGrade: PublishedGradeView | null = null;
    if (lab.publishedAt) {
      const confirmedDeductions = sub.constraintVerdicts
        .filter((cv) => cv.reviewStatus === 'APPROVED_VIOLATION' && cv.taDecision === 'VIOLATION')
        .map((cv) => {
          const ev =
            cv.taEvidence && cv.taEvidence.length > 0
              ? cv.taEvidence
              : cv.evidence.map((span) => ({ line: span.lineStart, text: span.snippet }));
          return {
            findingId: cv.findingId ?? `fnd_${sub.id}_${cv.code}`,
            constraintCode: cv.code,
            description: cv.description,
            deduction: cv.taDeduction ?? cv.taConfiguredDeduction,
            evidenceLines: ev.map((e) => e.line),
            evidence: ev,
            taNote: cv.taReason ?? undefined,
          };
        });
      const rawScore = sub.overallVerdict === 'AC' ? 10 : 0;
      const totalDeductions = confirmedDeductions.reduce((sum, item) => sum + item.deduction, 0);
      const hasManualScore = sub.manualScore !== null && sub.manualScore !== undefined;
      const formulaScore =
        sub.overallVerdict === 'AC'
          ? Math.max(0, Math.round((10 - totalDeductions) * 100) / 100)
          : 0;
      publishedGrade = {
        rawScore,
        totalDeductions,
        finalScore: hasManualScore ? sub.manualScore! : formulaScore,
        publishedAt: lab.publishedAt,
        manualScore: hasManualScore ? sub.manualScore! : null,
        manualScoreReason: hasManualScore ? (sub.manualScoreReason ?? null) : null,
        confirmedDeductions,
        appeals: this.appeals
          .filter((a) => a.submissionId === sub.id)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
          .map((a) => ({ ...a, evidence: a.evidence.map((e) => ({ ...e })) })),
        scoreAdjustments: (sub.scoreAdjustments ?? []).map((adj) => ({ ...adj })),
      };
    }

    return {
      id: sub.id,
      labId: sub.labId,
      studentId: sub.studentId,
      submittedAt: sub.submittedAt,
      status: sub.status,
      overallVerdict: sub.overallVerdict,
      passedTests: sub.internalTestRuns.filter((t) => t.verdict === 'AC').length,
      totalTests: lab.testCases.length,
      maxTimeMs: sub.maxTimeMs,
      maxMemoryKb: sub.maxMemoryKb,
      isCountedForGrade: sub.isCountedForGrade,
      code: sub.code,
      compileOutput: sub.compileOutput,
      testVerdicts: sub.internalTestRuns.map((t) => ({
        ordinal: t.ordinal,
        verdict: t.verdict,
        timeMs: t.timeMs,
      })),
      publishedGrade,
    };
  }

  async getSubmissionSource(token: string, submissionId: string): Promise<SubmissionSourceView> {
    const instance = `/submissions/${submissionId}/source`;
    const user = this.authenticate(token, instance);
    const sub = this.submissions.find((s) => s.id === submissionId);
    if (!sub) {
      throw problemError(
        404,
        'not-found',
        'Not Found',
        `Không tìm thấy bài nộp '${submissionId}'.`,
        instance,
      );
    }
    const lab = this.getLabOrThrow(sub.labId, instance);
    this.ensureClassAccess(user, lab.classId, instance);
    if (user.role === 'STUDENT' && sub.studentId !== user.id) {
      throw problemError(
        403,
        'forbidden',
        'Forbidden',
        'Bạn không thể xem mã nguồn bài nộp của sinh viên khác.',
        instance,
      );
    }
    return {
      submissionId: sub.id,
      labId: sub.labId,
      studentId: sub.studentId,
      code: sub.code,
      submittedAt: sub.submittedAt,
    };
  }

  subscribeSubmissionEvents(
    token: string,
    submissionId: string,
    handlers: SubmissionEventHandlers,
  ): SubmissionEventSubscription {
    let closed = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    let lastFingerprint = '';

    const close = () => {
      closed = true;
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    };

    const emitSnapshotOrUpdate = async (isInitial: boolean) => {
      if (closed) return;
      try {
        const view = await this.getStudentSubmission(token, submissionId);
        if (closed) return;
        const fingerprint = JSON.stringify({
          status: view.status,
          overallVerdict: view.overallVerdict,
          passedTests: view.passedTests,
          testVerdicts: view.testVerdicts,
        });
        const isTerminal = view.status === 'COMPLETED' || view.status === 'JUDGE_ERROR';
        if (isInitial) {
          lastFingerprint = fingerprint;
          handlers.onUpdate(view, 'snapshot');
          if (isTerminal) {
            handlers.onDone?.(view);
            close();
          }
          return;
        }
        if (fingerprint !== lastFingerprint) {
          lastFingerprint = fingerprint;
          handlers.onUpdate(view, 'update');
        }
        if (isTerminal) {
          handlers.onDone?.(view);
          close();
        }
      } catch (err) {
        if (!closed) {
          handlers.onError?.(err);
          close();
        }
      }
    };

    void emitSnapshotOrUpdate(true).then(() => {
      if (closed) return;
      const intervalMs = Math.max(40, Math.min(250, this.judgeStepDelayMs || 40));
      timer = setInterval(() => {
        void emitSnapshotOrUpdate(false);
      }, intervalMs);
    });

    return { close };
  }

  async listLabSubmissions(
    token: string,
    labId: string,
  ): Promise<{ labId: string; isPublished: boolean; submissions: LabSubmissionLookupItem[] }> {
    const instance = `/labs/${labId}/submissions`;
    const user = this.authenticate(token, instance);
    const lab = this.getLabOrThrow(labId, instance);
    this.ensureClassAccess(user, lab.classId, instance);

    const visible = this.submissions
      .filter((s) => s.labId === labId)
      .filter((s) => (user.role === 'STUDENT' ? s.studentId === user.id : true))
      .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt))
      .map<LabSubmissionLookupItem>((s) => ({
        id: s.id,
        labId: s.labId,
        studentId: s.studentId,
        studentName: s.studentName,
        status: s.status,
        overallVerdict: s.overallVerdict,
        passedTests: s.internalTestRuns.filter((t) => t.verdict === 'AC').length,
        totalTests: lab.testCases.length,
        maxTimeMs: s.maxTimeMs,
        maxMemoryKb: s.maxMemoryKb,
        isCountedForGrade: s.isCountedForGrade,
        submittedAt: s.submittedAt,
      }));

    return {
      labId: lab.id,
      isPublished: Boolean(lab.publishedAt),
      submissions: visible,
    };
  }

  async listReviewQueue(
    token: string,
    labId: string,
    query: ReviewQueueQuery,
  ): Promise<ReviewQueuePageResult> {
    const instance = `/labs/${labId}/review-queue`;
    const user = this.authenticate(token, instance);
    if (user.role !== 'TA') {
      throw problemError(
        403,
        'forbidden',
        'Forbidden',
        'Chỉ Trợ giảng của lớp mới có quyền truy cập Hàng chờ Soát Ràng buộc (FAQ-08).',
        instance,
      );
    }
    const lab = this.getLabOrThrow(labId, instance);
    this.ensureClassAccess(user, lab.classId, instance);

    const priorityOrder: Record<ReviewQueueBucket, number> = {
      HARD_RULE_VIOLATION: 1,
      LLM_VIOLATION: 2,
      UNSURE: 3,
      PASS_SAMPLE_10PCT: 4,
    };

    const labelByBucket: Record<ReviewQueueBucket, string> = {
      HARD_RULE_VIOLATION: 'Vi phạm quy tắc cứng',
      LLM_VIOLATION: 'LLM đề xuất vi phạm',
      UNSURE: 'Không chắc chắn (Unsure)',
      PASS_SAMPLE_10PCT: 'Đạt (Mẫu đối chứng 10%)',
    };

    const matchesBucket = (
      cv: ConstraintVerdictDetail,
      targetBucket: ReviewQueueBucket,
    ): boolean => {
      if (targetBucket === 'HARD_RULE_VIOLATION') {
        return cv.source === 'HARD_RULE' && cv.verdict === 'violation';
      }
      if (targetBucket === 'LLM_VIOLATION') {
        return cv.source === 'LLM' && cv.verdict === 'violation';
      }
      if (targetBucket === 'UNSURE') {
        return cv.verdict === 'unsure';
      }
      return cv.verdict === 'pass';
    };

    const scopedSubs = this.submissions
      .filter((s) => s.labId === labId && s.overallVerdict === 'AC')
      .filter((s) => (query.scope === 'counted' ? s.isCountedForGrade : true));

    const activeBucket = query.bucket && query.bucket !== 'ALL' ? query.bucket : null;

    const findings: ReviewQueueFindingItem[] = scopedSubs.flatMap((s) =>
      s.constraintVerdicts
        .filter((cv) =>
          query.scope === 'counted'
            ? cv.verdict === 'violation' ||
              cv.verdict === 'unsure' ||
              Boolean(cv.isSampledPass) ||
              (cv.reviewStatus !== undefined && cv.reviewStatus !== 'NOT_QUEUED')
            : true,
        )
        .filter((cv) => (activeBucket ? matchesBucket(cv, activeBucket) : true))
        .map<ReviewQueueFindingItem>((cv) => ({
          findingId: cv.findingId ?? `fnd_${s.id}_${cv.code}`,
          submissionId: s.id,
          studentId: s.studentId,
          studentName: s.studentName,
          submittedAt: s.submittedAt,
          isCountedForGrade: s.isCountedForGrade,
          constraintId: cv.constraintId,
          constraintCode: cv.code,
          constraintText: cv.description,
          configuredDeduction: cv.taConfiguredDeduction,
          proposedDeduction: cv.proposedDeduction,
          source: cv.source,
          verdict: cv.verdict,
          unsureReason: cv.unsureReason,
          evidence: cv.evidence.map((ev) => ({ line: ev.lineStart, text: ev.snippet })),
          reason: cv.rationale || null,
          isSampledPass: Boolean(cv.isSampledPass),
          reviewStatus: cv.reviewStatus ?? 'PENDING_REVIEW',
          taDecision: cv.taDecision ?? null,
          taDeduction: cv.taDeduction ?? null,
        })),
    );

    const matchingSubIds = new Set(findings.map((f) => f.submissionId));

    const filtered = scopedSubs
      .filter((s) =>
        !activeBucket ? true : s.queueBucket === activeBucket || matchingSubIds.has(s.id),
      )
      .sort((a, b) => {
        const diff = priorityOrder[a.queueBucket] - priorityOrder[b.queueBucket];
        if (diff !== 0) return diff;
        return b.submittedAt.localeCompare(a.submittedAt);
      })
      .map<ReviewQueueItem>((s) => ({
        submissionId: s.id,
        labId: s.labId,
        studentId: s.studentId,
        studentName: s.studentName,
        submittedAt: s.submittedAt,
        isCountedForGrade: s.isCountedForGrade,
        overallVerdict: s.overallVerdict ?? 'AC',
        checkerStatus: s.checkerStatus,
        queueBucket: s.queueBucket,
        summaryLabel: labelByBucket[s.queueBucket],
        violationCount: s.constraintVerdicts.filter((v) => v.verdict === 'violation').length,
        unsureCount: s.constraintVerdicts.filter((v) => v.verdict === 'unsure').length,
        maxTimeMs: s.maxTimeMs,
        maxMemoryKb: s.maxMemoryKb,
      }));

    const pendingReviewCount = scopedSubs.reduce(
      (sum, s) =>
        sum + s.constraintVerdicts.filter((cv) => cv.reviewStatus === 'PENDING_REVIEW').length,
      0,
    );

    const pendingHardRuleCount = this.submissions
      .filter((s) => s.labId === labId && s.overallVerdict === 'AC' && s.isCountedForGrade)
      .reduce(
        (sum, s) =>
          sum +
          s.constraintVerdicts.filter(
            (cv) =>
              cv.source === 'HARD_RULE' &&
              cv.verdict === 'violation' &&
              cv.reviewStatus === 'PENDING_REVIEW',
          ).length,
        0,
      );

    return {
      items: filtered,
      findings,
      nextCursor: null,
      labTitle: lab.title,
      isPublished: Boolean(lab.publishedAt),
      publishedAt: lab.publishedAt,
      pendingReviewCount,
      pendingHardRuleCount,
    };
  }

  async getTaSubmissionReview(
    token: string,
    submissionId: string,
  ): Promise<TaSubmissionReviewView> {
    const instance = `/submissions/${submissionId}`;
    const user = this.authenticate(token, instance);
    if (user.role !== 'TA') {
      throw problemError(
        403,
        'forbidden',
        'Forbidden',
        'Chỉ Trợ giảng của lớp mới có quyền xem hàng chờ duyệt và bằng chứng soát ràng buộc (FAQ-08).',
        instance,
      );
    }
    const sub = this.submissions.find((s) => s.id === submissionId);
    if (!sub) {
      throw problemError(
        404,
        'not-found',
        'Not Found',
        `Không tìm thấy bài nộp '${submissionId}'.`,
        instance,
      );
    }
    const lab = this.getLabOrThrow(sub.labId, instance);
    this.ensureClassAccess(user, lab.classId, instance);

    return {
      submissionId: sub.id,
      labId: sub.labId,
      labTitle: lab.title,
      publishedAt: lab.publishedAt,
      studentId: sub.studentId,
      studentName: sub.studentName,
      submittedAt: sub.submittedAt,
      isCountedForGrade: sub.isCountedForGrade,
      overallVerdict: sub.overallVerdict ?? 'AC',
      passedTests: sub.internalTestRuns.filter((t) => t.verdict === 'AC').length,
      totalTests: lab.testCases.length,
      maxTimeMs: sub.maxTimeMs,
      maxMemoryKb: sub.maxMemoryKb,
      code: sub.code,
      compileOutput: sub.compileOutput,
      manualScore: sub.manualScore ?? null,
      manualScoreReason: sub.manualScoreReason ?? null,
      manualScoredBy: sub.manualScoredBy ?? null,
      manualScoredAt: sub.manualScoredAt ?? null,
      testVerdicts: sub.internalTestRuns.map((t) => ({
        ordinal: t.ordinal,
        verdict: t.verdict,
        timeMs: t.timeMs,
      })),
      checkerStatus: sub.checkerStatus,
      queueBucket: sub.queueBucket,
      constraintVerdicts: structuredClone(sub.constraintVerdicts),
    };
  }

  async reviewFinding(
    token: string,
    labId: string,
    submissionId: string,
    findingId: string,
    input: TaReviewDecisionInput,
  ): Promise<ConstraintVerdictDetail> {
    const instance = `/labs/${labId}/submissions/${submissionId}/findings/${findingId}`;
    const user = this.authenticate(token, instance);
    if (user.role !== 'TA') {
      throw problemError(
        403,
        'forbidden',
        'Forbidden',
        'Chỉ Trợ giảng của lớp mới có quyền duyệt ràng buộc.',
        instance,
      );
    }
    const lab = this.getLabOrThrow(labId, instance);
    this.ensureClassAccess(user, lab.classId, instance);

    if (lab.publishedAt && (!input.reason || input.reason.trim().length === 0)) {
      throw problemError(
        400,
        'bad-request',
        'Bad Request',
        'Modifying a review decision after Publish requires a non-empty reason (FAQ-12).',
        instance,
      );
    }
    if (input.decision === 'VIOLATION' && (!input.evidence || input.evidence.length === 0)) {
      throw problemError(
        400,
        'bad-request',
        'Bad Request',
        'Selecting VIOLATION requires at least one evidence line (FAQ-09).',
        instance,
      );
    }

    const sub = this.submissions.find((s) => s.id === submissionId && s.labId === labId);
    if (!sub) {
      throw problemError(
        404,
        'not-found',
        'Not Found',
        `Submission '${submissionId}' was not found in lab '${labId}'.`,
        instance,
      );
    }
    const target = sub.constraintVerdicts.find((cv) => cv.findingId === findingId);
    if (!target) {
      throw problemError(
        404,
        'not-found',
        'Not Found',
        `Constraint finding '${findingId}' was not found.`,
        instance,
      );
    }

    const effectiveDeduction =
      input.decision === 'VIOLATION' ? (input.deduction ?? target.taConfiguredDeduction) : 0;
    if (
      input.decision === 'VIOLATION' &&
      effectiveDeduction !== target.taConfiguredDeduction &&
      (!input.reason || input.reason.trim().length === 0)
    ) {
      throw problemError(
        400,
        'bad-request',
        'Bad Request',
        'Thay đổi mức trừ khác với mức cấu hình của bài Lab bắt buộc phải có lý do ghi chú (FAQ-11).',
        instance,
        [{ field: 'reason', message: 'Bắt buộc nhập lý do khi thay đổi mức trừ mặc định.' }],
      );
    }

    target.reviewStatus = input.decision === 'VIOLATION' ? 'APPROVED_VIOLATION' : 'DISMISSED_PASS';
    target.taDecision = input.decision;
    target.taDeduction = effectiveDeduction;
    target.taEvidence = input.evidence ? input.evidence.map((e) => ({ ...e })) : null;
    target.taReason = input.reason ?? null;
    target.reviewedBy = user.id;
    target.reviewedAt = new Date(this.nowProvider()).toISOString();

    if (lab.publishedAt && input.reason && input.reason.trim().length > 0) {
      const adj: StudentScoreAdjustmentItem = {
        id: `aud_${++this.nextIdSeq}`,
        type: 'FINDING_UPDATE',
        constraintCode: target.code,
        previousScore: null,
        newScore: null,
        decision: input.decision,
        deduction: effectiveDeduction,
        reason: input.reason.trim(),
        adjustedAt: target.reviewedAt,
      };
      sub.scoreAdjustments = [adj, ...(sub.scoreAdjustments ?? [])];
    }

    return structuredClone(target);
  }

  async setSubmissionManualScore(
    token: string,
    labId: string,
    submissionId: string,
    score: number | null,
    reason: string,
  ): Promise<SetManualScoreResult> {
    const instance = `/labs/${labId}/submissions/${submissionId}/manual-score`;
    const user = this.authenticate(token, instance);
    if (user.role !== 'TA') {
      throw problemError(
        403,
        'forbidden',
        'Forbidden',
        'Chỉ Trợ giảng phụ trách lớp mới có quyền chỉnh điểm tay từng bài.',
        instance,
      );
    }
    const lab = this.getLabOrThrow(labId, instance);
    this.ensureClassAccess(user, lab.classId, instance);

    const errors: FieldValidationError[] = [];
    if (
      score !== null &&
      (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 10)
    ) {
      errors.push({
        field: 'score',
        message: 'Điểm chỉnh tay phải nằm trong khoảng từ 0 đến 10 (hoặc null để gỡ).',
      });
    }
    const trimmedReason = reason.trim();
    if (!trimmedReason) {
      errors.push({
        field: 'reason',
        message: 'Chỉnh điểm tay từng bài bắt buộc phải có lý do ghi chú (FAQ-04, FAQ-12).',
      });
    }
    if (errors.length > 0) {
      throw problemError(400, 'bad-request', 'Bad Request', errors[0].message, instance, errors);
    }

    const sub = this.submissions.find((s) => s.id === submissionId && s.labId === labId);
    if (!sub) {
      throw problemError(
        404,
        'not-found',
        'Not Found',
        `Không tìm thấy bài nộp '${submissionId}' trong bài Lab '${labId}'.`,
        instance,
      );
    }

    const approvedTotal = sub.constraintVerdicts
      .filter((cv) => cv.reviewStatus === 'APPROVED_VIOLATION' && cv.taDecision === 'VIOLATION')
      .reduce((sum, cv) => sum + (cv.taDeduction ?? cv.taConfiguredDeduction), 0);
    const formulaScore =
      sub.overallVerdict === 'AC' ? Math.max(0, Math.round((10 - approvedTotal) * 100) / 100) : 0;
    const previousScore =
      sub.manualScore !== null && sub.manualScore !== undefined ? sub.manualScore : formulaScore;

    const nowIso = new Date(this.nowProvider()).toISOString();
    if (score !== null) {
      sub.manualScore = Math.round(score * 100) / 100;
      sub.manualScoreReason = trimmedReason;
      sub.manualScoredBy = user.id;
      sub.manualScoredAt = nowIso;
    } else {
      sub.manualScore = null;
      sub.manualScoreReason = null;
      sub.manualScoredBy = null;
      sub.manualScoredAt = null;
    }

    const finalScore = sub.manualScore !== null ? sub.manualScore : formulaScore;
    if (lab.publishedAt) {
      const adj: StudentScoreAdjustmentItem = {
        id: `aud_${++this.nextIdSeq}`,
        type: 'MANUAL_SCORE',
        constraintCode: null,
        previousScore,
        newScore: finalScore,
        decision: null,
        deduction: null,
        reason: trimmedReason,
        adjustedAt: nowIso,
      };
      sub.scoreAdjustments = [adj, ...(sub.scoreAdjustments ?? [])];
    }

    return {
      submissionId: sub.id,
      labId: sub.labId,
      manualScore: sub.manualScore ?? null,
      manualScoreReason: sub.manualScoreReason ?? null,
      manualScoredBy: sub.manualScoredBy ?? null,
      manualScoredAt: sub.manualScoredAt ?? null,
      finalScore,
    };
  }

  async bulkApproveHardRuleViolations(
    token: string,
    labId: string,
    input: BulkApproveHardRuleInput = {},
  ): Promise<BulkApproveHardRuleResult> {
    const instance = `/labs/${labId}/review-queue/bulk-approve-hard-rule`;
    const user = this.authenticate(token, instance);
    if (user.role !== 'TA') {
      throw problemError(
        403,
        'forbidden',
        'Forbidden',
        'Chỉ Trợ giảng phụ trách lớp mới có quyền duyệt nhóm vi phạm quy tắc cứng.',
        instance,
      );
    }
    const lab = this.getLabOrThrow(labId, instance);
    this.ensureClassAccess(user, lab.classId, instance);

    const filterCode = input.constraintCode?.trim() || null;
    const reasonText =
      input.reason?.trim() || 'Bulk-approved deterministic HARD_RULE violation by TA.';
    const nowIso = new Date(this.nowProvider()).toISOString();
    const findingIds: string[] = [];

    for (const sub of this.submissions) {
      if (sub.labId !== labId || sub.overallVerdict !== 'AC' || !sub.isCountedForGrade) {
        continue;
      }
      for (const cv of sub.constraintVerdicts) {
        // Proposal §2.5 & Syllabus Rule: STRICTLY HARD_RULE violations only — NEVER LLM or unsure!
        if (
          cv.source !== 'HARD_RULE' ||
          cv.verdict !== 'violation' ||
          cv.reviewStatus !== 'PENDING_REVIEW'
        ) {
          continue;
        }
        if (filterCode && cv.code !== filterCode) {
          continue;
        }
        cv.reviewStatus = 'APPROVED_VIOLATION';
        cv.taDecision = 'VIOLATION';
        cv.taDeduction = cv.taConfiguredDeduction;
        cv.taEvidence = cv.evidence.map((e) => ({ line: e.lineStart, text: e.snippet }));
        cv.taReason = reasonText;
        cv.reviewedBy = user.id;
        cv.reviewedAt = nowIso;
        if (cv.findingId) {
          findingIds.push(cv.findingId);
        }
      }
    }

    return {
      labId,
      approvedCount: findingIds.length,
      findingIds,
    };
  }

  async publishLab(token: string, labId: string): Promise<PublishLabResult> {
    const instance = `/labs/${labId}/publish`;
    const user = this.authenticate(token, instance);
    if (user.role !== 'TA') {
      throw problemError(
        403,
        'forbidden',
        'Forbidden',
        'Chỉ Trợ giảng của lớp mới có quyền công bố điểm Lab.',
        instance,
      );
    }
    const lab = this.getLabOrThrow(labId, instance);
    this.ensureClassAccess(user, lab.classId, instance);

    if (lab.publishedAt) {
      return { labId: lab.id, isPublished: true, publishedAt: lab.publishedAt };
    }
    const nowMs = this.nowProvider();
    if (nowMs < Date.parse(lab.deadline)) {
      throw problemError(
        409,
        'conflict',
        'Conflict',
        'Cannot publish grades before the lab deadline has passed (FAQ-12).',
        instance,
      );
    }

    const countingSubs = this.submissions.filter((s) => s.labId === labId && s.isCountedForGrade);
    const unjudgedCount = countingSubs.filter((s) => s.status !== 'COMPLETED').length;
    if (unjudgedCount > 0) {
      throw problemError(
        409,
        'conflict',
        'Conflict',
        `Cannot publish grades while ${unjudgedCount} counted submission(s) have not finished judging (FAQ-03, FAQ-12).`,
        instance,
      );
    }
    const pendingCount = countingSubs.reduce(
      (sum, s) =>
        sum + s.constraintVerdicts.filter((cv) => cv.reviewStatus === 'PENDING_REVIEW').length,
      0,
    );
    if (pendingCount > 0) {
      throw problemError(
        409,
        'conflict',
        'Conflict',
        `Cannot publish grades while ${pendingCount} review item(s) remain PENDING_REVIEW (FAQ-12).`,
        instance,
      );
    }

    lab.publishedAt = new Date(nowMs).toISOString();
    return { labId: lab.id, isPublished: true, publishedAt: lab.publishedAt };
  }

  async submitGradeAppeal(
    token: string,
    labId: string,
    submissionId: string,
    findingId: string,
    reason: string,
  ): Promise<GradeAppealItem> {
    const instance = `/labs/${labId}/submissions/${submissionId}/findings/${findingId}/appeals`;
    const user = this.authenticate(token, instance);
    if (user.role !== 'STUDENT') {
      throw problemError(
        403,
        'forbidden',
        'Forbidden',
        'Chỉ sinh viên mới được gửi khiếu nại khoản trừ (FAQ-13).',
        instance,
      );
    }
    const lab = this.getLabOrThrow(labId, instance);
    this.ensureClassAccess(user, lab.classId, instance);
    const trimmed = reason.trim();
    if (trimmed.length === 0) {
      throw problemError(
        400,
        'bad-request',
        'Bad Request',
        'Vui lòng nhập ít nhất một câu giải thích lý do khiếu nại (FAQ-13).',
        instance,
        [{ field: 'reason', message: 'Lý do khiếu nại không được để trống.' }],
      );
    }
    if (!lab.publishedAt) {
      throw problemError(
        409,
        'lab-not-published',
        'Conflict',
        'Chỉ được gửi khiếu nại sau khi điểm bài Lab đã được công bố (FAQ-13).',
        instance,
      );
    }
    const nowMs = this.nowProvider();
    if (nowMs > Date.parse(lab.publishedAt) + 7 * 24 * 60 * 60 * 1000) {
      throw problemError(
        409,
        'appeal-window-expired',
        'Conflict',
        'Đã quá thời hạn khiếu nại 7 ngày kể từ lúc công bố điểm (FAQ-13).',
        instance,
      );
    }

    const sub = this.submissions.find((s) => s.id === submissionId && s.labId === labId);
    if (!sub) {
      throw problemError(
        404,
        'not-found',
        'Not Found',
        `Không tìm thấy bài nộp '${submissionId}'.`,
        instance,
      );
    }
    if (sub.studentId !== user.id) {
      throw problemError(
        403,
        'forbidden',
        'Forbidden',
        'Bạn chỉ có thể khiếu nại khoản trừ của bài nộp của chính mình.',
        instance,
      );
    }
    if (!sub.isCountedForGrade || sub.overallVerdict !== 'AC') {
      throw problemError(
        409,
        'appeal-not-eligible',
        'Conflict',
        'Chỉ khiếu nại khoản trừ ràng buộc trên bài tính điểm đạt AC (FAQ-13).',
        instance,
      );
    }

    const finding = sub.constraintVerdicts.find(
      (cv) => (cv.findingId ?? `fnd_${sub.id}_${cv.code}`) === findingId,
    );
    if (!finding) {
      throw problemError(
        404,
        'not-found',
        'Not Found',
        `Không tìm thấy mục đánh giá '${findingId}'.`,
        instance,
      );
    }
    if (finding.reviewStatus !== 'APPROVED_VIOLATION' || finding.taDecision !== 'VIOLATION') {
      throw problemError(
        409,
        'finding-not-deducted',
        'Conflict',
        'Mục này không phải là khoản trừ đang được áp dụng (FAQ-13).',
        instance,
      );
    }
    if (this.appeals.some((a) => a.findingId === findingId)) {
      throw problemError(
        409,
        'appeal-already-exists',
        'Conflict',
        'Khoản trừ này đã được khiếu nại trước đó và không thể mở lại (FAQ-14).',
        instance,
      );
    }

    const ev =
      finding.taEvidence && finding.taEvidence.length > 0
        ? finding.taEvidence.map((e) => ({ ...e }))
        : finding.evidence.map((span) => ({ line: span.lineStart, text: span.snippet }));
    const record: GradeAppealItem = {
      id: `apl_${++this.nextIdSeq}`,
      labId,
      submissionId,
      findingId,
      studentId: user.id,
      studentName: user.displayName,
      constraintCode: finding.code,
      constraintText: finding.description,
      deduction: finding.taDeduction ?? finding.taConfiguredDeduction,
      evidence: ev,
      studentReason: trimmed,
      status: 'PENDING',
      taDecisionReason: null,
      resolvedBy: null,
      resolvedByName: null,
      createdAt: new Date(nowMs).toISOString(),
      resolvedAt: null,
    };
    this.appeals.unshift(record);
    return { ...record, evidence: record.evidence.map((e) => ({ ...e })) };
  }

  async listLabAppeals(
    token: string,
    labId: string,
    status?: GradeAppealStatus | 'ALL',
  ): Promise<LabAppealsResponse> {
    const instance = `/labs/${labId}/appeals`;
    const user = this.authenticate(token, instance);
    if (user.role !== 'TA') {
      throw problemError(
        403,
        'forbidden',
        'Forbidden',
        'Chỉ Trợ giảng phụ trách lớp mới có quyền xem hàng chờ khiếu nại của lớp.',
        instance,
      );
    }
    const lab = this.getLabOrThrow(labId, instance);
    this.ensureClassAccess(user, lab.classId, instance);

    const all = this.appeals.filter((a) => a.labId === labId);
    const pendingCount = all.filter((a) => a.status === 'PENDING').length;
    const filtered = status && status !== 'ALL' ? all.filter((a) => a.status === status) : all;
    const sorted = [...filtered].sort((a, b) => {
      const aRank = a.status === 'PENDING' ? 0 : 1;
      const bRank = b.status === 'PENDING' ? 0 : 1;
      if (aRank !== bRank) return aRank - bRank;
      return b.createdAt.localeCompare(a.createdAt);
    });

    return {
      labId: lab.id,
      labTitle: lab.title,
      isPublished: Boolean(lab.publishedAt),
      publishedAt: lab.publishedAt ?? null,
      pendingCount,
      appeals: sorted.map((a) => ({ ...a, evidence: a.evidence.map((e) => ({ ...e })) })),
    };
  }

  async resolveGradeAppeal(
    token: string,
    labId: string,
    appealId: string,
    decision: 'ACCEPTED' | 'REJECTED',
    reason: string,
  ): Promise<GradeAppealItem> {
    const instance = `/labs/${labId}/appeals/${appealId}`;
    const user = this.authenticate(token, instance);
    if (user.role !== 'TA') {
      throw problemError(
        403,
        'forbidden',
        'Forbidden',
        'Chỉ Trợ giảng phụ trách lớp mới có quyền xử lý khiếu nại.',
        instance,
      );
    }
    const lab = this.getLabOrThrow(labId, instance);
    this.ensureClassAccess(user, lab.classId, instance);

    const trimmed = reason.trim();
    if (trimmed.length === 0) {
      throw problemError(
        400,
        'bad-request',
        'Bad Request',
        'TA bắt buộc phải nhập lý do khi chấp nhận hoặc bác khiếu nại (FAQ-13, FAQ-14).',
        instance,
        [{ field: 'reason', message: 'Lý do phản hồi của TA không được để trống.' }],
      );
    }

    const appeal = this.appeals.find((a) => a.id === appealId && a.labId === labId);
    if (!appeal) {
      throw problemError(
        404,
        'not-found',
        'Not Found',
        `Không tìm thấy khiếu nại '${appealId}'.`,
        instance,
      );
    }
    if (appeal.status !== 'PENDING') {
      throw problemError(
        409,
        'appeal-already-resolved',
        'Conflict',
        'Khiếu nại này đã được giải quyết trước đó (FAQ-14).',
        instance,
      );
    }

    const resolvedAt = new Date(this.nowProvider()).toISOString();
    appeal.status = decision;
    appeal.taDecisionReason = trimmed;
    appeal.resolvedBy = user.id;
    appeal.resolvedByName = user.displayName;
    appeal.resolvedAt = resolvedAt;

    if (decision === 'ACCEPTED') {
      const sub = this.submissions.find((s) => s.id === appeal.submissionId);
      const finding = sub?.constraintVerdicts.find(
        (cv) => (cv.findingId ?? `fnd_${sub.id}_${cv.code}`) === appeal.findingId,
      );
      if (finding) {
        finding.reviewStatus = 'DISMISSED_PASS';
        finding.taDecision = 'PASS';
        finding.taDeduction = 0;
        finding.taReason = trimmed;
        finding.reviewedBy = user.id;
        finding.reviewedAt = resolvedAt;
      }
    }

    return { ...appeal, evidence: appeal.evidence.map((e) => ({ ...e })) };
  }

  async listLabConstraintRevisions(
    token: string,
    labId: string,
  ): Promise<LabConstraintRevisionsResponse> {
    const instance = `/labs/${labId}/constraints/revisions`;
    const user = this.authenticate(token, instance);
    const lab = this.getLabOrThrow(labId, instance);
    this.ensureClassAccess(user, lab.classId, instance);
    return {
      labId: lab.id,
      constraintsUpdatedAt: lab.constraintsUpdatedAt ?? lab.openedAt ?? null,
      revisions: (this.constraintRevisions.get(lab.id) ?? []).map((r) => ({ ...r })),
    };
  }

  async updateLabConstraints(
    token: string,
    labId: string,
    constraints: UpdateLabConstraintItem[],
    reason?: string | null,
  ): Promise<UpdateLabConstraintsResult> {
    const instance = `/labs/${labId}/constraints`;
    const user = this.authenticate(token, instance);
    if (user.role !== 'TA') {
      throw problemError(
        403,
        'forbidden',
        'Forbidden',
        'Chỉ Trợ giảng phụ trách lớp mới được sửa ràng buộc (FAQ-07).',
        instance,
      );
    }
    const lab = this.getLabOrThrow(labId, instance);
    this.ensureClassAccess(user, lab.classId, instance);

    if (lab.publishedAt) {
      throw problemError(
        409,
        'lab-already-published',
        'Conflict',
        'Không thể sửa ràng buộc sau khi điểm bài Lab đã được công bố (FAQ-07).',
        instance,
      );
    }

    const nowMs = this.nowProvider();
    const nowIso = new Date(nowMs).toISOString();
    const isPostOpen = nowMs >= Date.parse(lab.openedAt);
    const cleanReason = reason?.trim() ? reason.trim() : null;

    const existing = lab.constraints;
    const matchedIds = new Set<string>();
    const nextConstraints: TaLabDetail['constraints'] = [];
    const createdRevisions: ConstraintRevisionItem[] = [];
    const modifiedCodes = new Set<string>();

    for (const item of constraints) {
      const code = item.code.trim();
      const desc = item.description.trim();
      if (
        !code ||
        !desc ||
        !Number.isFinite(item.deduction) ||
        item.deduction < 0 ||
        item.deduction > 10
      ) {
        throw problemError(
          400,
          'bad-request',
          'Bad Request',
          'Mỗi ràng buộc cần mã, mô tả không rỗng và mức trừ từ 0 đến 10.',
          instance,
        );
      }

      const found =
        existing.find((c) => !matchedIds.has(c.id) && Boolean(item.id) && c.id === item.id) ??
        existing.find((c) => !matchedIds.has(c.id) && c.code === code);

      if (!found) {
        if (isPostOpen) {
          throw problemError(
            409,
            'constraint-add-forbidden-after-open',
            'Conflict',
            `Không được thêm ràng buộc mới '${code}' sau khi bài Lab đã mở nhận bài (FAQ-07).`,
            instance,
          );
        }
        const newId = `con_${lab.id}_${++this.nextIdSeq}`;
        nextConstraints.push({
          id: newId,
          code,
          type: item.type,
          description: desc,
          patterns: [...item.patterns],
          deduction: item.deduction,
        });
        createdRevisions.push({
          id: `crev_${++this.nextIdSeq}`,
          labId: lab.id,
          constraintId: newId,
          constraintCode: code,
          action: 'CREATE',
          isPostOpen: false,
          previousText: '',
          newText: desc,
          previousDeduction: 0,
          newDeduction: item.deduction,
          changedBy: user.id,
          reason: cleanReason,
          createdAt: nowIso,
        });
        continue;
      }

      matchedIds.add(found.id);
      if (isPostOpen && item.deduction > found.deduction) {
        throw problemError(
          409,
          'constraint-deduction-increase-forbidden',
          'Conflict',
          `Không được tăng mức trừ của ràng buộc '${found.code}' sau khi bài Lab đã mở nhận bài (FAQ-07).`,
          instance,
        );
      }

      const changed =
        found.code !== code ||
        found.description !== desc ||
        found.deduction !== item.deduction ||
        found.type !== item.type ||
        found.patterns.join('|') !== item.patterns.join('|');

      nextConstraints.push({
        id: found.id,
        code,
        type: item.type,
        description: desc,
        patterns: [...item.patterns],
        deduction: item.deduction,
      });

      if (changed) {
        modifiedCodes.add(code);
        createdRevisions.push({
          id: `crev_${++this.nextIdSeq}`,
          labId: lab.id,
          constraintId: found.id,
          constraintCode: code,
          action: 'UPDATE',
          isPostOpen,
          previousText: found.description,
          newText: desc,
          previousDeduction: found.deduction,
          newDeduction: item.deduction,
          changedBy: user.id,
          reason: cleanReason,
          createdAt: nowIso,
        });
      }
    }

    const deletedIds = new Set<string>();
    for (const ex of existing) {
      if (!matchedIds.has(ex.id)) {
        deletedIds.add(ex.id);
        createdRevisions.push({
          id: `crev_${++this.nextIdSeq}`,
          labId: lab.id,
          constraintId: null,
          constraintCode: ex.code,
          action: 'DELETE',
          isPostOpen,
          previousText: ex.description,
          newText: '',
          previousDeduction: ex.deduction,
          newDeduction: 0,
          changedBy: user.id,
          reason: cleanReason,
          createdAt: nowIso,
        });
      }
    }

    let recheckQueuedCount = 0;
    if (createdRevisions.length > 0) {
      lab.constraints = nextConstraints;
      lab.constraintsUpdatedAt = nowIso;
      const prevRevs = this.constraintRevisions.get(lab.id) ?? [];
      this.constraintRevisions.set(lab.id, [...createdRevisions, ...prevRevs]);

      for (const sub of this.submissions) {
        if (sub.labId !== lab.id || sub.overallVerdict !== 'AC') continue;
        if (deletedIds.size > 0) {
          sub.constraintVerdicts = sub.constraintVerdicts.filter(
            (cv) => !deletedIds.has(cv.constraintId),
          );
        }
        if (modifiedCodes.size > 0) {
          const evaluated = evaluateMockConstraints(sub.code, lab);
          sub.queueBucket = evaluated.bucket;
          sub.constraintVerdicts = evaluated.verdicts.map((cv) => ({
            ...cv,
            findingId: `fnd_${sub.id}_${cv.code}`,
            reviewStatus:
              cv.verdict === 'violation' ||
              cv.verdict === 'unsure' ||
              evaluated.bucket === 'PASS_SAMPLE_10PCT'
                ? 'PENDING_REVIEW'
                : 'NOT_QUEUED',
            taDecision: null,
            taDeduction: null,
            taEvidence: null,
            taReason: null,
            reviewedBy: null,
            reviewedAt: null,
          }));
          if (sub.isCountedForGrade) {
            recheckQueuedCount += 1;
          }
        }
      }
    }

    return {
      lab: {
        ...lab,
        constraints: lab.constraints.map((c) => ({ ...c, patterns: [...c.patterns] })),
      },
      revisions: createdRevisions,
      recheckQueuedCount,
    };
  }

  async getAdminObservability(token: string): Promise<AdminObservabilitySnapshot> {
    const instance = '/admin/observability';
    const user = this.authenticate(token, instance);
    if (user.role !== 'ADMIN' && user.role !== 'OBSERVER') {
      throw problemError(
        403,
        'forbidden',
        'Forbidden',
        'Chỉ quản trị viên (ADMIN) hoặc giám sát viên (OBSERVER) mới có quyền xem bảng điều khiển giám sát & chi phí LLM.',
        instance,
      );
    }

    const maxCallsPerLab = 200;
    const maxCostUsdPerLab = 2.0;
    const maxCostUsdTotal = 100.0;

    let judgePending = 0;
    let judgeProcessing = 0;
    let checkPending = 0;
    const verdictBreakdown: Record<JudgeVerdict, number> = {
      AC: 0,
      WA: 0,
      TLE: 0,
      MLE: 0,
      RE: 0,
      CE: 0,
    };
    const sandboxTimes: number[] = [];
    const e2eTimes: number[] = [];
    const llmLatencies: number[] = [];
    let totalJudged = 0;
    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let totalCostUsd = 0;

    const labAgg = new Map<
      string,
      { calls: number; inputTokens: number; outputTokens: number; costUsd: number }
    >();

    let llmViolationReviewed = 0;
    let llmViolationRejectedToPass = 0;
    let llmPassReviewed = 0;
    let llmPassOverriddenToViolation = 0;
    let totalFindings = 0;
    let unsureCount = 0;
    const unsureByReason: Record<UnsureReason, number> = {
      MODEL_UNSURE: 0,
      SCHEMA_INVALID: 0,
      EVIDENCE_MISMATCH: 0,
      TIMEOUT: 0,
      COST_CAP_EXCEEDED: 0,
      MODEL_OFF: 0,
      PROVIDER_ERROR: 0,
    };

    for (const sub of this.submissions) {
      if (sub.status === 'QUEUED') judgePending += 1;
      if (sub.status === 'JUDGING') judgeProcessing += 1;
      if (sub.overallVerdict) {
        totalJudged += 1;
        verdictBreakdown[sub.overallVerdict] += 1;
        const sandMs = sub.maxTimeMs ?? 35;
        sandboxTimes.push(sandMs);
        e2eTimes.push(sandMs + 420);
      }
      if (sub.overallVerdict === 'AC' && sub.checkerStatus === 'PENDING') {
        checkPending += 1;
      }
      if (sub.overallVerdict === 'AC' && sub.checkerStatus === 'COMPLETED') {
        const hasLlm = sub.constraintVerdicts.some((cv) => cv.source === 'LLM');
        if (hasLlm) {
          const inTok = 1350 + Math.min(800, Math.round(sub.code.length / 2));
          const outTok = 185;
          const cost = Number(((inTok * 1.0 + outTok * 5.0) / 1_000_000).toFixed(6));
          totalInputTokens += inTok;
          totalOutputTokens += outTok;
          totalCostUsd = Number((totalCostUsd + cost).toFixed(6));
          llmLatencies.push(1450 + (inTok % 600));
          const cur = labAgg.get(sub.labId) ?? {
            calls: 0,
            inputTokens: 0,
            outputTokens: 0,
            costUsd: 0,
          };
          cur.calls += 1;
          cur.inputTokens += inTok;
          cur.outputTokens += outTok;
          cur.costUsd = Number((cur.costUsd + cost).toFixed(6));
          labAgg.set(sub.labId, cur);
        }
      }

      for (const cv of sub.constraintVerdicts) {
        totalFindings += 1;
        if (cv.verdict === 'unsure') {
          unsureCount += 1;
          const reason = (cv.unsureReason ?? 'MODEL_UNSURE') as UnsureReason;
          if (reason in unsureByReason) {
            unsureByReason[reason] += 1;
          }
        }
        if (cv.source !== 'LLM' || !cv.taDecision) continue;
        if (cv.verdict === 'violation') {
          llmViolationReviewed += 1;
          if (cv.taDecision === 'PASS') llmViolationRejectedToPass += 1;
        } else if (cv.verdict === 'pass') {
          llmPassReviewed += 1;
          if (cv.taDecision === 'VIOLATION') llmPassOverriddenToViolation += 1;
        }
      }
    }

    const avg = (arr: number[]): number | null =>
      arr.length === 0 ? null : Math.round(arr.reduce((a, b) => a + b, 0) / arr.length);
    const pct = (arr: number[], q: number): number | null => {
      if (arr.length === 0) return null;
      const sorted = [...arr].sort((a, b) => a - b);
      const pos = (sorted.length - 1) * q;
      const lo = Math.floor(pos);
      const hi = Math.ceil(pos);
      return Math.round(sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo));
    };

    const resolveCapStatus = (calls: number, labCost: number): LabCapStatus => {
      if (
        calls >= maxCallsPerLab ||
        labCost >= maxCostUsdPerLab ||
        totalCostUsd >= maxCostUsdTotal
      ) {
        return 'EXCEEDED';
      }
      if (
        calls >= maxCallsPerLab * 0.8 ||
        labCost >= maxCostUsdPerLab * 0.8 ||
        totalCostUsd >= maxCostUsdTotal * 0.8
      ) {
        return 'WARNING';
      }
      return 'OK';
    };

    const byLab = this.labs.map((lab) => {
      const agg = labAgg.get(lab.id) ?? { calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };
      return {
        labId: lab.id,
        labTitle: lab.title,
        classCode: lab.classCode,
        calls: agg.calls,
        inputTokens: agg.inputTokens,
        outputTokens: agg.outputTokens,
        estimatedCostUsd: agg.costUsd,
        capStatus: resolveCapStatus(agg.calls, agg.costUsd),
      };
    });

    const totalReviewedLlmFindings = llmViolationReviewed + llmPassReviewed;
    const totalRejected = llmViolationRejectedToPass + llmPassOverriddenToViolation;
    const rejectionRatePct =
      totalReviewedLlmFindings > 0
        ? Number(((totalRejected / totalReviewedLlmFindings) * 100).toFixed(2))
        : null;
    const violationRejectionRatePct =
      llmViolationReviewed > 0
        ? Number(((llmViolationRejectedToPass / llmViolationReviewed) * 100).toFixed(2))
        : null;

    return {
      generatedAt: new Date(this.nowProvider()).toISOString(),
      persistenceMode: 'memory',
      queue: {
        judgePending,
        judgeProcessing,
        judgeRetrying: 0,
        judgeFailed: 0,
        checkPending,
        checkProcessing: 0,
        checkRetrying: 0,
        checkFailed: 0,
        totalDepth: judgePending + judgeProcessing + checkPending,
        oldestPendingAgeSec: judgePending + checkPending > 0 ? 1 : null,
      },
      grading: {
        totalSubmissions: this.submissions.length,
        totalJudged,
        verdictBreakdown,
        endToEndAvgMs: avg(e2eTimes),
        endToEndP50Ms: pct(e2eTimes, 0.5),
        endToEndP95Ms: pct(e2eTimes, 0.95),
        sandboxAvgMs: avg(sandboxTimes),
        sandboxP95Ms: pct(sandboxTimes, 0.95),
      },
      llm: {
        totalCalls: llmLatencies.length,
        statusBreakdown: {
          OK: llmLatencies.length,
          SCHEMA_INVALID: 0,
          EVIDENCE_MISMATCH: 0,
          TIMEOUT: 0,
          PROVIDER_ERROR: 0,
        },
        latencyAvgMs: avg(llmLatencies),
        latencyP50Ms: pct(llmLatencies, 0.5),
        latencyP95Ms: pct(llmLatencies, 0.95),
      },
      usage: {
        totalInputTokens,
        totalOutputTokens,
        totalEstimatedCostUsd: totalCostUsd,
        budget: {
          maxCallsPerLab,
          maxCostUsdPerLab,
          maxCostUsdTotal,
          totalBudgetUsedPct: Number(((totalCostUsd / maxCostUsdTotal) * 100).toFixed(2)),
        },
        byLab,
      },
      taReview: {
        totalReviewedLlmFindings,
        llmViolationReviewed,
        llmViolationRejectedToPass,
        llmPassReviewed,
        llmPassOverriddenToViolation,
        rejectionRatePct,
        violationRejectionRatePct,
        blindReviewWarning:
          totalReviewedLlmFindings >= 10 && rejectionRatePct !== null && rejectionRatePct < 2.0,
      },
      http: {
        window1m: {
          windowSec: 60,
          requestCount: Math.max(12, this.submissions.length * 4),
          reqPerMin: Math.max(12, this.submissions.length * 4),
          status4xx: 1,
          status5xx: 0,
          error4xxRatePct: Number(
            ((1 / Math.max(12, this.submissions.length * 4)) * 100).toFixed(2),
          ),
          error5xxRatePct: 0,
          latencyAvgMs: 18,
          latencyP50Ms: 12,
          latencyP95Ms: 48,
        },
        window5m: {
          windowSec: 300,
          requestCount: Math.max(36, this.submissions.length * 10),
          reqPerMin: Number((Math.max(36, this.submissions.length * 10) / 5).toFixed(2)),
          status4xx: 2,
          status5xx: 0,
          error4xxRatePct: Number(
            ((2 / Math.max(36, this.submissions.length * 10)) * 100).toFixed(2),
          ),
          error5xxRatePct: 0,
          latencyAvgMs: 21,
          latencyP50Ms: 14,
          latencyP95Ms: 55,
        },
        window15m: {
          windowSec: 900,
          requestCount: Math.max(80, this.submissions.length * 20),
          reqPerMin: Number((Math.max(80, this.submissions.length * 20) / 15).toFixed(2)),
          status4xx: 3,
          status5xx: 0,
          error4xxRatePct: Number(
            ((3 / Math.max(80, this.submissions.length * 20)) * 100).toFixed(2),
          ),
          error5xxRatePct: 0,
          latencyAvgMs: 22,
          latencyP50Ms: 15,
          latencyP95Ms: 62,
        },
        total: {
          windowSec: null,
          requestCount: Math.max(120, this.submissions.length * 25),
          reqPerMin: 8.5,
          status4xx: 4,
          status5xx: 0,
          error4xxRatePct: Number(
            ((4 / Math.max(120, this.submissions.length * 25)) * 100).toFixed(2),
          ),
          error5xxRatePct: 0,
          latencyAvgMs: 20,
          latencyP50Ms: 14,
          latencyP95Ms: 58,
        },
      },
      unsure: {
        totalFindings,
        unsureCount,
        unsureRatePct:
          totalFindings > 0 ? Number(((unsureCount / totalFindings) * 100).toFixed(2)) : 0,
        byReason: unsureByReason,
      },
    };
  }

  private buildMockLogsForSubmission(sub: MockInternalSubmission): ObservabilityLogEntry[] {
    const baseMs = Date.parse(sub.submittedAt) || this.nowProvider();
    const traceId = `trc_${sub.id}`;
    return [
      {
        id: `log_${sub.id}_1`,
        ts: new Date(baseMs).toISOString(),
        level: 'info',
        service: 'gateway',
        traceId,
        requestId: traceId,
        submissionId: sub.id,
        labId: sub.labId,
        event: 'submission_enqueued',
        durationMs: 18,
        metadata: { status: 'QUEUED' },
      },
      {
        id: `log_${sub.id}_2`,
        ts: new Date(baseMs + 95).toISOString(),
        level: 'info',
        service: 'judge-worker',
        traceId,
        requestId: traceId,
        submissionId: sub.id,
        labId: sub.labId,
        event: 'judge_sandbox_completed',
        durationMs: sub.maxTimeMs ?? 380,
        metadata: { overallVerdict: sub.overallVerdict ?? 'AC' },
      },
      {
        id: `log_${sub.id}_3`,
        ts: new Date(baseMs + 560).toISOString(),
        level: 'info',
        service: 'checker',
        traceId,
        requestId: traceId,
        submissionId: sub.id,
        labId: sub.labId,
        event: 'checker_completed',
        durationMs: 1420,
        metadata: {
          model: 'claude-haiku-4-5-20251001',
          inputTokens: 1480,
          outputTokens: 185,
          estimatedCostUsd: 0.002405,
          findingCount: sub.constraintVerdicts.length,
        },
      },
    ];
  }

  async getObservabilityLogs(
    token: string,
    query?: { submissionId?: string; traceId?: string; limit?: number },
  ): Promise<ObservabilityLogsResponse> {
    const instance = '/admin/logs';
    const user = this.authenticate(token, instance);
    if (user.role !== 'ADMIN' && user.role !== 'OBSERVER') {
      throw problemError(
        403,
        'forbidden',
        'Forbidden',
        'Chỉ quản trị viên (ADMIN) hoặc giám sát viên (OBSERVER) mới có quyền xem log có cấu trúc.',
        instance,
      );
    }

    const allLogs: ObservabilityLogEntry[] = [
      ...this.submissions.flatMap((sub) => this.buildMockLogsForSubmission(sub)),
      {
        id: 'log_slo_alert_1',
        ts: '2026-11-12T08:05:00.000Z',
        level: 'warn',
        service: 'gateway',
        traceId: null,
        requestId: null,
        submissionId: null,
        labId: null,
        event: 'slo_alert_firing',
        durationMs: null,
        metadata: {
          sloKey: 'queue_oldest_pending_age',
          state: 'FIRING',
          measuredValue: 52,
          thresholdValue: 45,
          webhookDelivered: true,
        },
      },
      {
        id: 'log_slo_alert_2',
        ts: '2026-11-12T08:07:30.000Z',
        level: 'info',
        service: 'gateway',
        traceId: null,
        requestId: null,
        submissionId: null,
        labId: null,
        event: 'slo_alert_resolved',
        durationMs: null,
        metadata: {
          sloKey: 'queue_oldest_pending_age',
          state: 'RESOLVED',
          measuredValue: 8,
          thresholdValue: 45,
          webhookDelivered: true,
        },
      },
    ];

    const subId = query?.submissionId?.trim();
    const traceId = query?.traceId?.trim();
    const limit = Math.min(500, Math.max(1, Math.floor(query?.limit ?? 200)));
    let filtered = allLogs;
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
    return { items: sorted.slice(0, limit) };
  }

  async getSubmissionTrace(token: string, submissionId: string): Promise<SubmissionTraceView> {
    const trimmed = submissionId.trim();
    const instance = `/admin/traces/${trimmed}`;
    const user = this.authenticate(token, instance);
    if (user.role !== 'ADMIN' && user.role !== 'OBSERVER') {
      throw problemError(
        403,
        'forbidden',
        'Forbidden',
        'Chỉ quản trị viên (ADMIN) hoặc giám sát viên (OBSERVER) mới có quyền xem distributed trace.',
        instance,
      );
    }

    const sub = this.submissions.find((item) => item.id === trimmed);
    if (!sub) {
      return { submissionId: trimmed, traceId: null, totalDurationMs: 0, spans: [] };
    }

    const t0 = Date.parse(sub.submittedAt) || this.nowProvider();
    const traceId = `trc_${sub.id}`;
    const sandboxMs = Math.max(120, sub.maxTimeMs ?? 380);
    const spans: SubmissionTraceSpan[] = [
      {
        id: `spn_${sub.id}_1`,
        submissionId: sub.id,
        traceId,
        service: 'gateway',
        spanName: 'http.submit',
        status: 'OK',
        startedAt: new Date(t0).toISOString(),
        endedAt: new Date(t0 + 22).toISOString(),
        durationMs: 22,
        metadata: { labId: sub.labId },
      },
      {
        id: `spn_${sub.id}_2`,
        submissionId: sub.id,
        traceId,
        service: 'judge-worker',
        spanName: 'queue.wait_judge',
        status: 'OK',
        startedAt: new Date(t0 + 22).toISOString(),
        endedAt: new Date(t0 + 95).toISOString(),
        durationMs: 73,
        metadata: { stage: 'JUDGE' },
      },
      {
        id: `spn_${sub.id}_3`,
        submissionId: sub.id,
        traceId,
        service: 'judge-worker',
        spanName: 'judge.sandbox',
        status: 'OK',
        startedAt: new Date(t0 + 95).toISOString(),
        endedAt: new Date(t0 + 95 + sandboxMs).toISOString(),
        durationMs: sandboxMs,
        metadata: { overallVerdict: sub.overallVerdict ?? 'AC' },
      },
      {
        id: `spn_${sub.id}_4`,
        submissionId: sub.id,
        traceId,
        service: 'judge-worker',
        spanName: 'queue.wait_check',
        status: 'OK',
        startedAt: new Date(t0 + 95 + sandboxMs).toISOString(),
        endedAt: new Date(t0 + 165 + sandboxMs).toISOString(),
        durationMs: 70,
        metadata: { stage: 'CHECK' },
      },
      {
        id: `spn_${sub.id}_5`,
        submissionId: sub.id,
        traceId,
        service: 'checker',
        spanName: 'checker.hard_rules',
        status: 'OK',
        startedAt: new Date(t0 + 165 + sandboxMs).toISOString(),
        endedAt: new Date(t0 + 195 + sandboxMs).toISOString(),
        durationMs: 30,
        metadata: { engine: 'tree-sitter-cpp' },
      },
      {
        id: `spn_${sub.id}_6`,
        submissionId: sub.id,
        traceId,
        service: 'checker',
        spanName: 'checker.llm_call',
        status: 'OK',
        startedAt: new Date(t0 + 195 + sandboxMs).toISOString(),
        endedAt: new Date(t0 + 1525 + sandboxMs).toISOString(),
        durationMs: 1330,
        metadata: {
          model: 'claude-haiku-4-5-20251001',
          inputTokens: 1480,
          outputTokens: 185,
          estimatedCostUsd: 0.002405,
          callStatus: 'OK',
        },
      },
      {
        id: `spn_${sub.id}_7`,
        submissionId: sub.id,
        traceId,
        service: 'judge-worker',
        spanName: 'store.verdict',
        status: 'OK',
        startedAt: new Date(t0 + 1525 + sandboxMs).toISOString(),
        endedAt: new Date(t0 + 1560 + sandboxMs).toISOString(),
        durationMs: 35,
        metadata: { findingCount: sub.constraintVerdicts.length },
      },
    ];

    return {
      submissionId: sub.id,
      traceId,
      totalDurationMs: 1560 + sandboxMs,
      spans,
    };
  }

  private buildMockAlerts(snapshot: AdminObservabilitySnapshot): SloAlertsResponse {
    const slos: SloStatusItem[] = [
      {
        key: 'judge_latency_p95',
        name: 'Judge End-to-End p95 Latency',
        objective: '95% of judged submissions complete within <= 60000 ms',
        unit: 'ms',
        operator: '<=',
        threshold: 60000,
        measured: snapshot.grading.endToEndP95Ms,
        status:
          snapshot.grading.endToEndP95Ms !== null && snapshot.grading.endToEndP95Ms > 60000
            ? 'BREACHING'
            : 'OK',
        summary: `Judge p95 latency ${snapshot.grading.endToEndP95Ms ?? 0} ms is within <= 60000 ms target.`,
      },
      {
        key: 'queue_oldest_pending_age',
        name: 'Oldest Pending Queue Job Age',
        objective: 'Oldest pending JUDGE/CHECK job waits <= 45 s',
        unit: 's',
        operator: '<=',
        threshold: 45,
        measured: snapshot.queue.oldestPendingAgeSec ?? 0,
        status:
          snapshot.queue.oldestPendingAgeSec !== null && snapshot.queue.oldestPendingAgeSec > 45
            ? 'BREACHING'
            : 'OK',
        summary: `Oldest pending queue job age ${snapshot.queue.oldestPendingAgeSec ?? 0}s is within <= 45s target.`,
      },
      {
        key: 'http_5xx_error_rate',
        name: 'Gateway HTTP 5xx Error Rate (5m)',
        objective: '5m HTTP 5xx error rate < 1% (min 10 requests)',
        unit: '%',
        operator: '<',
        threshold: 1,
        measured: snapshot.http?.window5m.error5xxRatePct ?? 0,
        status: 'OK',
        summary: `5m HTTP 5xx rate ${snapshot.http?.window5m.error5xxRatePct ?? 0}% is within target.`,
      },
      {
        key: 'llm_budget_spend',
        name: 'LLM Total Budget Consumption',
        objective: 'Total LLM spend remains < 80% of configured budget cap',
        unit: '%',
        operator: '<',
        threshold: 80,
        measured: snapshot.usage.budget.totalBudgetUsedPct,
        status: snapshot.usage.budget.totalBudgetUsedPct >= 80 ? 'BREACHING' : 'OK',
        summary: `LLM spend is at ${snapshot.usage.budget.totalBudgetUsedPct}%.`,
      },
      {
        key: 'unsure_rate',
        name: 'Checker Unsure / Cost-Cap Rate (15m)',
        objective: '15m unsure finding share < 20% (min 10 findings)',
        unit: '%',
        operator: '<',
        threshold: 20,
        measured: snapshot.unsure?.unsureRatePct ?? 0,
        status:
          (snapshot.unsure?.totalFindings ?? 0) >= 10 && (snapshot.unsure?.unsureRatePct ?? 0) >= 20
            ? 'BREACHING'
            : 'OK',
        summary: `Rolling 15m unsure rate is ${snapshot.unsure?.unsureRatePct ?? 0}%, within < 20% target.`,
      },
    ];

    const history: SloAlertEventRecord[] = [
      {
        id: 'alt_mock_2',
        sloKey: 'queue_oldest_pending_age',
        state: 'RESOLVED',
        measuredValue: 8,
        thresholdValue: 45,
        summary: 'Oldest pending queue job age 8s recovered within <= 45s target.',
        webhookDelivered: true,
        metadata: { queueDepth: 1 },
        triggeredAt: '2026-11-12T08:07:30.000Z',
      },
      {
        id: 'alt_mock_1',
        sloKey: 'queue_oldest_pending_age',
        state: 'FIRING',
        measuredValue: 52,
        thresholdValue: 45,
        summary: 'Oldest pending queue job age 52s exceeded 45s SLO threshold.',
        webhookDelivered: true,
        metadata: { queueDepth: 18 },
        triggeredAt: '2026-11-12T08:05:00.000Z',
      },
    ];

    return {
      evaluatedAt: snapshot.generatedAt,
      webhookConfigured: true,
      slos,
      history,
    };
  }

  async getObservabilityAlerts(token: string, limit = 50): Promise<SloAlertsResponse> {
    const instance = '/admin/alerts';
    const user = this.authenticate(token, instance);
    if (user.role !== 'ADMIN' && user.role !== 'OBSERVER') {
      throw problemError(
        403,
        'forbidden',
        'Forbidden',
        'Chỉ quản trị viên (ADMIN) hoặc giám sát viên (OBSERVER) mới có quyền xem cảnh báo SLO.',
        instance,
      );
    }
    const snapshot = await this.getAdminObservability(token);
    const res = this.buildMockAlerts(snapshot);
    return { ...res, history: res.history.slice(0, Math.max(1, limit)) };
  }

  async triggerSloEvaluation(token: string, limit = 50): Promise<SloAlertsResponse> {
    const instance = '/admin/alerts/evaluate';
    const user = this.authenticate(token, instance);
    if (user.role !== 'ADMIN') {
      throw problemError(
        403,
        'forbidden',
        'Forbidden',
        'Chỉ quản trị viên (ADMIN) mới có quyền kích hoạt đánh giá SLO thủ công.',
        instance,
      );
    }
    const snapshot = await this.getAdminObservability(token);
    const res = this.buildMockAlerts(snapshot);
    return { ...res, history: res.history.slice(0, Math.max(1, limit)) };
  }
}
