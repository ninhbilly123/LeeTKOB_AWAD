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
import {
  ApiError,
  type PaginatedResponse,
  type Rfc9457ProblemDetails,
} from '../types/problem-details';
import type {
  BulkApproveHardRuleInput,
  BulkApproveHardRuleResult,
  ConstraintVerdictDetail,
  FindingReviewStatus,
  LabSubmissionLookupItem,
  PublishLabResult,
  ReviewEvidenceLine,
  ReviewQueueBucket,
  ReviewQueueFindingItem,
  ReviewQueueItem,
  ReviewQueuePageResult,
  ReviewQueueQuery,
  SetManualScoreResult,
  TaDecision,
  TaReviewDecisionInput,
  TaSubmissionReviewView,
  UnsureReason,
} from '../types/review';
import type {
  CreateSubmissionInput,
  GradeAppealItem,
  GradeAppealStatus,
  JudgeVerdict,
  LabAppealsResponse,
  StudentScoreAdjustmentItem,
  StudentSubmissionSummary,
  StudentSubmissionView,
  SubmissionAcceptedDto,
  SubmissionEventHandlers,
  SubmissionEventSubscription,
  SubmissionPipelineStatus,
  SubmissionSourceView,
  SubmissionSseEventType,
} from '../types/submission';
import { generateIdempotencyKey } from '../utils/idempotency';
import type { LeeTkobApiClient } from './client.interface';

interface GatewayUserDto {
  id: string;
  username?: string;
  email?: string;
  displayName?: string;
  role: SessionUser['role'];
  classIds?: string[];
}

interface GatewayLabDto {
  id: string;
  classId: string;
  classCode?: string;
  title: string;
  statement?: string;
  openedAt?: string;
  deadline: string;
  cpuTimeLimitSec?: number;
  memoryLimitMb?: number;
  maxPayloadSize?: number;
  maxCodeBytes?: number;
  publishedAt?: string | null;
  constraintsUpdatedAt?: string | null;
  reviewNotice?: string;
  submissionCount?: number;
  pendingReviewCount?: number;
  latestStudentVerdict?: JudgeVerdict | null;
  testCases?: Array<{
    id: string;
    ordinal?: number;
    isHidden?: boolean;
    isSample?: boolean;
    input: string;
    expectedOutput: string;
  }>;
  sampleTests?: Array<{ ordinal: number; input: string; expectedOutput: string }>;
  constraints?: Array<{
    id: string;
    code?: string;
    checkType?: string;
    type?: string;
    text?: string;
    description?: string;
    banPatterns?: string[];
    patterns?: string[];
    deduction: number;
  }>;
}

interface GatewaySubmissionSummaryDto {
  id: string;
  labId: string;
  studentId: string;
  studentName?: string;
  status: SubmissionPipelineStatus;
  overallVerdict: JudgeVerdict | null;
  passedTests: number;
  totalTests: number;
  maxTimeMs?: number | null;
  maxMemoryKb?: number | null;
  isCounting?: boolean;
  isCountedForGrade?: boolean;
  submittedAt: string;
}

interface GatewayStudentSubmissionDto extends GatewaySubmissionSummaryDto {
  code?: string;
  compileOutput?: string | null;
  isPublished?: boolean;
  publishedAt?: string;
  testVerdicts?: Array<{ ordinal: number; verdict: JudgeVerdict; timeMs?: number | null }>;
  finalScore?: number;
  manualScore?: number | null;
  manualScoreReason?: string | null;
  deductions?: Array<{
    findingId?: string;
    constraintCode: string;
    constraintText: string;
    deduction: number;
    evidence: Array<{ line: number; text: string }>;
    reason: string | null;
  }>;
  appeals?: GradeAppealItem[];
  scoreAdjustments?: StudentScoreAdjustmentItem[];
}

interface GatewayReviewFindingDto {
  findingId?: string;
  id?: string;
  submissionId: string;
  studentId?: string;
  studentName?: string;
  isCounting?: boolean;
  submittedAt?: string;
  constraintId: string;
  constraintCode: string;
  constraintText?: string;
  configuredDeduction?: number;
  proposedDeduction?: number;
  source: 'HARD_RULE' | 'LLM';
  verdict: 'pass' | 'violation' | 'unsure';
  unsureReason: string | null;
  evidence: Array<{ line: number; text: string }>;
  reason: string | null;
  isSampledPass?: boolean;
  reviewStatus?: FindingReviewStatus;
  taDecision?: TaDecision | null;
  taDeduction?: number | null;
  taEvidence?: ReviewEvidenceLine[] | null;
  taReason?: string | null;
  reviewedBy?: string | null;
  reviewedAt?: string | null;
}

interface GatewayTaReviewResponseDto {
  labTitle?: string;
  isPublished?: boolean;
  publishedAt?: string | null;
  studentName?: string;
  submission: {
    id: string;
    labId: string;
    studentId: string;
    code: string;
    compileOutput?: string | null;
    status: SubmissionPipelineStatus;
    overallVerdict: JudgeVerdict | null;
    checkerStatus?: 'NOT_APPLICABLE' | 'PENDING' | 'COMPLETED';
    passedTests?: number;
    totalTests?: number;
    maxTimeMs?: number | null;
    maxMemoryKb?: number | null;
    manualScore?: number | null;
    manualScoreReason?: string | null;
    manualScoredBy?: string | null;
    manualScoredAt?: string | null;
    isCounting?: boolean;
    submittedAt: string;
  };
  testVerdicts: Array<{ ordinal: number; verdict: JudgeVerdict; timeMs?: number | null }>;
  findings: GatewayReviewFindingDto[];
}

function decodeJwtExpiryIso(token: string): string {
  try {
    const parts = token.split('.');
    if (parts.length === 3) {
      const normalized = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
      const parsed = JSON.parse(atob(padded)) as { exp?: number };
      if (typeof parsed.exp === 'number') {
        return new Date(parsed.exp * 1000).toISOString();
      }
    }
  } catch {
    // Fallback below
  }
  return new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
}

const KNOWN_UNSURE_REASONS = new Set<UnsureReason>([
  'MODEL_UNSURE',
  'SCHEMA_INVALID',
  'EVIDENCE_MISMATCH',
  'TIMEOUT',
  'COST_CAP_EXCEEDED',
  'MODEL_OFF',
  'PROVIDER_ERROR',
  'PARSE_FAILURE',
  'BUDGET_EXCEEDED',
  'LOW_CONFIDENCE',
]);

function mapUnsureReason(raw: string | null): UnsureReason | null {
  if (!raw) return null;
  if (KNOWN_UNSURE_REASONS.has(raw as UnsureReason)) {
    return raw as UnsureReason;
  }
  return 'MODEL_UNSURE';
}

function mapGatewayFindingToDetail(f: GatewayReviewFindingDto): ConstraintVerdictDetail {
  const configured = f.configuredDeduction ?? 0;
  const proposed =
    f.proposedDeduction !== undefined
      ? f.proposedDeduction
      : f.verdict === 'violation'
        ? configured
        : 0;
  return {
    findingId: f.findingId ?? f.id,
    constraintId: f.constraintId,
    code: f.constraintCode,
    description: f.constraintText ?? f.constraintCode,
    source: f.source,
    verdict: f.verdict,
    unsureReason: mapUnsureReason(f.unsureReason),
    taConfiguredDeduction: configured,
    proposedDeduction: proposed,
    rationale: f.reason ?? '',
    evidence: (f.evidence ?? []).map((e) => ({
      lineStart: e.line,
      lineEnd: e.line,
      snippet: e.text,
    })),
    isSampledPass: f.isSampledPass,
    reviewStatus: f.reviewStatus,
    taDecision: f.taDecision ?? null,
    taDeduction: f.taDeduction ?? null,
    taEvidence: f.taEvidence ?? null,
    taReason: f.taReason ?? null,
    reviewedBy: f.reviewedBy ?? null,
    reviewedAt: f.reviewedAt ?? null,
  };
}

function deriveQueueBucket(findings: GatewayReviewFindingDto[]): ReviewQueueBucket {
  if (findings.some((f) => f.source === 'HARD_RULE' && f.verdict === 'violation')) {
    return 'HARD_RULE_VIOLATION';
  }
  if (findings.some((f) => f.source === 'LLM' && f.verdict === 'violation')) {
    return 'LLM_VIOLATION';
  }
  if (findings.some((f) => f.verdict === 'unsure')) {
    return 'UNSURE';
  }
  return 'PASS_SAMPLE_10PCT';
}

function findingMatchesBucket(
  finding: { source: 'HARD_RULE' | 'LLM'; verdict: 'pass' | 'violation' | 'unsure' },
  bucket: ReviewQueueBucket,
): boolean {
  if (bucket === 'HARD_RULE_VIOLATION') {
    return finding.source === 'HARD_RULE' && finding.verdict === 'violation';
  }
  if (bucket === 'LLM_VIOLATION') {
    return finding.source === 'LLM' && finding.verdict === 'violation';
  }
  if (bucket === 'UNSURE') {
    return finding.verdict === 'unsure';
  }
  return finding.verdict === 'pass';
}

function mapGatewayStudentSubmission(dto: GatewayStudentSubmissionDto): StudentSubmissionView {
  const publishedGrade =
    dto.isPublished && dto.finalScore !== undefined
      ? {
          rawScore: dto.overallVerdict === 'AC' ? 10 : 0,
          totalDeductions: (dto.deductions ?? []).reduce((sum, d) => sum + d.deduction, 0),
          finalScore: dto.finalScore,
          publishedAt: dto.publishedAt ?? dto.submittedAt,
          manualScore: dto.manualScore ?? null,
          manualScoreReason: dto.manualScoreReason ?? null,
          confirmedDeductions: (dto.deductions ?? []).map((d) => ({
            findingId: d.findingId,
            constraintCode: d.constraintCode,
            description: d.constraintText,
            deduction: d.deduction,
            evidenceLines: d.evidence.map((e) => e.line),
            evidence: d.evidence.map((e) => ({ line: e.line, text: e.text })),
            taNote: d.reason ?? undefined,
          })),
          appeals: dto.appeals ?? [],
          scoreAdjustments: dto.scoreAdjustments ?? [],
        }
      : null;

  return {
    id: dto.id,
    labId: dto.labId,
    studentId: dto.studentId,
    submittedAt: dto.submittedAt,
    status: dto.status,
    overallVerdict: dto.overallVerdict ?? null,
    passedTests: dto.passedTests ?? 0,
    totalTests: dto.totalTests ?? 0,
    maxTimeMs: dto.maxTimeMs ?? null,
    maxMemoryKb: dto.maxMemoryKb ?? null,
    isCountedForGrade: Boolean(dto.isCountedForGrade ?? dto.isCounting),
    code: dto.code ?? '',
    compileOutput: dto.compileOutput ?? null,
    testVerdicts: (dto.testVerdicts ?? []).map((t) => ({
      ordinal: t.ordinal,
      verdict: t.verdict,
      timeMs: t.timeMs ?? undefined,
    })),
    publishedGrade,
  };
}

function parseSseFrame(
  rawFrame: string,
): { eventType: SubmissionSseEventType; data: string } | null {
  const lines = rawFrame.split('\n');
  let eventName = 'update';
  const dataLines: string[] = [];
  for (const line of lines) {
    if (!line || line.startsWith(':')) continue;
    if (line.startsWith('event:')) {
      eventName = line.slice(6).trim();
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trimStart());
    }
  }
  if (dataLines.length === 0) {
    return null;
  }
  const eventType: SubmissionSseEventType =
    eventName === 'snapshot' || eventName === 'done' ? eventName : 'update';
  return { eventType, data: dataLines.join('\n') };
}

function mapGatewayUser(dto: GatewayUserDto): SessionUser {
  return {
    id: dto.id,
    email: dto.email ?? (dto.username ? `${dto.username}@leetkob.edu.vn` : dto.id),
    displayName: dto.displayName ?? dto.username ?? dto.email ?? dto.id,
    role: dto.role,
    classIds: dto.classIds ?? [],
  };
}

function mapToStudentLab(dto: GatewayLabDto): StudentLabDetail {
  const sampleTests = dto.sampleTests
    ? dto.sampleTests
    : (dto.testCases ?? [])
        .filter((tc) => (tc.isSample !== undefined ? tc.isSample : !tc.isHidden))
        .map((tc, idx) => ({
          ordinal: tc.ordinal ?? idx + 1,
          input: tc.input,
          expectedOutput: tc.expectedOutput,
        }));

  return {
    id: dto.id,
    classId: dto.classId,
    classCode: dto.classCode ?? dto.classId,
    title: dto.title,
    statement: dto.statement ?? '',
    openedAt: dto.openedAt ?? dto.deadline,
    deadline: dto.deadline,
    cpuTimeLimitSec: dto.cpuTimeLimitSec ?? 1,
    memoryLimitMb: dto.memoryLimitMb ?? 256,
    maxCodeBytes: dto.maxCodeBytes ?? dto.maxPayloadSize ?? 65536,
    publishedAt: dto.publishedAt ?? null,
    constraintsUpdatedAt: dto.constraintsUpdatedAt ?? null,
    reviewNotice: dto.reviewNotice,
    sampleTests,
    constraints: (dto.constraints ?? []).map((c) => ({
      id: c.id,
      code: c.code ?? c.id,
      description: c.description ?? c.text ?? '',
      deduction: c.deduction,
    })),
  };
}

function mapToTaLab(dto: GatewayLabDto): TaLabDetail {
  return {
    id: dto.id,
    classId: dto.classId,
    classCode: dto.classCode ?? dto.classId,
    title: dto.title,
    statement: dto.statement ?? '',
    openedAt: dto.openedAt ?? dto.deadline,
    deadline: dto.deadline,
    cpuTimeLimitSec: dto.cpuTimeLimitSec ?? 1,
    memoryLimitMb: dto.memoryLimitMb ?? 256,
    maxCodeBytes: dto.maxCodeBytes ?? dto.maxPayloadSize ?? 65536,
    publishedAt: dto.publishedAt ?? null,
    constraintsUpdatedAt: dto.constraintsUpdatedAt ?? null,
    testCases: (dto.testCases ?? []).map((tc, idx) => ({
      id: tc.id,
      ordinal: tc.ordinal ?? idx + 1,
      isSample: tc.isSample !== undefined ? tc.isSample : !tc.isHidden,
      input: tc.input,
      expectedOutput: tc.expectedOutput,
    })),
    constraints: (dto.constraints ?? []).map((c) => ({
      id: c.id,
      code: c.code ?? c.id,
      type: c.type === 'BAN_LIST' || c.checkType === 'HARD_RULE' ? 'BAN_LIST' : 'SEMANTIC_LLM',
      description: c.description ?? c.text ?? '',
      patterns: c.patterns ?? c.banPatterns ?? [],
      deduction: c.deduction,
    })),
  };
}

interface GatewayAuthResponseDto {
  accessToken: string;
  refreshToken?: string;
  expiresIn?: number;
  expiresAt?: string;
  user: GatewayUserDto;
}

function resolveSessionExpiresAt(res: GatewayAuthResponseDto): string {
  if (res.expiresAt) return res.expiresAt;
  if (typeof res.expiresIn === 'number' && Number.isFinite(res.expiresIn) && res.expiresIn > 0) {
    return new Date(Date.now() + res.expiresIn * 1000).toISOString();
  }
  return decodeJwtExpiryIso(res.accessToken);
}

function isAuthEndpointPath(path: string): boolean {
  const normalized = path.split('?')[0];
  return (
    normalized === '/auth/login' ||
    normalized === '/auth/register' ||
    normalized === '/auth/refresh' ||
    normalized === '/auth/logout' ||
    normalized === '/v1/auth/login' ||
    normalized === '/v1/auth/register' ||
    normalized === '/v1/auth/refresh' ||
    normalized === '/v1/auth/logout'
  );
}

export class HttpApiClient implements LeeTkobApiClient {
  public readonly mode = 'http' as const;
  private readonly baseUrl: string;
  private tokenRefreshHandler: ((failedToken?: string) => Promise<string | null>) | null = null;

  constructor(baseUrl = '/api') {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  setTokenRefreshHandler(handler: ((failedToken?: string) => Promise<string | null>) | null): void {
    this.tokenRefreshHandler = handler;
  }

  private async request<T>(
    path: string,
    options: {
      method?: string;
      token?: string;
      body?: unknown;
      rawBody?: BodyInit;
      contentType?: string;
      extraHeaders?: Record<string, string>;
      _retried?: boolean;
    } = {},
  ): Promise<T> {
    const url = `${this.baseUrl}${path}`;
    const headers: Record<string, string> = {
      Accept: 'application/json, application/problem+json',
      ...(options.extraHeaders ?? {}),
    };

    if (options.token) {
      headers.Authorization = `Bearer ${options.token}`;
    }
    if (options.rawBody !== undefined) {
      headers['Content-Type'] = options.contentType ?? 'application/octet-stream';
    } else if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    let response: Response;
    try {
      response = await fetch(url, {
        method: options.method ?? 'GET',
        headers,
        body:
          options.rawBody !== undefined
            ? options.rawBody
            : options.body !== undefined
              ? JSON.stringify(options.body)
              : undefined,
      });
    } catch {
      throw new ApiError({
        type: 'https://leetkob.edu.vn/errors/network-error',
        title: 'Lỗi kết nối mạng',
        status: 0,
        detail:
          'Không thể kết nối tới máy chủ Gateway. Kiểm tra kết nối mạng và thử lại (nếu đang nộp bài, Idempotency-Key sẽ được giữ nguyên).',
        instance: path,
      });
    }

    if (
      response.status === 401 &&
      options.token &&
      !options._retried &&
      !isAuthEndpointPath(path) &&
      this.tokenRefreshHandler
    ) {
      const refreshedToken = await this.tokenRefreshHandler(options.token);
      if (refreshedToken) {
        return this.request<T>(path, {
          ...options,
          token: refreshedToken,
          _retried: true,
        });
      }
    }

    if (!response.ok) {
      let problem: Rfc9457ProblemDetails = {
        type: 'https://leetkob.edu.vn/errors/http-error',
        title: response.statusText || 'HTTP Error',
        status: response.status,
        detail: `Yêu cầu thất bại với mã trạng thái ${response.status}.`,
        instance: path,
      };
      try {
        const parsed = (await response.json()) as Partial<Rfc9457ProblemDetails>;
        problem = {
          type: typeof parsed.type === 'string' ? parsed.type : problem.type,
          title: typeof parsed.title === 'string' ? parsed.title : problem.title,
          status: typeof parsed.status === 'number' ? parsed.status : response.status,
          detail: typeof parsed.detail === 'string' ? parsed.detail : problem.detail,
          instance: typeof parsed.instance === 'string' ? parsed.instance : path,
          errors: Array.isArray(parsed.errors) ? parsed.errors : undefined,
        };
      } catch {
        // Fallback to constructed RFC 9457 object when body is not JSON
      }
      throw new ApiError(problem);
    }

    return (await response.json()) as T;
  }

  private async toAuthSession(res: GatewayAuthResponseDto): Promise<AuthSession> {
    let profile = mapGatewayUser(res.user);
    if (!res.user.email || !res.user.displayName) {
      try {
        profile = await this.getCurrentUser(res.accessToken);
      } catch {
        // Keep mapped profile from auth response
      }
    }

    return {
      accessToken: res.accessToken,
      refreshToken: res.refreshToken,
      expiresAt: resolveSessionExpiresAt(res),
      user: profile,
    };
  }

  async login(input: LoginInput): Promise<AuthSession> {
    const res = await this.request<GatewayAuthResponseDto>('/auth/login', {
      method: 'POST',
      body: {
        email: input.email.trim(),
        username: input.email.trim(),
        password: input.password,
      },
    });
    return this.toAuthSession(res);
  }

  async register(input: RegisterInput): Promise<AuthSession> {
    const body: Record<string, string> = {
      displayName: input.displayName.trim(),
      email: input.email.trim(),
      password: input.password,
    };
    if (input.username?.trim()) {
      body.username = input.username.trim();
    }
    const res = await this.request<GatewayAuthResponseDto>('/auth/register', {
      method: 'POST',
      body,
    });
    return this.toAuthSession(res);
  }

  async refreshSession(refreshToken: string): Promise<AuthSession> {
    const res = await this.request<GatewayAuthResponseDto>('/auth/refresh', {
      method: 'POST',
      body: { refreshToken },
    });
    return this.toAuthSession(res);
  }

  async logoutSession(refreshToken: string): Promise<void> {
    await this.request<{ revoked: boolean }>('/auth/logout', {
      method: 'POST',
      body: { refreshToken },
    });
  }

  async getCurrentUser(token: string): Promise<SessionUser> {
    const dto = await this.request<GatewayUserDto>('/auth/me', { token });
    return mapGatewayUser(dto);
  }

  async listUsers(token: string, role?: UserRole): Promise<SessionUser[]> {
    const qs = role ? `?role=${encodeURIComponent(role)}` : '';
    const page = await this.request<PaginatedResponse<GatewayUserDto>>(`/users${qs}`, { token });
    return (page.items ?? []).map(mapGatewayUser);
  }

  listClasses(token: string, cursor?: string): Promise<PaginatedResponse<ClassSummary>> {
    const qs = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
    return this.request<PaginatedResponse<ClassSummary>>(`/classes${qs}`, { token });
  }

  createClass(token: string, input: CreateClassInput): Promise<ClassSummary> {
    return this.request<ClassSummary>('/classes', {
      method: 'POST',
      token,
      body: input,
      extraHeaders: { 'Idempotency-Key': generateIdempotencyKey() },
    });
  }

  joinClassByInviteCode(token: string, inviteCode: string): Promise<ClassSummary> {
    return this.request<ClassSummary>('/classes/join', {
      method: 'POST',
      token,
      body: { inviteCode: inviteCode.trim() },
    });
  }

  enrollStudents(
    token: string,
    classId: string,
    identifiers: string[],
  ): Promise<EnrollStudentsResult> {
    return this.request<EnrollStudentsResult>(
      `/classes/${encodeURIComponent(classId)}/enrollments`,
      {
        method: 'POST',
        token,
        body: { identifiers },
      },
    );
  }

  async listClassLabs(
    token: string,
    classId: string,
    cursor?: string,
  ): Promise<PaginatedResponse<LabSummary>> {
    const qs = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
    const page = await this.request<PaginatedResponse<GatewayLabDto>>(
      `/classes/${encodeURIComponent(classId)}/labs${qs}`,
      { token },
    );
    return {
      items: page.items.map((lab) => ({
        id: lab.id,
        classId: lab.classId,
        classCode: lab.classCode ?? lab.classId,
        title: lab.title,
        openedAt: lab.openedAt ?? lab.deadline,
        deadline: lab.deadline,
        publishedAt: lab.publishedAt ?? null,
        submissionCount: lab.submissionCount ?? 0,
        pendingReviewCount: lab.pendingReviewCount ?? 0,
        latestStudentVerdict: lab.latestStudentVerdict ?? null,
      })),
      nextCursor: page.nextCursor,
    };
  }

  async createLab(token: string, classId: string, input: CreateLabInput): Promise<TaLabDetail> {
    const payload = {
      classId,
      title: input.title,
      statement: input.statement,
      openedAt: input.openedAt,
      deadline: input.deadline,
      cpuTimeLimitSec: input.cpuTimeLimitSec,
      memoryLimitMb: input.memoryLimitMb,
      testCases: input.testCases.map((tc, idx) => ({
        id: `tc_${tc.ordinal ?? idx + 1}`,
        ordinal: tc.ordinal ?? idx + 1,
        input: tc.input,
        expectedOutput: tc.expectedOutput,
        isHidden: !tc.isSample,
      })),
      constraints: input.constraints.map((c) => ({
        id: c.code.trim(),
        code: c.code.trim(),
        checkType: c.type === 'BAN_LIST' ? 'HARD_RULE' : 'LLM',
        text: c.description.trim(),
        banPatterns: c.patterns,
        deduction: c.deduction,
      })),
    };
    const created = await this.request<GatewayLabDto>(
      `/classes/${encodeURIComponent(classId)}/labs`,
      {
        method: 'POST',
        token,
        body: payload,
        extraHeaders: { 'Idempotency-Key': generateIdempotencyKey() },
      },
    );
    return mapToTaLab(created);
  }

  async parseTestCasesZip(token: string, file: Blob): Promise<ParsedTestCasesZipResult> {
    const buffer = await file.arrayBuffer();
    return this.request<ParsedTestCasesZipResult>('/labs/test-cases/parse-zip', {
      method: 'POST',
      token,
      rawBody: buffer,
      contentType: 'application/zip',
    });
  }

  async getStudentLab(token: string, labId: string): Promise<StudentLabDetail> {
    const dto = await this.request<GatewayLabDto>(`/labs/${encodeURIComponent(labId)}`, { token });
    return mapToStudentLab(dto);
  }

  async getTaLab(token: string, labId: string): Promise<TaLabDetail> {
    const dto = await this.request<GatewayLabDto>(`/labs/${encodeURIComponent(labId)}`, { token });
    return mapToTaLab(dto);
  }

  async updateLabConstraints(
    token: string,
    labId: string,
    constraints: UpdateLabConstraintItem[],
    reason?: string | null,
  ): Promise<UpdateLabConstraintsResult> {
    const res = await this.request<{
      lab: GatewayLabDto;
      revisions: UpdateLabConstraintsResult['revisions'];
      recheckQueuedCount: number;
    }>(`/labs/${encodeURIComponent(labId)}/constraints`, {
      method: 'PATCH',
      token,
      body: {
        constraints: constraints.map((c) => ({
          ...(c.id ? { id: c.id } : {}),
          code: c.code.trim(),
          checkType: c.type === 'BAN_LIST' ? 'HARD_RULE' : 'LLM',
          text: c.description.trim(),
          banPatterns: c.patterns,
          deduction: c.deduction,
        })),
        reason: reason?.trim() ? reason.trim() : null,
      },
    });
    return {
      lab: mapToTaLab(res.lab),
      revisions: res.revisions ?? [],
      recheckQueuedCount: res.recheckQueuedCount ?? 0,
    };
  }

  async listLabConstraintRevisions(
    token: string,
    labId: string,
  ): Promise<LabConstraintRevisionsResponse> {
    return this.request<LabConstraintRevisionsResponse>(
      `/labs/${encodeURIComponent(labId)}/constraints/revisions`,
      { token },
    );
  }

  createSubmission(
    token: string,
    labId: string,
    input: CreateSubmissionInput,
    idempotencyKey: string,
  ): Promise<SubmissionAcceptedDto> {
    return this.request<SubmissionAcceptedDto>(`/labs/${encodeURIComponent(labId)}/submissions`, {
      method: 'POST',
      token,
      body: input,
      extraHeaders: { 'Idempotency-Key': idempotencyKey },
    });
  }

  async listMySubmissions(
    token: string,
    labId: string,
    cursor?: string,
  ): Promise<PaginatedResponse<StudentSubmissionSummary>> {
    const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : '';
    const res = await this.request<{
      submissions?: GatewaySubmissionSummaryDto[];
      items?: GatewaySubmissionSummaryDto[];
      nextCursor?: string | null;
    }>(`/labs/${encodeURIComponent(labId)}/submissions${query}`, { token });
    const rawItems = res.submissions ?? res.items ?? [];
    return {
      items: rawItems.map((s) => ({
        id: s.id,
        labId: s.labId,
        submittedAt: s.submittedAt,
        status: s.status,
        overallVerdict: s.overallVerdict ?? null,
        passedTests: s.passedTests ?? 0,
        totalTests: s.totalTests ?? 0,
        maxTimeMs: s.maxTimeMs ?? null,
        maxMemoryKb: s.maxMemoryKb ?? null,
        isCountedForGrade: Boolean(s.isCountedForGrade ?? s.isCounting),
      })),
      nextCursor: res.nextCursor ?? null,
    };
  }

  async getStudentSubmission(token: string, submissionId: string): Promise<StudentSubmissionView> {
    const dto = await this.request<GatewayStudentSubmissionDto>(
      `/submissions/${encodeURIComponent(submissionId)}`,
      { token },
    );
    return mapGatewayStudentSubmission(dto);
  }

  getSubmissionSource(token: string, submissionId: string): Promise<SubmissionSourceView> {
    return this.request<SubmissionSourceView>(
      `/submissions/${encodeURIComponent(submissionId)}/source`,
      { token },
    );
  }

  subscribeSubmissionEvents(
    token: string,
    submissionId: string,
    handlers: SubmissionEventHandlers,
  ): SubmissionEventSubscription {
    const controller = new AbortController();
    const path = `/submissions/${encodeURIComponent(submissionId)}/events`;
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    let closed = false;

    const close = () => {
      if (closed) return;
      closed = true;
      controller.abort();
      if (reader) {
        const activeReader = reader;
        reader = null;
        void activeReader.cancel().catch(() => undefined);
      }
    };

    const runStream = async (activeToken: string, retried = false): Promise<void> => {
      if (closed) return;
      let response: Response;
      try {
        response = await fetch(`${this.baseUrl}${path}`, {
          method: 'GET',
          headers: {
            Accept: 'text/event-stream',
            Authorization: `Bearer ${activeToken}`,
            'Cache-Control': 'no-cache',
          },
          signal: controller.signal,
        });
      } catch (err) {
        if (closed || controller.signal.aborted) return;
        if (err instanceof DOMException && err.name === 'AbortError') return;
        handlers.onError?.(err);
        return;
      }

      if (response.status === 401 && !retried && this.tokenRefreshHandler) {
        const refreshed = await this.tokenRefreshHandler(activeToken);
        if (refreshed && !closed) {
          await runStream(refreshed, true);
          return;
        }
      }

      if (!response.ok) {
        let problem: Rfc9457ProblemDetails = {
          type: 'https://leetkob.edu.vn/errors/http-error',
          title: response.statusText || 'HTTP Error',
          status: response.status,
          detail: `Kết nối SSE thất bại với mã trạng thái ${response.status}.`,
          instance: path,
        };
        try {
          const parsed = (await response.json()) as Partial<Rfc9457ProblemDetails>;
          problem = {
            type: typeof parsed.type === 'string' ? parsed.type : problem.type,
            title: typeof parsed.title === 'string' ? parsed.title : problem.title,
            status: typeof parsed.status === 'number' ? parsed.status : response.status,
            detail: typeof parsed.detail === 'string' ? parsed.detail : problem.detail,
            instance: typeof parsed.instance === 'string' ? parsed.instance : path,
            errors: Array.isArray(parsed.errors) ? parsed.errors : undefined,
          };
        } catch {
          // Non-JSON error body
        }
        handlers.onError?.(new ApiError(problem));
        return;
      }

      if (!response.body || typeof response.body.getReader !== 'function') {
        handlers.onError?.(new Error('Streaming response body is unavailable.'));
        return;
      }

      const activeReader = response.body.getReader();
      reader = activeReader;
      // Reuse a single TextDecoder with { stream: true } + final flush per Modern Web Guidance (js)
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      let receivedDone = false;

      const dispatchFrames = (flushFinal = false) => {
        const normalized = buffer.replace(/\r\n/g, '\n');
        const parts = normalized.split('\n\n');
        buffer = flushFinal ? '' : (parts.pop() ?? '');

        for (const rawFrame of parts) {
          if (closed) return;
          const parsedFrame = parseSseFrame(rawFrame);
          if (!parsedFrame) continue;
          try {
            const dto = JSON.parse(parsedFrame.data) as GatewayStudentSubmissionDto;
            const mapped = mapGatewayStudentSubmission(dto);
            handlers.onUpdate(mapped, parsedFrame.eventType);
            if (parsedFrame.eventType === 'done') {
              receivedDone = true;
              handlers.onDone?.(mapped);
              close();
              return;
            }
          } catch {
            // Ignore malformed SSE JSON payload rather than crashing stream reader
          }
        }
      };

      try {
        while (!closed) {
          const { value, done } = await activeReader.read();
          if (done) {
            buffer += decoder.decode();
            dispatchFrames(true);
            break;
          }
          if (value) {
            buffer += decoder.decode(value, { stream: true });
            dispatchFrames(false);
          }
        }
        if (!closed && !receivedDone) {
          handlers.onError?.(
            new Error('SSE stream closed before submission reached terminal state.'),
          );
        }
      } catch (err) {
        if (closed || controller.signal.aborted) return;
        if (err instanceof DOMException && err.name === 'AbortError') return;
        handlers.onError?.(err);
      } finally {
        reader = null;
        try {
          activeReader.releaseLock();
        } catch {
          // Ignore lock release failure
        }
      }
    };

    void runStream(token);
    return { close };
  }

  async listLabSubmissions(
    token: string,
    labId: string,
  ): Promise<{ labId: string; isPublished: boolean; submissions: LabSubmissionLookupItem[] }> {
    const res = await this.request<{
      labId: string;
      isPublished: boolean;
      submissions?: GatewaySubmissionSummaryDto[];
    }>(`/labs/${encodeURIComponent(labId)}/submissions`, { token });
    return {
      labId: res.labId ?? labId,
      isPublished: Boolean(res.isPublished),
      submissions: (res.submissions ?? []).map((s) => ({
        id: s.id,
        labId: s.labId,
        studentId: s.studentId,
        studentName: s.studentName ?? s.studentId,
        status: s.status,
        overallVerdict: s.overallVerdict ?? null,
        passedTests: s.passedTests ?? 0,
        totalTests: s.totalTests ?? 0,
        maxTimeMs: s.maxTimeMs ?? null,
        maxMemoryKb: s.maxMemoryKb ?? null,
        isCountedForGrade: Boolean(s.isCountedForGrade ?? s.isCounting),
        submittedAt: s.submittedAt,
      })),
    };
  }

  async listReviewQueue(
    token: string,
    labId: string,
    query: ReviewQueueQuery,
  ): Promise<ReviewQueuePageResult> {
    const params = new URLSearchParams();
    params.set('scope', query.scope);
    if (query.cursor) {
      params.set('cursor', query.cursor);
    }
    const res = await this.request<{
      labTitle?: string;
      isPublished?: boolean;
      publishedAt?: string | null;
      pendingReviewCount?: number;
      nextCursor?: string | null;
      items: GatewayReviewFindingDto[];
    }>(`/labs/${encodeURIComponent(labId)}/review-queue?${params.toString()}`, { token });

    // Group per-finding rows from D2 API by submissionId for the 3-column TA workbench
    const bySub = new Map<string, GatewayReviewFindingDto[]>();
    for (const item of res.items ?? []) {
      const list = bySub.get(item.submissionId) ?? [];
      list.push(item);
      bySub.set(item.submissionId, list);
    }

    const grouped: ReviewQueueItem[] = [...bySub.entries()].map(([submissionId, findings]) => {
      const first = findings[0];
      const bucket = deriveQueueBucket(findings);
      const violationCount = findings.filter((f) => f.verdict === 'violation').length;
      const unsureCount = findings.filter((f) => f.verdict === 'unsure').length;
      const pendingReviewCount = findings.filter((f) => f.reviewStatus === 'PENDING_REVIEW').length;
      return {
        submissionId,
        labId,
        studentId: first.studentId ?? '',
        studentName: first.studentName ?? first.studentId ?? submissionId,
        submittedAt: first.submittedAt ?? '',
        isCountedForGrade: Boolean(first.isCounting),
        overallVerdict: 'AC',
        checkerStatus: 'COMPLETED',
        queueBucket: bucket,
        summaryLabel:
          violationCount > 0
            ? `${violationCount} vi phạm`
            : unsureCount > 0
              ? `${unsureCount} cần TA xem`
              : 'Mẫu 10% pass',
        violationCount,
        unsureCount,
        pendingReviewCount,
        maxTimeMs: null,
        maxMemoryKb: null,
      };
    });

    const mappedFindings: ReviewQueueFindingItem[] = (res.items ?? []).map((item) => {
      const configured = item.configuredDeduction ?? 0;
      const proposed =
        item.proposedDeduction !== undefined
          ? item.proposedDeduction
          : item.verdict === 'violation'
            ? configured
            : 0;
      return {
        findingId: item.findingId ?? item.id ?? `${item.submissionId}_${item.constraintCode}`,
        submissionId: item.submissionId,
        studentId: item.studentId ?? '',
        studentName: item.studentName ?? item.studentId ?? item.submissionId,
        submittedAt: item.submittedAt ?? '',
        isCountedForGrade: Boolean(item.isCounting),
        constraintId: item.constraintId,
        constraintCode: item.constraintCode,
        constraintText: item.constraintText ?? item.constraintCode,
        configuredDeduction: configured,
        proposedDeduction: proposed,
        source: item.source,
        verdict: item.verdict,
        unsureReason: mapUnsureReason(item.unsureReason),
        evidence: (item.evidence ?? []).map((e) => ({ line: e.line, text: e.text })),
        reason: item.reason ?? null,
        isSampledPass: Boolean(item.isSampledPass),
        reviewStatus: item.reviewStatus ?? 'PENDING_REVIEW',
        taDecision: item.taDecision ?? null,
        taDeduction: item.taDeduction ?? null,
      };
    });

    const activeBucket = query.bucket && query.bucket !== 'ALL' ? query.bucket : null;
    const filteredFindings = activeBucket
      ? mappedFindings.filter((f) => findingMatchesBucket(f, activeBucket))
      : mappedFindings;
    const filteredSubIds = new Set(filteredFindings.map((f) => f.submissionId));

    const filtered = activeBucket
      ? grouped.filter((g) => g.queueBucket === activeBucket || filteredSubIds.has(g.submissionId))
      : grouped;

    const pendingHardRuleCount = (res.items ?? []).filter(
      (item) =>
        item.source === 'HARD_RULE' &&
        item.verdict === 'violation' &&
        item.reviewStatus === 'PENDING_REVIEW' &&
        (item.isCounting === undefined || item.isCounting),
    ).length;

    return {
      items: filtered,
      findings: filteredFindings,
      nextCursor: res.nextCursor ?? null,
      labTitle: res.labTitle,
      isPublished: res.isPublished,
      publishedAt: res.publishedAt ?? null,
      pendingReviewCount: res.pendingReviewCount,
      pendingHardRuleCount,
    };
  }

  async getTaSubmissionReview(
    token: string,
    submissionId: string,
  ): Promise<TaSubmissionReviewView> {
    const dto = await this.request<GatewayTaReviewResponseDto>(
      `/submissions/${encodeURIComponent(submissionId)}`,
      { token },
    );
    const findings: ConstraintVerdictDetail[] = (dto.findings ?? []).map(mapGatewayFindingToDetail);

    return {
      submissionId: dto.submission.id,
      labId: dto.submission.labId,
      labTitle: dto.labTitle ?? dto.submission.labId,
      publishedAt: dto.publishedAt ?? null,
      studentId: dto.submission.studentId,
      studentName: dto.studentName ?? dto.submission.studentId,
      submittedAt: dto.submission.submittedAt,
      isCountedForGrade: Boolean(dto.submission.isCounting),
      overallVerdict: dto.submission.overallVerdict ?? null,
      passedTests: dto.submission.passedTests ?? 0,
      totalTests: dto.submission.totalTests ?? 0,
      maxTimeMs: dto.submission.maxTimeMs ?? null,
      maxMemoryKb: dto.submission.maxMemoryKb ?? null,
      code: dto.submission.code,
      compileOutput: dto.submission.compileOutput ?? null,
      manualScore: dto.submission.manualScore ?? null,
      manualScoreReason: dto.submission.manualScoreReason ?? null,
      manualScoredBy: dto.submission.manualScoredBy ?? null,
      manualScoredAt: dto.submission.manualScoredAt ?? null,
      testVerdicts: (dto.testVerdicts ?? []).map((t) => ({
        ordinal: t.ordinal,
        verdict: t.verdict,
        timeMs: t.timeMs ?? undefined,
      })),
      checkerStatus:
        dto.submission.checkerStatus === 'COMPLETED'
          ? 'COMPLETED'
          : dto.submission.checkerStatus === 'NOT_APPLICABLE'
            ? 'NOT_APPLICABLE'
            : 'PENDING',
      queueBucket: deriveQueueBucket(dto.findings ?? []),
      constraintVerdicts: findings,
    };
  }

  async reviewFinding(
    token: string,
    labId: string,
    submissionId: string,
    findingId: string,
    input: TaReviewDecisionInput,
  ): Promise<ConstraintVerdictDetail> {
    const updated = await this.request<GatewayReviewFindingDto>(
      `/labs/${encodeURIComponent(labId)}/submissions/${encodeURIComponent(submissionId)}/findings/${encodeURIComponent(findingId)}`,
      {
        method: 'PATCH',
        token,
        body: input,
      },
    );
    return mapGatewayFindingToDetail(updated);
  }

  bulkApproveHardRuleViolations(
    token: string,
    labId: string,
    input: BulkApproveHardRuleInput = {},
  ): Promise<BulkApproveHardRuleResult> {
    return this.request<BulkApproveHardRuleResult>(
      `/labs/${encodeURIComponent(labId)}/review-queue/bulk-approve-hard-rule`,
      {
        method: 'POST',
        token,
        body: input,
      },
    );
  }

  setSubmissionManualScore(
    token: string,
    labId: string,
    submissionId: string,
    score: number | null,
    reason: string,
  ): Promise<SetManualScoreResult> {
    return this.request<SetManualScoreResult>(
      `/labs/${encodeURIComponent(labId)}/submissions/${encodeURIComponent(submissionId)}/manual-score`,
      {
        method: 'PATCH',
        token,
        body: { score, reason },
      },
    );
  }

  publishLab(token: string, labId: string): Promise<PublishLabResult> {
    return this.request<PublishLabResult>(`/labs/${encodeURIComponent(labId)}/publish`, {
      method: 'POST',
      token,
    });
  }

  submitGradeAppeal(
    token: string,
    labId: string,
    submissionId: string,
    findingId: string,
    reason: string,
  ): Promise<GradeAppealItem> {
    return this.request<GradeAppealItem>(
      `/labs/${encodeURIComponent(labId)}/submissions/${encodeURIComponent(submissionId)}/findings/${encodeURIComponent(findingId)}/appeals`,
      {
        method: 'POST',
        token,
        body: { reason },
      },
    );
  }

  listLabAppeals(
    token: string,
    labId: string,
    status?: GradeAppealStatus | 'ALL',
  ): Promise<LabAppealsResponse> {
    const query = status && status !== 'ALL' ? `?status=${encodeURIComponent(status)}` : '';
    return this.request<LabAppealsResponse>(`/labs/${encodeURIComponent(labId)}/appeals${query}`, {
      token,
    });
  }

  resolveGradeAppeal(
    token: string,
    labId: string,
    appealId: string,
    decision: 'ACCEPTED' | 'REJECTED',
    reason: string,
  ): Promise<GradeAppealItem> {
    return this.request<GradeAppealItem>(
      `/labs/${encodeURIComponent(labId)}/appeals/${encodeURIComponent(appealId)}`,
      {
        method: 'PATCH',
        token,
        body: { decision, reason },
      },
    );
  }

  getAdminObservability(token: string): Promise<AdminObservabilitySnapshot> {
    return this.request<AdminObservabilitySnapshot>('/admin/observability', { token });
  }

  getObservabilityLogs(
    token: string,
    query?: { submissionId?: string; traceId?: string; limit?: number },
  ): Promise<ObservabilityLogsResponse> {
    const params = new URLSearchParams();
    if (query?.submissionId?.trim()) {
      params.set('submissionId', query.submissionId.trim());
    }
    if (query?.traceId?.trim()) {
      params.set('traceId', query.traceId.trim());
    }
    if (typeof query?.limit === 'number' && Number.isFinite(query.limit)) {
      params.set('limit', String(query.limit));
    }
    const qs = params.toString();
    return this.request<ObservabilityLogsResponse>(`/admin/logs${qs ? `?${qs}` : ''}`, { token });
  }

  getSubmissionTrace(token: string, submissionId: string): Promise<SubmissionTraceView> {
    return this.request<SubmissionTraceView>(
      `/admin/traces/${encodeURIComponent(submissionId.trim())}`,
      { token },
    );
  }

  getObservabilityAlerts(token: string, limit?: number): Promise<SloAlertsResponse> {
    const qs =
      typeof limit === 'number' && Number.isFinite(limit)
        ? `?limit=${encodeURIComponent(limit)}`
        : '';
    return this.request<SloAlertsResponse>(`/admin/alerts${qs}`, { token });
  }

  triggerSloEvaluation(token: string, limit?: number): Promise<SloAlertsResponse> {
    const qs =
      typeof limit === 'number' && Number.isFinite(limit)
        ? `?limit=${encodeURIComponent(limit)}`
        : '';
    return this.request<SloAlertsResponse>(`/admin/alerts/evaluate${qs}`, {
      method: 'POST',
      token,
    });
  }
}
