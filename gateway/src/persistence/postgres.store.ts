import { HttpStatus, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import type { DbPoolSettings } from '../common/config';
import { problemException } from '../common/http-problems';
import type { KeysetCursor } from '../common/pagination';
import { deriveConstraintMetadataFromText } from '../labs/constraint-metadata.util';
import { computeConstraintRevisionPlan } from '../labs/constraint-revisions.util';
import {
  type AdminObservabilitySnapshot,
  type LabUsageMetricItem,
  type RecordSloAlertEventInput,
  type SloAlertEventRecord,
  buildTaReviewMetrics,
  buildUnsureMetrics,
  computeLabCapStatus,
  resolveLlmBudgetLimits,
  resolveSloWindowSec,
} from '../observability/observability.types';
import { getHttpMetricsSnapshot } from '../observability/http-metrics.tracker';
import {
  computeSeededPassSampleUpdates,
  generateLabSampleSeed,
} from '../submissions/pass-sampling';
import type { ReviewStatus } from '../submissions/submissions.types';
import {
  CheckerCompletionInput,
  ClassRecord,
  ConstraintFindingRecord,
  ConstraintRevisionAction,
  ConstraintRevisionRecord,
  CreateGradeAppealInput,
  CreateStudentUserInput,
  DEFAULT_SUBMISSION_LIMITS,
  GradeAppealRecord,
  GradeAppealStatus,
  JudgeCompletionInput,
  JudgeVerdict,
  Lab,
  LabConstraint,
  LabTestCase,
  ManualScoreResult,
  RefreshRotationResult,
  RefreshTokenRecord,
  ResolveGradeAppealInput,
  SetManualScoreInput,
  StoredUser,
  StudentScoreAdjustmentItem,
  Submission,
  SubmissionJob,
  SubmissionJobStage,
  SubmissionJobStatus,
  SubmissionResponse,
  SubmissionTestResult,
  TaFindingReviewInput,
  TaReviewQueueEntry,
  UpdateLabConstraintsResult,
  UserProfile,
  UserRole,
} from '../submissions/submissions.types';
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
import { assertMigrationsApplied } from './migrations';
import {
  centipointsToPoints,
  mapConstraintFindingRow,
  mapConstraintRow,
  mapLabRow,
  mapSubmissionRow,
  mapTestCaseRow,
  mapUserRow,
  parseJsonColumn,
  pointsToCentipoints,
  toIsoString,
  usdToMicros,
} from './mappers';
import type { PgClientLike, PgPoolLike, PgQueryResult } from './pg.types';

export type { PgClientLike, PgPoolLike, PgQueryResult };

export interface AtomicCreateSubmissionParams {
  labId: string;
  studentId: string;
  code: string;
  idempotencyKey: string;
  payloadHash: string;
  receivedAt: number;
  traceId?: string;
}

export interface OptionalIdempotencyParams {
  actorId: string;
  idempotencyKey: string;
  payloadHash: string;
  nowMs: number;
}

function isPgUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    String((err as { code?: unknown }).code) === '23505'
  );
}

export function buildSubmissionJob(
  submission: Submission,
  lab: Lab,
  createdAt: string,
  studentIdentifiers?: ReadonlyArray<string>,
): SubmissionJob {
  const cpuTimeSec = lab.cpuTimeLimitSec ?? DEFAULT_SUBMISSION_LIMITS.cpuTimeSec;
  const memoryMb = lab.memoryLimitMb ?? DEFAULT_SUBMISSION_LIMITS.memoryMb;
  const normalizedIdentifiers = [
    ...new Set(
      [submission.studentId, ...(studentIdentifiers ?? [])]
        .map((value) => value.trim())
        .filter((value) => value.length > 0),
    ),
  ];
  return {
    id: `job_${randomUUID()}`,
    submissionId: submission.id,
    traceId: submission.traceId ?? null,
    labId: submission.labId,
    studentId: submission.studentId,
    studentIdentifiers: normalizedIdentifiers,
    statement: lab.statement ?? '',
    code: submission.code,
    submittedAt: submission.submittedAt,
    limits: {
      ...DEFAULT_SUBMISSION_LIMITS,
      cpuTimeSec,
      wallTimeSec: Math.max(cpuTimeSec * 3, DEFAULT_SUBMISSION_LIMITS.wallTimeSec),
      memoryMb,
    },
    testCases: (lab.testCases ?? []).map((tc) => ({
      id: tc.id,
      input: tc.input,
      expectedOutput: tc.expectedOutput,
    })),
    constraints: (lab.constraints ?? []).map((c) => ({ ...c })),
    stage: 'JUDGE',
    status: 'PENDING',
    attempts: 0,
    lastError: null,
    createdAt,
  };
}

function resolveConstraintPersistenceMeta(c: LabConstraint): {
  checkType: 'HARD_RULE' | 'LLM';
  banPatterns: string[];
} {
  // Proposal §2.1 single source of truth: derive HARD_RULE & banPatterns directly from constraint_text
  // so DB metadata always matches Python Checker (checker/src/hard_rules.py).
  return deriveConstraintMetadataFromText(c.text);
}

@Injectable()
export class PostgresPersistence implements OnModuleInit, OnModuleDestroy {
  private readonly pool: PgPoolLike | undefined;
  private readonly databaseUrl: string | undefined;
  private readonly ownsPool: boolean = false;
  private verified = false;

  constructor(databaseUrl?: string, injectedPool?: PgPoolLike, poolSettings?: DbPoolSettings) {
    if (injectedPool) {
      this.pool = injectedPool;
      this.ownsPool = false;
    } else if (databaseUrl && databaseUrl.trim().length > 0) {
      this.databaseUrl = databaseUrl.trim();
      const settings: DbPoolSettings = poolSettings ?? {
        max: 15,
        connectionTimeoutMillis: 5000,
        idleTimeoutMillis: 30000,
        statementTimeoutMs: 10000,
      };
      this.pool = new Pool({
        connectionString: this.databaseUrl,
        max: settings.max,
        connectionTimeoutMillis: settings.connectionTimeoutMillis,
        idleTimeoutMillis: settings.idleTimeoutMillis,
        statement_timeout: settings.statementTimeoutMs,
      }) as unknown as PgPoolLike;
      this.ownsPool = true;
    }
  }

  isEnabled(): boolean {
    return Boolean(this.pool);
  }

  getDatabaseUrl(): string | undefined {
    return this.databaseUrl;
  }

  /**
   * Verifies connectivity and confirms explicit migrations were applied.
   * Never runs DDL or seeds weak demo accounts automatically on startup (Session 04 & 08).
   */
  async onModuleInit(): Promise<void> {
    if (!this.pool || this.verified) {
      return;
    }
    await this.pool.query('SELECT 1');
    await assertMigrationsApplied(this.pool);
    this.verified = true;
  }

  async onModuleDestroy(): Promise<void> {
    if (this.ownsPool && this.pool) {
      await this.pool.end();
    }
  }

  async checkHealth(): Promise<boolean> {
    if (!this.pool) {
      return true;
    }
    try {
      await this.pool.query('SELECT 1');
      return true;
    } catch {
      return false;
    }
  }

  private requirePool(): PgPoolLike {
    if (!this.pool) {
      throw new Error('PostgresPersistence is not configured.');
    }
    return this.pool;
  }

  // --- Users, Classes & Memberships (Normalized tables) ---

  private async resolveUserClasses(userId: string, role: string): Promise<string[]> {
    if (role === 'TA') {
      return this.taClasses(userId);
    }
    if (role === 'STUDENT') {
      return this.activeClasses(userId);
    }
    return [];
  }

  async findUserByUsername(username: string): Promise<StoredUser | undefined> {
    const res = await this.requirePool().query(
      'SELECT * FROM users WHERE LOWER(username) = LOWER($1) AND is_active = TRUE',
      [username.trim()],
    );
    const row = res.rows[0];
    if (!row) {
      return undefined;
    }
    const classIds = await this.resolveUserClasses(String(row.id), String(row.role));
    return mapUserRow(row, classIds);
  }

  async findUserByEmail(email: string): Promise<StoredUser | undefined> {
    const res = await this.requirePool().query(
      'SELECT * FROM users WHERE LOWER(email) = LOWER($1) AND is_active = TRUE',
      [email],
    );
    const row = res.rows[0];
    if (!row) {
      return undefined;
    }
    const classIds = await this.resolveUserClasses(String(row.id), String(row.role));
    return mapUserRow(row, classIds);
  }

  async findUserById(id: string): Promise<StoredUser | undefined> {
    const res = await this.requirePool().query(
      'SELECT * FROM users WHERE id = $1 AND is_active = TRUE',
      [id],
    );
    const row = res.rows[0];
    if (!row) {
      return undefined;
    }
    const classIds = await this.resolveUserClasses(String(row.id), String(row.role));
    return mapUserRow(row, classIds);
  }

  /**
   * Keyset-paginated active user directory for ADMIN staff assignment (GET /users).
   * Strictly omits password_hash and fetches limit + 1 rows ordered by (created_at DESC, id DESC).
   */
  async listUsersPage(
    role: UserRole | null,
    cursor: KeysetCursor | null,
    limit: number,
  ): Promise<Array<UserProfile & { createdAt: string }>> {
    const params: unknown[] = [];
    const clauses: string[] = ['is_active = TRUE'];
    if (role) {
      params.push(role);
      clauses.push(`role = $${params.length}`);
    }
    if (cursor) {
      params.push(cursor.t, cursor.id);
      clauses.push(`(created_at, id) < ($${params.length - 1}::timestamptz, $${params.length})`);
    }
    params.push(limit + 1);
    const res = await this.requirePool().query(
      `SELECT id, username, email, display_name, role, created_at
       FROM users
       WHERE ${clauses.join(' AND ')}
       ORDER BY created_at DESC, id DESC
       LIMIT $${params.length}`,
      params,
    );
    if (res.rows.length === 0) {
      return [];
    }
    const userIds = res.rows.map((r) => String(r.id));
    const [staffRes, enrollRes] = await Promise.all([
      this.requirePool().query<{ ta_id: string; class_id: string }>(
        'SELECT ta_id, class_id FROM class_staff WHERE ta_id = ANY($1::text[]) ORDER BY class_id ASC',
        [userIds],
      ),
      this.requirePool().query<{ student_id: string; class_id: string }>(
        "SELECT student_id, class_id FROM class_enrollments WHERE student_id = ANY($1::text[]) AND status = 'ACTIVE' ORDER BY class_id ASC",
        [userIds],
      ),
    ]);
    const taClassesByUser = new Map<string, string[]>();
    for (const row of staffRes.rows) {
      const list = taClassesByUser.get(String(row.ta_id)) ?? [];
      list.push(String(row.class_id));
      taClassesByUser.set(String(row.ta_id), list);
    }
    const stuClassesByUser = new Map<string, string[]>();
    for (const row of enrollRes.rows) {
      const list = stuClassesByUser.get(String(row.student_id)) ?? [];
      list.push(String(row.class_id));
      stuClassesByUser.set(String(row.student_id), list);
    }

    return res.rows.map((row) => {
      const uid = String(row.id);
      const userRole = String(row.role) as UserRole;
      const classIds =
        userRole === 'TA'
          ? (taClassesByUser.get(uid) ?? [])
          : userRole === 'STUDENT'
            ? (stuClassesByUser.get(uid) ?? [])
            : [];
      return {
        id: uid,
        username: String(row.username),
        email: String(row.email ?? `${String(row.username)}@leetkob.edu.vn`),
        displayName: String(row.display_name ?? row.username),
        role: userRole,
        classIds,
        createdAt: toIsoString(row.created_at ?? new Date().toISOString()),
      };
    });
  }

  async taClasses(taId: string): Promise<string[]> {
    const res = await this.requirePool().query<{ class_id: string }>(
      'SELECT class_id FROM class_staff WHERE ta_id = $1 ORDER BY class_id ASC',
      [taId],
    );
    return res.rows.map((row) => String(row.class_id));
  }

  async activeClasses(studentId: string): Promise<string[]> {
    const res = await this.requirePool().query<{ class_id: string }>(
      "SELECT class_id FROM class_enrollments WHERE student_id = $1 AND status = 'ACTIVE' ORDER BY class_id ASC",
      [studentId],
    );
    return res.rows.map((row) => String(row.class_id));
  }

  async listClassesForUser(userId: string, role: string): Promise<ClassRecord[]> {
    let res: PgQueryResult;
    if (role === 'ADMIN') {
      res = await this.requirePool().query(
        'SELECT id, code, name, term, invite_code, created_by FROM classes ORDER BY created_at DESC, id DESC',
      );
    } else if (role === 'TA') {
      res = await this.requirePool().query(
        `SELECT c.id, c.code, c.name, c.term, c.invite_code, c.created_by
         FROM classes c
         INNER JOIN class_staff cs ON cs.class_id = c.id
         WHERE cs.ta_id = $1
         ORDER BY c.created_at DESC, c.id DESC`,
        [userId],
      );
    } else {
      res = await this.requirePool().query(
        `SELECT c.id, c.code, c.name, c.term, c.invite_code, c.created_by
         FROM classes c
         INNER JOIN class_enrollments ce ON ce.class_id = c.id
         WHERE ce.student_id = $1 AND ce.status = 'ACTIVE'
         ORDER BY c.created_at DESC, c.id DESC`,
        [userId],
      );
    }
    return res.rows.map((row) => ({
      id: String(row.id),
      code: String(row.code),
      name: String(row.name),
      term: String(row.term),
      inviteCode: row.invite_code ? String(row.invite_code) : null,
      createdBy: row.created_by ? String(row.created_by) : null,
    }));
  }

  async listClassSummariesForUser(
    userId: string,
    role: string,
  ): Promise<
    Array<
      ClassRecord & {
        taIds: string[];
        studentCount: number;
        labCount: number;
        createdAt: string;
      }
    >
  > {
    const baseSelect = `
      SELECT
        c.id,
        c.code,
        c.name,
        c.term,
        c.invite_code,
        c.created_by,
        c.created_at,
        COALESCE(
          (SELECT array_agg(cs2.ta_id ORDER BY cs2.ta_id ASC)
           FROM class_staff cs2
           WHERE cs2.class_id = c.id),
          ARRAY[]::text[]
        ) AS ta_ids,
        (SELECT COUNT(*)::int
         FROM class_enrollments ce2
         WHERE ce2.class_id = c.id AND ce2.status = 'ACTIVE') AS student_count,
        (SELECT COUNT(*)::int
         FROM labs l2
         WHERE l2.class_id = c.id) AS lab_count
      FROM classes c
    `;
    let res: PgQueryResult;
    if (role === 'ADMIN') {
      res = await this.requirePool().query(`${baseSelect} ORDER BY c.created_at DESC, c.id DESC`);
    } else if (role === 'TA') {
      res = await this.requirePool().query(
        `${baseSelect}
         INNER JOIN class_staff cs ON cs.class_id = c.id
         WHERE cs.ta_id = $1
         ORDER BY c.created_at DESC, c.id DESC`,
        [userId],
      );
    } else {
      res = await this.requirePool().query(
        `${baseSelect}
         INNER JOIN class_enrollments ce ON ce.class_id = c.id
         WHERE ce.student_id = $1 AND ce.status = 'ACTIVE'
         ORDER BY c.created_at DESC, c.id DESC`,
        [userId],
      );
    }
    return res.rows.map((row) => ({
      id: String(row.id),
      code: String(row.code),
      name: String(row.name),
      term: String(row.term),
      inviteCode: row.invite_code ? String(row.invite_code) : null,
      createdBy: row.created_by ? String(row.created_by) : null,
      taIds: Array.isArray(row.ta_ids) ? row.ta_ids.map((id) => String(id)) : [],
      studentCount: Number(row.student_count ?? 0),
      labCount: Number(row.lab_count ?? 0),
      createdAt:
        row.created_at instanceof Date
          ? row.created_at.toISOString()
          : String(row.created_at ?? new Date().toISOString()),
    }));
  }

  /**
   * Keyset-paginated class summary query (docs/engineering-rules.md §3 — never OFFSET).
   * Fetches limit + 1 rows ordered by (created_at DESC, id DESC) so caller knows if more exist.
   */
  async listClassSummariesPageForUser(
    userId: string,
    role: string,
    cursor: KeysetCursor | null,
    limit: number,
  ): Promise<
    Array<
      ClassRecord & {
        taIds: string[];
        studentCount: number;
        labCount: number;
        createdAt: string;
      }
    >
  > {
    const baseSelect = `
      SELECT
        c.id,
        c.code,
        c.name,
        c.term,
        c.invite_code,
        c.created_by,
        c.created_at,
        COALESCE(
          (SELECT array_agg(cs2.ta_id ORDER BY cs2.ta_id ASC)
           FROM class_staff cs2
           WHERE cs2.class_id = c.id),
          ARRAY[]::text[]
        ) AS ta_ids,
        (SELECT COUNT(*)::int
         FROM class_enrollments ce2
         WHERE ce2.class_id = c.id AND ce2.status = 'ACTIVE') AS student_count,
        (SELECT COUNT(*)::int
         FROM labs l2
         WHERE l2.class_id = c.id) AS lab_count
      FROM classes c
    `;
    const params: unknown[] = [];
    let joinSql = '';
    const whereClauses: string[] = [];

    if (role === 'TA') {
      joinSql = 'INNER JOIN class_staff cs ON cs.class_id = c.id';
      params.push(userId);
      whereClauses.push(`cs.ta_id = $${params.length}`);
    } else if (role !== 'ADMIN') {
      joinSql = 'INNER JOIN class_enrollments ce ON ce.class_id = c.id';
      params.push(userId);
      whereClauses.push(`ce.student_id = $${params.length} AND ce.status = 'ACTIVE'`);
    }

    if (cursor) {
      params.push(cursor.t, cursor.id);
      whereClauses.push(
        `(c.created_at, c.id) < ($${params.length - 1}::timestamptz, $${params.length})`,
      );
    }

    params.push(limit + 1);
    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    const sql = `${baseSelect} ${joinSql} ${whereSql} ORDER BY c.created_at DESC, c.id DESC LIMIT $${params.length}`;
    const res = await this.requirePool().query(sql, params);

    return res.rows.map((row) => ({
      id: String(row.id),
      code: String(row.code),
      name: String(row.name),
      term: String(row.term),
      inviteCode: row.invite_code ? String(row.invite_code) : null,
      createdBy: row.created_by ? String(row.created_by) : null,
      taIds: Array.isArray(row.ta_ids) ? row.ta_ids.map((id) => String(id)) : [],
      studentCount: Number(row.student_count ?? 0),
      labCount: Number(row.lab_count ?? 0),
      createdAt:
        row.created_at instanceof Date
          ? row.created_at.toISOString()
          : String(row.created_at ?? new Date().toISOString()),
    }));
  }

  async getClassSummaryByInviteCode(inviteCode: string): Promise<
    | (ClassRecord & {
        taIds: string[];
        studentCount: number;
        labCount: number;
        createdAt: string;
      })
    | undefined
  > {
    const res = await this.requirePool().query(
      `SELECT
         c.id,
         c.code,
         c.name,
         c.term,
         c.invite_code,
         c.created_by,
         c.created_at,
         COALESCE(
           (SELECT array_agg(cs2.ta_id ORDER BY cs2.ta_id ASC)
            FROM class_staff cs2
            WHERE cs2.class_id = c.id),
           ARRAY[]::text[]
         ) AS ta_ids,
         (SELECT COUNT(*)::int
          FROM class_enrollments ce2
          WHERE ce2.class_id = c.id AND ce2.status = 'ACTIVE') AS student_count,
         (SELECT COUNT(*)::int
          FROM labs l2
          WHERE l2.class_id = c.id) AS lab_count
       FROM classes c
       WHERE c.invite_code IS NOT NULL AND UPPER(c.invite_code) = UPPER($1)
       LIMIT 1`,
      [inviteCode.trim()],
    );
    const row = res.rows[0];
    if (!row) {
      return undefined;
    }
    return {
      id: String(row.id),
      code: String(row.code),
      name: String(row.name),
      term: String(row.term),
      inviteCode: row.invite_code ? String(row.invite_code) : null,
      createdBy: row.created_by ? String(row.created_by) : null,
      taIds: Array.isArray(row.ta_ids) ? row.ta_ids.map((id) => String(id)) : [],
      studentCount: Number(row.student_count ?? 0),
      labCount: Number(row.lab_count ?? 0),
      createdAt:
        row.created_at instanceof Date
          ? row.created_at.toISOString()
          : String(row.created_at ?? new Date().toISOString()),
    };
  }

  async enrollStudentInClass(classId: string, studentId: string): Promise<void> {
    await this.requirePool().query(
      `INSERT INTO class_enrollments (id, class_id, student_id, status)
       VALUES ($1, $2, $3, 'ACTIVE')
       ON CONFLICT (class_id, student_id) DO UPDATE SET status = 'ACTIVE'`,
      [`mem_${randomUUID()}`, classId, studentId],
    );
  }

  async createClass<TResponse extends ClassRecord = ClassRecord>(
    cls: TResponse,
    taIds: ReadonlyArray<string> = [],
    idempotency?: OptionalIdempotencyParams,
  ): Promise<TResponse> {
    const client = await this.requirePool().connect();
    try {
      await client.query('BEGIN');
      if (idempotency) {
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [idempotency.actorId]);
        const cachedRes = await client.query(
          `SELECT payload_hash, response_body, expires_at
           FROM idempotency_records
           WHERE student_id = $1 AND idempotency_key = $2`,
          [idempotency.actorId, idempotency.idempotencyKey],
        );
        const cached = cachedRes.rows[0];
        if (cached) {
          if (Date.parse(toIsoString(cached.expires_at)) > idempotency.nowMs) {
            if (String(cached.payload_hash) !== idempotency.payloadHash) {
              throw problemException(
                HttpStatus.CONFLICT,
                'The provided Idempotency-Key has already been used with different request parameters.',
                'idempotency-conflict',
              );
            }
            await client.query('COMMIT');
            return parseJsonColumn<TResponse>(cached.response_body, cls);
          }
          await client.query(
            'DELETE FROM idempotency_records WHERE student_id = $1 AND idempotency_key = $2',
            [idempotency.actorId, idempotency.idempotencyKey],
          );
        }
      }

      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `class_code:${cls.code.toLowerCase()}`,
      ]);
      const dupRes = await client.query('SELECT id FROM classes WHERE LOWER(code) = LOWER($1)', [
        cls.code,
      ]);
      if (dupRes.rows.length > 0) {
        throw problemException(HttpStatus.CONFLICT, `Class code '${cls.code}' already exists.`);
      }

      await client.query(
        `INSERT INTO classes (id, code, name, term, invite_code, created_by)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          cls.id,
          cls.code.trim(),
          cls.name.trim(),
          cls.term.trim(),
          cls.inviteCode ? cls.inviteCode.trim().toUpperCase() : null,
          cls.createdBy,
        ],
      );
      for (const taId of taIds) {
        await client.query(
          `INSERT INTO class_staff (class_id, ta_id)
           VALUES ($1, $2)
           ON CONFLICT (class_id, ta_id) DO NOTHING`,
          [cls.id, taId],
        );
      }

      if (idempotency) {
        const nowIso = new Date(idempotency.nowMs).toISOString();
        const expiresAt = new Date(idempotency.nowMs + 24 * 60 * 60 * 1000).toISOString();
        await client.query(
          `INSERT INTO idempotency_records (
             student_id, lab_id, idempotency_key, payload_hash, status_code,
             response_headers, response_body, created_at, expires_at
           ) VALUES ($1, NULL, $2, $3, 201, $4::jsonb, $5::jsonb, $6, $7)
           ON CONFLICT (student_id, idempotency_key) DO UPDATE SET
             lab_id = EXCLUDED.lab_id,
             payload_hash = EXCLUDED.payload_hash,
             status_code = EXCLUDED.status_code,
             response_headers = EXCLUDED.response_headers,
             response_body = EXCLUDED.response_body,
             created_at = EXCLUDED.created_at,
             expires_at = EXCLUDED.expires_at`,
          [
            idempotency.actorId,
            idempotency.idempotencyKey,
            idempotency.payloadHash,
            JSON.stringify({ Location: `/classes/${cls.id}`, 'Content-Type': 'application/json' }),
            JSON.stringify(cls),
            nowIso,
            expiresAt,
          ],
        );
      }

      await client.query('COMMIT');
      return cls;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure
      }
      if (isPgUniqueViolation(err)) {
        throw problemException(HttpStatus.CONFLICT, `Class code '${cls.code}' already exists.`);
      }
      throw err;
    } finally {
      client.release();
    }
  }

  // --- Labs (Normalized lab_test_cases & lab_constraints) ---

  async saveLab(lab: Lab, idempotency?: OptionalIdempotencyParams): Promise<Lab> {
    const client = await this.requirePool().connect();
    try {
      await client.query('BEGIN');
      if (idempotency) {
        await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [idempotency.actorId]);
        const cachedRes = await client.query(
          `SELECT payload_hash, response_body, expires_at
           FROM idempotency_records
           WHERE student_id = $1 AND idempotency_key = $2`,
          [idempotency.actorId, idempotency.idempotencyKey],
        );
        const cached = cachedRes.rows[0];
        if (cached) {
          if (Date.parse(toIsoString(cached.expires_at)) > idempotency.nowMs) {
            if (String(cached.payload_hash) !== idempotency.payloadHash) {
              throw problemException(
                HttpStatus.CONFLICT,
                'The provided Idempotency-Key has already been used with different request parameters.',
                'idempotency-conflict',
              );
            }
            await client.query('COMMIT');
            return parseJsonColumn<Lab>(cached.response_body, lab);
          }
          await client.query(
            'DELETE FROM idempotency_records WHERE student_id = $1 AND idempotency_key = $2',
            [idempotency.actorId, idempotency.idempotencyKey],
          );
        }
      }
      const openedAt =
        lab.openedAt ??
        new Date(Math.min(Date.now(), Date.parse(lab.deadline) - 1000)).toISOString();
      const publishedAt =
        lab.publishedAt !== undefined
          ? lab.publishedAt
          : lab.isPublished
            ? new Date().toISOString()
            : null;

      await client.query(
        `INSERT INTO labs (
           id, class_id, title, statement, opened_at, deadline,
           cpu_time_limit_sec, memory_limit_mb, max_payload_bytes,
           is_active, published_at, created_by, sample_seed
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
         ON CONFLICT (id) DO UPDATE SET
           title = EXCLUDED.title,
           statement = EXCLUDED.statement,
           opened_at = EXCLUDED.opened_at,
           deadline = EXCLUDED.deadline,
           cpu_time_limit_sec = EXCLUDED.cpu_time_limit_sec,
           memory_limit_mb = EXCLUDED.memory_limit_mb,
           is_active = EXCLUDED.is_active,
           published_at = EXCLUDED.published_at`,
        [
          lab.id,
          lab.classId,
          lab.title,
          lab.statement ?? '',
          openedAt,
          lab.deadline,
          lab.cpuTimeLimitSec ?? 1,
          lab.memoryLimitMb ?? 256,
          65536,
          lab.isActive,
          publishedAt,
          lab.createdBy ?? null,
          generateLabSampleSeed(),
        ],
      );

      if (lab.testCases) {
        const retainedTcIds: string[] = [];
        const tcPrefix = `tc_${lab.id}_`;
        for (let idx = 0; idx < lab.testCases.length; idx += 1) {
          const tc = lab.testCases[idx];
          const rawTcId = (tc.id ?? '').trim() || String(idx + 1);
          // Scope primary key by lab.id so two labs submitting 'tc_1' never overwrite each other
          const tcId = rawTcId.startsWith(tcPrefix) ? rawTcId : `${tcPrefix}${rawTcId}`;
          retainedTcIds.push(tcId);
          await client.query(
            `INSERT INTO lab_test_cases (id, lab_id, ordinal, is_hidden, input, expected_output)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (id) DO UPDATE SET
               ordinal = EXCLUDED.ordinal,
               is_hidden = EXCLUDED.is_hidden,
               input = EXCLUDED.input,
               expected_output = EXCLUDED.expected_output`,
            [
              tcId,
              lab.id,
              tc.ordinal ?? idx + 1,
              Boolean(tc.isHidden),
              tc.input,
              tc.expectedOutput,
            ],
          );
        }
        if (retainedTcIds.length > 0) {
          await client.query(
            'DELETE FROM lab_test_cases WHERE lab_id = $1 AND NOT (id = ANY($2::text[]))',
            [lab.id, retainedTcIds],
          );
        } else {
          await client.query('DELETE FROM lab_test_cases WHERE lab_id = $1', [lab.id]);
        }
      }

      if (lab.constraints) {
        const retainedConIds: string[] = [];
        for (let idx = 0; idx < lab.constraints.length; idx += 1) {
          const c = lab.constraints[idx];
          const code = (c.code ?? c.id).trim();
          const rowId = `con_${lab.id}_${code}`;
          const derivedMeta = resolveConstraintPersistenceMeta(c);
          retainedConIds.push(rowId);
          await client.query(
            `INSERT INTO lab_constraints (
               id, lab_id, constraint_code, check_type, constraint_text,
               ban_patterns, deduction_centipoints, ordinal
             ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)
             ON CONFLICT (id) DO UPDATE SET
               constraint_code = EXCLUDED.constraint_code,
               check_type = EXCLUDED.check_type,
               constraint_text = EXCLUDED.constraint_text,
               ban_patterns = EXCLUDED.ban_patterns,
               deduction_centipoints = EXCLUDED.deduction_centipoints,
               ordinal = EXCLUDED.ordinal`,
            [
              rowId,
              lab.id,
              code,
              derivedMeta.checkType,
              c.text,
              JSON.stringify(derivedMeta.banPatterns),
              pointsToCentipoints(c.deduction),
              idx + 1,
            ],
          );
        }
        if (retainedConIds.length > 0) {
          await client.query(
            'DELETE FROM lab_constraints WHERE lab_id = $1 AND NOT (id = ANY($2::text[]))',
            [lab.id, retainedConIds],
          );
        } else {
          await client.query('DELETE FROM lab_constraints WHERE lab_id = $1', [lab.id]);
        }
      }

      if (idempotency) {
        const nowIso = new Date(idempotency.nowMs).toISOString();
        const expiresAt = new Date(idempotency.nowMs + 24 * 60 * 60 * 1000).toISOString();
        await client.query(
          `INSERT INTO idempotency_records (
             student_id, lab_id, idempotency_key, payload_hash, status_code,
             response_headers, response_body, created_at, expires_at
           ) VALUES ($1, $2, $3, $4, 201, $5::jsonb, $6::jsonb, $7, $8)
           ON CONFLICT (student_id, idempotency_key) DO UPDATE SET
             lab_id = EXCLUDED.lab_id,
             payload_hash = EXCLUDED.payload_hash,
             status_code = EXCLUDED.status_code,
             response_headers = EXCLUDED.response_headers,
             response_body = EXCLUDED.response_body,
             created_at = EXCLUDED.created_at,
             expires_at = EXCLUDED.expires_at`,
          [
            idempotency.actorId,
            lab.id,
            idempotency.idempotencyKey,
            idempotency.payloadHash,
            JSON.stringify({ Location: `/labs/${lab.id}`, 'Content-Type': 'application/json' }),
            JSON.stringify(lab),
            nowIso,
            expiresAt,
          ],
        );
      }

      await client.query('COMMIT');
      return lab;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure
      }
      throw err;
    } finally {
      client.release();
    }
  }

  private async loadLabChildren(
    labId: string,
    includeHiddenTests: boolean,
    executor: Pick<PgPoolLike, 'query'> = this.requirePool(),
  ): Promise<{ testCases: LabTestCase[]; constraints: LabConstraint[] }> {
    const tcQuery = includeHiddenTests
      ? 'SELECT id, ordinal, is_hidden, input, expected_output FROM lab_test_cases WHERE lab_id = $1 ORDER BY ordinal ASC'
      : 'SELECT id, ordinal, is_hidden, input, expected_output FROM lab_test_cases WHERE lab_id = $1 AND is_hidden = FALSE ORDER BY ordinal ASC';

    const [tcRes, conRes] = await Promise.all([
      executor.query(tcQuery, [labId]),
      executor.query(
        'SELECT id, constraint_code, check_type, constraint_text, ban_patterns, deduction_centipoints, ordinal FROM lab_constraints WHERE lab_id = $1 ORDER BY ordinal ASC',
        [labId],
      ),
    ]);

    return {
      testCases: tcRes.rows.map(mapTestCaseRow),
      constraints: conRes.rows.map(mapConstraintRow),
    };
  }

  async getLab(id: string): Promise<Lab | undefined> {
    const res = await this.requirePool().query('SELECT * FROM labs WHERE id = $1', [id]);
    const row = res.rows[0];
    if (!row) {
      return undefined;
    }
    const { testCases, constraints } = await this.loadLabChildren(id, true);
    return mapLabRow(row, testCases, constraints);
  }

  /**
   * Student-safe SQL query (FAQ-02 & Session 06):
   * Hidden test cases are filtered inside PostgreSQL (`is_hidden = FALSE`) and never loaded into Node memory.
   */
  async getStudentLab(id: string): Promise<Lab | undefined> {
    const res = await this.requirePool().query('SELECT * FROM labs WHERE id = $1', [id]);
    const row = res.rows[0];
    if (!row) {
      return undefined;
    }
    const { testCases, constraints } = await this.loadLabChildren(id, false);
    return mapLabRow(row, testCases, constraints);
  }

  async getAllLabs(allowedClassIds?: string[] | null, studentOnly = false): Promise<Lab[]> {
    const res =
      allowedClassIds && allowedClassIds.length > 0
        ? await this.requirePool().query(
            'SELECT * FROM labs WHERE class_id = ANY($1::text[]) ORDER BY created_at DESC, id DESC',
            [allowedClassIds],
          )
        : allowedClassIds && allowedClassIds.length === 0
          ? { rows: [] as Record<string, unknown>[], rowCount: 0 }
          : await this.requirePool().query('SELECT * FROM labs ORDER BY created_at DESC, id DESC');

    if (res.rows.length === 0) {
      return [];
    }

    const labIds = res.rows.map((row) => String(row.id));
    const tcBatchQuery = studentOnly
      ? 'SELECT id, lab_id, ordinal, is_hidden, input, expected_output FROM lab_test_cases WHERE lab_id = ANY($1::text[]) AND is_hidden = FALSE ORDER BY lab_id ASC, ordinal ASC'
      : 'SELECT id, lab_id, ordinal, is_hidden, input, expected_output FROM lab_test_cases WHERE lab_id = ANY($1::text[]) ORDER BY lab_id ASC, ordinal ASC';

    const [tcRes, conRes] = await Promise.all([
      this.requirePool().query(tcBatchQuery, [labIds]),
      this.requirePool().query(
        'SELECT id, lab_id, constraint_code, check_type, constraint_text, ban_patterns, deduction_centipoints, ordinal FROM lab_constraints WHERE lab_id = ANY($1::text[]) ORDER BY lab_id ASC, ordinal ASC',
        [labIds],
      ),
    ]);

    const tcByLab = new Map<string, LabTestCase[]>();
    for (const tcRow of tcRes.rows) {
      const lid = String(tcRow.lab_id ?? '');
      const list = tcByLab.get(lid) ?? [];
      list.push(mapTestCaseRow(tcRow));
      tcByLab.set(lid, list);
    }

    const conByLab = new Map<string, LabConstraint[]>();
    for (const conRow of conRes.rows) {
      const lid = String(conRow.lab_id ?? '');
      const list = conByLab.get(lid) ?? [];
      list.push(mapConstraintRow(conRow));
      conByLab.set(lid, list);
    }

    return res.rows.map((row) => {
      const lid = String(row.id);
      return mapLabRow(row, tcByLab.get(lid) ?? [], conByLab.get(lid) ?? []);
    });
  }

  /**
   * Keyset-paginated class labs query backed by idx_labs_class_cursor (never OFFSET).
   * Fetches limit + 1 rows ordered by (created_at DESC, id DESC).
   */
  async listClassLabsPage(
    classId: string,
    studentOnly: boolean,
    cursor: KeysetCursor | null,
    limit: number,
  ): Promise<Lab[]> {
    const params: unknown[] = [classId];
    let cursorClause = '';
    if (cursor) {
      params.push(cursor.t, cursor.id);
      cursorClause = `AND (created_at, id) < ($${params.length - 1}::timestamptz, $${params.length})`;
    }
    params.push(limit + 1);
    const res = await this.requirePool().query(
      `SELECT * FROM labs
       WHERE class_id = $1 ${cursorClause}
       ORDER BY created_at DESC, id DESC
       LIMIT $${params.length}`,
      params,
    );
    if (res.rows.length === 0) {
      return [];
    }

    const labIds = res.rows.map((row) => String(row.id));
    const tcBatchQuery = studentOnly
      ? 'SELECT id, lab_id, ordinal, is_hidden, input, expected_output FROM lab_test_cases WHERE lab_id = ANY($1::text[]) AND is_hidden = FALSE ORDER BY lab_id ASC, ordinal ASC'
      : 'SELECT id, lab_id, ordinal, is_hidden, input, expected_output FROM lab_test_cases WHERE lab_id = ANY($1::text[]) ORDER BY lab_id ASC, ordinal ASC';

    const [tcRes, conRes] = await Promise.all([
      this.requirePool().query(tcBatchQuery, [labIds]),
      this.requirePool().query(
        'SELECT id, lab_id, constraint_code, check_type, constraint_text, ban_patterns, deduction_centipoints, ordinal FROM lab_constraints WHERE lab_id = ANY($1::text[]) ORDER BY lab_id ASC, ordinal ASC',
        [labIds],
      ),
    ]);

    const tcByLab = new Map<string, LabTestCase[]>();
    for (const tcRow of tcRes.rows) {
      const lid = String(tcRow.lab_id ?? '');
      const list = tcByLab.get(lid) ?? [];
      list.push(mapTestCaseRow(tcRow));
      tcByLab.set(lid, list);
    }

    const conByLab = new Map<string, LabConstraint[]>();
    for (const conRow of conRes.rows) {
      const lid = String(conRow.lab_id ?? '');
      const list = conByLab.get(lid) ?? [];
      list.push(mapConstraintRow(conRow));
      conByLab.set(lid, list);
    }

    return res.rows.map((row) => {
      const lid = String(row.id);
      return mapLabRow(row, tcByLab.get(lid) ?? [], conByLab.get(lid) ?? []);
    });
  }

  // --- Submissions & Atomic Transactional Outbox ---

  async getSubmission(id: string): Promise<Submission | undefined> {
    const res = await this.requirePool().query('SELECT * FROM submissions WHERE id = $1', [id]);
    return res.rows[0] ? mapSubmissionRow(res.rows[0]) : undefined;
  }

  async getSubmissionTestResults(submissionId: string): Promise<SubmissionTestResult[]> {
    const res = await this.requirePool().query(
      'SELECT ordinal, verdict, time_ms, memory_kb FROM submission_test_results WHERE submission_id = $1 ORDER BY ordinal ASC',
      [submissionId],
    );
    return res.rows.map((row) => ({
      ordinal: Number(row.ordinal),
      verdict: String(row.verdict) as JudgeVerdict,
      timeMs: row.time_ms !== null && row.time_ms !== undefined ? Number(row.time_ms) : null,
      memoryKb:
        row.memory_kb !== null && row.memory_kb !== undefined ? Number(row.memory_kb) : null,
    }));
  }

  async listStudentSubmissions(labId: string, studentId: string): Promise<Submission[]> {
    const res = await this.requirePool().query(
      'SELECT * FROM submissions WHERE lab_id = $1 AND student_id = $2 ORDER BY submitted_at DESC, id DESC',
      [labId, studentId],
    );
    return res.rows.map(mapSubmissionRow);
  }

  async listLabSubmissions(labId: string): Promise<Submission[]> {
    const res = await this.requirePool().query(
      'SELECT * FROM submissions WHERE lab_id = $1 ORDER BY submitted_at DESC, id DESC',
      [labId],
    );
    return res.rows.map(mapSubmissionRow);
  }

  /** Keyset-paginated submissions list backed by idx_submissions_student_history (never OFFSET). */
  async listSubmissionsPage(
    labId: string,
    studentId: string | null,
    cursor: KeysetCursor | null,
    limit: number,
  ): Promise<Submission[]> {
    const params: unknown[] = [labId];
    const clauses: string[] = ['lab_id = $1'];
    if (studentId) {
      params.push(studentId);
      clauses.push(`student_id = $${params.length}`);
    }
    if (cursor) {
      params.push(cursor.t, cursor.id);
      clauses.push(`(submitted_at, id) < ($${params.length - 1}::timestamptz, $${params.length})`);
    }
    params.push(limit + 1);
    const res = await this.requirePool().query(
      `SELECT * FROM submissions
       WHERE ${clauses.join(' AND ')}
       ORDER BY submitted_at DESC, id DESC
       LIMIT $${params.length}`,
      params,
    );
    return res.rows.map(mapSubmissionRow);
  }

  async getJobsForSubmission(submissionId: string): Promise<SubmissionJob[]> {
    const res = await this.requirePool().query(
      'SELECT id, stage, status, attempts, last_error, payload FROM submission_jobs WHERE submission_id = $1',
      [submissionId],
    );
    return res.rows.map((row) => {
      const base = parseJsonColumn<SubmissionJob>(row.payload, {} as SubmissionJob);
      return {
        ...base,
        id: row.id ? String(row.id) : base.id,
        stage: row.stage ? (String(row.stage) as SubmissionJobStage) : base.stage,
        status: row.status ? (String(row.status) as SubmissionJobStatus) : base.status,
        attempts: row.attempts !== undefined ? Number(row.attempts) : base.attempts,
        lastError:
          row.last_error !== null && row.last_error !== undefined
            ? String(row.last_error)
            : (base.lastError ?? null),
      };
    });
  }

  async createSubmissionAtomic(params: AtomicCreateSubmissionParams): Promise<SubmissionResponse> {
    const client = await this.requirePool().connect();
    try {
      await client.query('BEGIN');
      // Serialize concurrent submissions per student to prevent both dual is_counting rows (FAQ-04)
      // and cross-lab Idempotency-Key races (AGENTS.md §4.2) with a single deadlock-free lock.
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [params.studentId]);

      const cachedRes = await client.query(
        `SELECT lab_id, payload_hash, response_body, expires_at
         FROM idempotency_records
         WHERE student_id = $1 AND idempotency_key = $2`,
        [params.studentId, params.idempotencyKey],
      );
      const cached = cachedRes.rows[0];
      if (cached) {
        if (Date.parse(toIsoString(cached.expires_at)) > params.receivedAt) {
          if (
            String(cached.lab_id) !== params.labId ||
            String(cached.payload_hash) !== params.payloadHash
          ) {
            throw problemException(
              HttpStatus.CONFLICT,
              'The provided Idempotency-Key has already been used with different request parameters.',
              'idempotency-conflict',
            );
          }
          await client.query('COMMIT');
          return parseJsonColumn<SubmissionResponse>(
            cached.response_body,
            {} as SubmissionResponse,
          );
        }
        await client.query(
          'DELETE FROM idempotency_records WHERE student_id = $1 AND idempotency_key = $2',
          [params.studentId, params.idempotencyKey],
        );
      }

      const labRes = await client.query('SELECT * FROM labs WHERE id = $1', [params.labId]);
      const labRow = labRes.rows[0];
      if (!labRow) {
        throw problemException(
          HttpStatus.NOT_FOUND,
          `The requested lab with ID '${params.labId}' does not exist.`,
        );
      }
      const { testCases, constraints } = await this.loadLabChildren(params.labId, true, client);
      const lab = mapLabRow(labRow, testCases, constraints);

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

      await client.query(
        'UPDATE submissions SET is_counting = FALSE WHERE lab_id = $1 AND student_id = $2 AND is_counting = TRUE',
        [params.labId, params.studentId],
      );

      const userRes = await client.query<{
        id: string;
        username: string;
        email: string;
        display_name: string;
      }>('SELECT id, username, email, display_name FROM users WHERE id = $1', [params.studentId]);
      const userRow = userRes.rows[0];
      const studentIdentifiers = userRow
        ? [
            String(userRow.id ?? ''),
            String(userRow.username ?? ''),
            String(userRow.email ?? ''),
            String(userRow.display_name ?? ''),
          ]
        : [params.studentId];

      const submittedAt = new Date(params.receivedAt).toISOString();
      const traceId = params.traceId?.trim() || randomUUID();
      const submission: Submission = {
        id: `sub_${randomUUID()}`,
        labId: params.labId,
        studentId: params.studentId,
        code: params.code,
        status: 'QUEUED',
        checkerStatus: 'NOT_APPLICABLE',
        isCounting: true,
        traceId,
        submittedAt,
        idempotencyKey: params.idempotencyKey,
      };
      const responseBody: SubmissionResponse = {
        id: submission.id,
        labId: submission.labId,
        studentId: submission.studentId,
        status: submission.status,
        submittedAt: submission.submittedAt,
        idempotencyKey: submission.idempotencyKey,
      };
      const nowIso = new Date().toISOString();
      const expiresAt = new Date(params.receivedAt + 24 * 60 * 60 * 1000).toISOString();
      const responseHeaders = {
        Location: `/labs/${params.labId}/submissions/${submission.id}`,
        'Content-Type': 'application/json',
      };
      const job = buildSubmissionJob(submission, lab, nowIso, studentIdentifiers);

      await client.query(
        `INSERT INTO submissions (
           id, lab_id, student_id, code, pipeline_status, total_tests,
           is_counting, idempotency_key, checker_status, submitted_at, trace_id
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [
          submission.id,
          submission.labId,
          submission.studentId,
          submission.code,
          submission.status,
          testCases.length,
          true,
          submission.idempotencyKey,
          'NOT_APPLICABLE',
          submission.submittedAt,
          traceId,
        ],
      );

      await client.query(
        `INSERT INTO submission_jobs (
           id, submission_id, lab_id, stage, status, attempts, max_attempts,
           available_at, payload, created_at, updated_at, trace_id
         ) VALUES ($1, $2, $3, 'JUDGE', 'PENDING', 0, 3, $4, $5::jsonb, $4, $4, $6)`,
        [job.id, job.submissionId, job.labId, nowIso, JSON.stringify(job), traceId],
      );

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
            testCaseCount: testCases.length,
            constraintCount: constraints.length,
          },
        },
        studentIdentifiers,
      );
      await client.query(
        `INSERT INTO submission_trace_spans (
           id, submission_id, trace_id, service, span_name, status,
           started_at, ended_at, duration_ms, metadata_json
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)`,
        [
          submitSpan.id,
          submitSpan.submissionId,
          submitSpan.traceId,
          submitSpan.service,
          submitSpan.spanName,
          submitSpan.status,
          submitSpan.startedAt,
          submitSpan.endedAt,
          submitSpan.durationMs,
          JSON.stringify(submitSpan.metadata),
        ],
      );

      const submitLog = normalizeObservabilityLogEntry(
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
            testCaseCount: testCases.length,
            constraintCount: constraints.length,
          },
        },
        studentIdentifiers,
      );
      await client.query(
        `INSERT INTO observability_logs (
           id, ts, level, service, trace_id, request_id, submission_id,
           lab_id, event, duration_ms, metadata_json
         ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)`,
        [
          submitLog.id,
          submitLog.ts,
          submitLog.level,
          submitLog.service,
          submitLog.traceId,
          submitLog.requestId,
          submitLog.submissionId,
          submitLog.labId,
          submitLog.event,
          submitLog.durationMs,
          JSON.stringify(submitLog.metadata),
        ],
      );

      await client.query(
        `INSERT INTO idempotency_records (
           student_id, lab_id, idempotency_key, payload_hash, status_code,
           response_headers, response_body, created_at, expires_at
         ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8, $9)
         ON CONFLICT (student_id, idempotency_key) DO UPDATE SET
           lab_id = EXCLUDED.lab_id,
           payload_hash = EXCLUDED.payload_hash,
           status_code = EXCLUDED.status_code,
           response_headers = EXCLUDED.response_headers,
           response_body = EXCLUDED.response_body,
           created_at = EXCLUDED.created_at,
           expires_at = EXCLUDED.expires_at`,
        [
          params.studentId,
          params.labId,
          params.idempotencyKey,
          params.payloadHash,
          201,
          JSON.stringify(responseHeaders),
          JSON.stringify(responseBody),
          nowIso,
          expiresAt,
        ],
      );

      await client.query("SELECT pg_notify('submission_jobs_ready', $1)", [job.id]);

      await client.query('COMMIT');
      return responseBody;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure after failed statement
      }
      throw err;
    } finally {
      client.release();
    }
  }

  // --- Worker Outbox Coordination (3-phase short transactions; never held across sandbox/LLM calls) ---

  async claimNextJob(
    workerId: string,
    stage: SubmissionJobStage = 'JUDGE',
  ): Promise<SubmissionJob | null> {
    const client = await this.requirePool().connect();
    try {
      await client.query('BEGIN');
      const res = await client.query(
        `SELECT id, payload
         FROM submission_jobs
         WHERE stage = $1 AND status = 'PENDING' AND available_at <= NOW()
         ORDER BY available_at ASC, created_at ASC
         FOR UPDATE SKIP LOCKED
         LIMIT 1`,
        [stage],
      );
      const row = res.rows[0];
      if (!row) {
        await client.query('COMMIT');
        return null;
      }

      const jobId = String(row.id);
      await client.query(
        `UPDATE submission_jobs
         SET status = 'PROCESSING', attempts = attempts + 1,
             locked_by = $2, locked_at = NOW(), updated_at = NOW()
         WHERE id = $1`,
        [jobId, workerId],
      );

      const job = parseJsonColumn<SubmissionJob>(row.payload, {} as SubmissionJob);
      if (stage === 'JUDGE' && job.submissionId) {
        await client.query(
          "UPDATE submissions SET pipeline_status = 'JUDGING' WHERE id = $1 AND pipeline_status = 'QUEUED'",
          [job.submissionId],
        );
        await client.query("SELECT pg_notify('submission_updates', $1)", [job.submissionId]);
      }

      await client.query('COMMIT');
      return { ...job, id: jobId, stage, status: 'PROCESSING' };
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async requeueStaleJobs(staleAfterSeconds = 120): Promise<number> {
    const res = await this.requirePool().query<{ affected_count: string | number }>(
      `WITH updated_jobs AS (
         UPDATE submission_jobs
         SET status = CASE WHEN attempts >= max_attempts THEN 'FAILED' ELSE 'PENDING' END,
             locked_by = NULL,
             locked_at = NULL,
             last_error = COALESCE(last_error, 'Worker lease expired before completion'),
             updated_at = NOW()
         WHERE status = 'PROCESSING'
           AND locked_at < NOW() - ($1 * INTERVAL '1 second')
         RETURNING id, submission_id, stage, status
       ),
       failed_subs AS (
         UPDATE submissions
         SET pipeline_status = 'JUDGE_ERROR'
         WHERE id IN (
           SELECT submission_id FROM updated_jobs WHERE status = 'FAILED' AND stage = 'JUDGE'
         )
           AND pipeline_status <> 'COMPLETED'
       )
       SELECT COUNT(*)::int AS affected_count FROM updated_jobs`,
      [staleAfterSeconds],
    );
    return Number(res.rows[0]?.affected_count ?? res.rowCount ?? 0);
  }

  async recordJobFailure(
    jobId: string,
    submissionId: string,
    errorMessage: string,
    backoffSeconds = 5,
  ): Promise<'RETRYING' | 'FAILED'> {
    const client = await this.requirePool().connect();
    try {
      await client.query('BEGIN');
      const res = await client.query<{ status: string }>(
        `UPDATE submission_jobs
         SET status = CASE WHEN attempts >= max_attempts THEN 'FAILED' ELSE 'PENDING' END,
             available_at = CASE
               WHEN attempts >= max_attempts THEN available_at
               ELSE NOW() + ($3 * INTERVAL '1 second')
             END,
             locked_by = NULL,
             locked_at = NULL,
             last_error = $2,
             updated_at = NOW()
         WHERE id = $1
         RETURNING status`,
        [jobId, errorMessage, backoffSeconds],
      );
      const nextStatus = res.rows[0]?.status === 'FAILED' ? 'FAILED' : 'RETRYING';
      if (nextStatus === 'FAILED') {
        await client.query(
          "UPDATE submissions SET pipeline_status = 'JUDGE_ERROR' WHERE id = $1 AND pipeline_status <> 'COMPLETED'",
          [submissionId],
        );
        await client.query("SELECT pg_notify('submission_updates', $1)", [submissionId]);
      }
      await client.query('COMMIT');
      return nextStatus;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async setLabSampleSeed(labId: string, sampleSeed: string): Promise<void> {
    await this.requirePool().query(`UPDATE labs SET sample_seed = $2 WHERE id = $1`, [
      labId,
      sampleSeed,
    ]);
  }

  /**
   * Rebalances the FAQ-10 10% pass sampling queue across all counting AC submissions in a lab
   * using deterministic HMAC-SHA256(labs.sample_seed, finding_id) ranking (PA#4 Criterion 4).
   * Called after recordCheckerResult(), after a non-AC submission supersedes a prior AC one,
   * and immediately before checking PENDING_REVIEW in publishLabAtomic().
   */
  private async rebalanceLabPassSample(client: PgClientLike, labId: string): Promise<void> {
    const labRes = await client.query<{ sample_seed: string }>(
      `SELECT sample_seed FROM labs WHERE id = $1 FOR UPDATE`,
      [labId],
    );
    const sampleSeed = labRes.rows[0]?.sample_seed;
    if (!sampleSeed) {
      return;
    }

    const passRes = await client.query<{
      id: string;
      is_sampled_pass: boolean;
      ta_decision: ConstraintFindingRecord['taDecision'];
      review_status: ReviewStatus;
    }>(
      `SELECT cf.id, cf.is_sampled_pass, cf.ta_decision, cf.review_status
       FROM constraint_findings cf
       INNER JOIN submissions s ON s.id = cf.submission_id
       WHERE s.lab_id = $1
         AND s.is_counting = TRUE
         AND s.overall_verdict = 'AC'
         AND cf.verdict = 'pass'
       FOR UPDATE OF cf`,
      [labId],
    );

    const updates = computeSeededPassSampleUpdates(
      passRes.rows.map((row) => ({
        id: row.id,
        isSampledPass: Boolean(row.is_sampled_pass),
        taDecision: row.ta_decision,
        reviewStatus: row.review_status,
      })),
      sampleSeed,
    );

    for (const upd of updates) {
      await client.query(
        `UPDATE constraint_findings
         SET is_sampled_pass = $2,
             review_status = $3
         WHERE id = $1`,
        [upd.id, upd.isSampledPass, upd.reviewStatus],
      );
    }
  }

  async recordJudgeResult(input: JudgeCompletionInput): Promise<void> {
    const client = await this.requirePool().connect();
    try {
      await client.query('BEGIN');
      const passedTests = input.testResults.filter((t) => t.verdict === 'AC').length;
      const totalTests = input.testResults.length;
      const nextCheckerStatus = input.overallVerdict === 'AC' ? 'PENDING' : 'NOT_APPLICABLE';

      const subRes = await client.query<{ lab_id: string }>(
        `UPDATE submissions
         SET pipeline_status = 'COMPLETED',
             overall_verdict = $2,
             compile_output = $3,
             passed_tests = $4,
             total_tests = $5,
             max_time_ms = $6,
             max_memory_kb = $7,
             checker_status = $8,
             judged_at = $9
         WHERE id = $1
         RETURNING lab_id`,
        [
          input.submissionId,
          input.overallVerdict,
          input.compileOutput,
          passedTests,
          totalTests,
          input.maxTimeMs,
          input.maxMemoryKb,
          nextCheckerStatus,
          input.judgedAt,
        ],
      );

      for (const tr of input.testResults) {
        await client.query(
          `INSERT INTO submission_test_results (submission_id, ordinal, verdict, time_ms, memory_kb)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (submission_id, ordinal) DO UPDATE SET
             verdict = EXCLUDED.verdict,
             time_ms = EXCLUDED.time_ms,
             memory_kb = EXCLUDED.memory_kb`,
          [input.submissionId, tr.ordinal, tr.verdict, tr.timeMs ?? null, tr.memoryKb ?? null],
        );
      }
      await client.query(
        'DELETE FROM submission_test_results WHERE submission_id = $1 AND ordinal > $2',
        [input.submissionId, totalTests],
      );

      if (input.overallVerdict === 'AC') {
        await client.query(
          `UPDATE submission_jobs
           SET stage = 'CHECK', status = 'PENDING', attempts = 0, locked_by = NULL, locked_at = NULL,
               last_error = NULL, available_at = NOW(), updated_at = NOW()
           WHERE submission_id = $1`,
          [input.submissionId],
        );
        await client.query("SELECT pg_notify('submission_jobs_ready', $1)", [input.submissionId]);
      } else {
        await client.query(
          `UPDATE submission_jobs
           SET status = 'DONE', locked_by = NULL, locked_at = NULL, updated_at = NOW()
           WHERE submission_id = $1`,
          [input.submissionId],
        );
        const labId = subRes.rows[0]?.lab_id ? String(subRes.rows[0].lab_id) : null;
        if (labId) {
          await this.rebalanceLabPassSample(client, labId);
        }
      }

      await client.query("SELECT pg_notify('submission_updates', $1)", [input.submissionId]);

      await client.query('COMMIT');
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async recordCheckerResult(input: CheckerCompletionInput): Promise<void> {
    const client = await this.requirePool().connect();
    try {
      await client.query('BEGIN');
      const conRes = await client.query<{ id: string; constraint_code: string }>(
        'SELECT id, constraint_code FROM lab_constraints WHERE lab_id = $1',
        [input.labId],
      );
      const codeToId = new Map(
        conRes.rows.map((row) => [String(row.constraint_code), String(row.id)]),
      );

      for (const finding of input.findings) {
        const constraintId =
          codeToId.get(finding.constraintCode) ?? `con_${input.labId}_${finding.constraintCode}`;
        const isQueued =
          finding.verdict === 'violation' ||
          finding.verdict === 'unsure' ||
          Boolean(finding.isSampledPass);
        const reviewStatus = isQueued ? 'PENDING_REVIEW' : 'NOT_QUEUED';

        await client.query(
          `INSERT INTO constraint_findings (
             id, submission_id, lab_id, constraint_id, constraint_code, source, verdict,
             unsure_reason, evidence, reason, is_sampled_pass, review_status
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12)
           ON CONFLICT (submission_id, constraint_id) DO UPDATE SET
             lab_id = EXCLUDED.lab_id,
             constraint_code = EXCLUDED.constraint_code,
             source = EXCLUDED.source,
             verdict = EXCLUDED.verdict,
             unsure_reason = EXCLUDED.unsure_reason,
             evidence = EXCLUDED.evidence,
             reason = EXCLUDED.reason,
             is_sampled_pass = CASE
               WHEN constraint_findings.ta_decision IS NOT NULL THEN constraint_findings.is_sampled_pass
               ELSE EXCLUDED.is_sampled_pass
             END,
             review_status = CASE
               WHEN constraint_findings.ta_decision IS NOT NULL THEN constraint_findings.review_status
               ELSE EXCLUDED.review_status
             END`,
          [
            `fnd_${randomUUID()}`,
            input.submissionId,
            input.labId,
            constraintId,
            finding.constraintCode,
            finding.source,
            finding.verdict,
            finding.unsureReason,
            JSON.stringify(finding.evidence),
            finding.reason,
            Boolean(finding.isSampledPass),
            reviewStatus,
          ],
        );
      }

      for (let idx = 0; idx < input.callLogs.length; idx += 1) {
        const log = input.callLogs[idx];
        const callOrdinal = log.callOrdinal ?? idx + 1;
        const promptVersion = log.promptVersion ?? input.promptVersion ?? 'v1';
        await client.query(
          `INSERT INTO model_call_logs (
             id, submission_id, lab_id, call_ordinal, request_id, model, prompt_version,
             constraints, sanitized_prompt, raw_response, input_tokens, output_tokens,
             latency_ms, estimated_cost_micros, status
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $12, $13, $14, $15)
           ON CONFLICT (submission_id, call_ordinal) DO UPDATE SET
             request_id = EXCLUDED.request_id,
             model = EXCLUDED.model,
             prompt_version = EXCLUDED.prompt_version,
             constraints = EXCLUDED.constraints,
             sanitized_prompt = EXCLUDED.sanitized_prompt,
             raw_response = EXCLUDED.raw_response,
             input_tokens = EXCLUDED.input_tokens,
             output_tokens = EXCLUDED.output_tokens,
             latency_ms = EXCLUDED.latency_ms,
             estimated_cost_micros = EXCLUDED.estimated_cost_micros,
             status = EXCLUDED.status`,
          [
            `mcl_${randomUUID()}`,
            input.submissionId,
            input.labId,
            callOrdinal,
            log.requestId ?? '',
            log.model,
            promptVersion,
            JSON.stringify(log.constraints),
            log.sanitizedPrompt,
            log.rawResponse ?? null,
            log.inputTokens,
            log.outputTokens,
            log.latencyMs,
            usdToMicros(log.estimatedCostUsd),
            log.status,
          ],
        );
      }

      await this.rebalanceLabPassSample(client, input.labId);

      await client.query(
        `UPDATE submissions
         SET checker_status = 'COMPLETED',
             checker_model = $2,
             prompt_version = $3,
             checked_at = $4
         WHERE id = $1`,
        [
          input.submissionId,
          input.model ?? null,
          input.promptVersion ?? null,
          input.checkedAt ?? new Date().toISOString(),
        ],
      );
      await client.query(
        "UPDATE submission_jobs SET status = 'DONE', locked_by = NULL, locked_at = NULL, updated_at = NOW() WHERE submission_id = $1",
        [input.submissionId],
      );

      await client.query('COMMIT');
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async getSubmissionFindings(submissionId: string): Promise<ConstraintFindingRecord[]> {
    const res = await this.requirePool().query(
      'SELECT * FROM constraint_findings WHERE submission_id = $1 ORDER BY constraint_code ASC',
      [submissionId],
    );
    return res.rows.map(mapConstraintFindingRow);
  }

  async countLabModelCalls(labId: string): Promise<number> {
    const res = await this.requirePool().query<{ total: string | number }>(
      'SELECT COUNT(*)::int AS total FROM model_call_logs WHERE lab_id = $1',
      [labId],
    );
    return Number(res.rows[0]?.total ?? 0);
  }

  async listLabReviewQueue(
    labId: string,
    scope: 'counted' | 'all' = 'counted',
  ): Promise<TaReviewQueueEntry[]> {
    const subQuery =
      scope === 'counted'
        ? "SELECT * FROM submissions WHERE lab_id = $1 AND is_counting = TRUE AND overall_verdict = 'AC' ORDER BY submitted_at DESC, id DESC"
        : "SELECT * FROM submissions WHERE lab_id = $1 AND overall_verdict = 'AC' ORDER BY submitted_at DESC, id DESC";
    const subRes = await this.requirePool().query(subQuery, [labId]);
    if (subRes.rows.length === 0) {
      return [];
    }
    const subIds = subRes.rows.map((r) => String(r.id));
    const findRes = await this.requirePool().query(
      'SELECT * FROM constraint_findings WHERE submission_id = ANY($1::text[]) ORDER BY submission_id ASC, constraint_code ASC',
      [subIds],
    );
    const bySub = new Map<string, ConstraintFindingRecord[]>();
    for (const fRow of findRes.rows) {
      const sid = String(fRow.submission_id);
      const list = bySub.get(sid) ?? [];
      list.push(mapConstraintFindingRow(fRow));
      bySub.set(sid, list);
    }
    return subRes.rows.map((row) => {
      const sub = mapSubmissionRow(row);
      return {
        submission: sub,
        findings: bySub.get(sub.id) ?? [],
      };
    });
  }

  async reviewConstraintFinding(input: TaFindingReviewInput): Promise<ConstraintFindingRecord> {
    if (input.decision === 'VIOLATION' && (!input.evidence || input.evidence.length === 0)) {
      throw problemException(
        HttpStatus.BAD_REQUEST,
        'Selecting VIOLATION requires at least one evidence line (FAQ-09).',
      );
    }
    const deductionCp = input.decision === 'VIOLATION' ? pointsToCentipoints(input.deduction) : 0;
    const reviewStatus = input.decision === 'VIOLATION' ? 'APPROVED_VIOLATION' : 'DISMISSED_PASS';

    const client = await this.requirePool().connect();
    try {
      await client.query('BEGIN');
      const beforeRes = await client.query(
        `SELECT review_status, ta_decision, ta_deduction_centipoints, ta_evidence, ta_reason
         FROM constraint_findings
         WHERE id = $1 AND submission_id = $2
         FOR UPDATE`,
        [input.findingId, input.submissionId],
      );
      const beforeRow = beforeRes.rows[0];
      const beforeState = beforeRow
        ? {
            reviewStatus: String(beforeRow.review_status),
            taDecision: beforeRow.ta_decision ? String(beforeRow.ta_decision) : null,
            taDeduction:
              beforeRow.ta_deduction_centipoints != null
                ? Number(beforeRow.ta_deduction_centipoints) / 100
                : null,
            taReason: beforeRow.ta_reason ? String(beforeRow.ta_reason) : null,
          }
        : null;

      const res = await client.query(
        `UPDATE constraint_findings
         SET review_status = $2,
             ta_decision = $3,
             ta_deduction_centipoints = $4,
             ta_evidence = $5::jsonb,
             ta_reason = $6,
             reviewed_by = $7,
             reviewed_at = NOW()
         WHERE id = $1 AND submission_id = $8
         RETURNING *`,
        [
          input.findingId,
          reviewStatus,
          input.decision,
          deductionCp,
          input.evidence ? JSON.stringify(input.evidence) : null,
          input.reason ?? null,
          input.actorId,
          input.submissionId,
        ],
      );
      const updatedRow = res.rows[0];
      if (!updatedRow) {
        throw problemException(
          HttpStatus.NOT_FOUND,
          `Constraint finding '${input.findingId}' was not found.`,
        );
      }

      const [subMetaRes, labPubRes] = await Promise.all([
        client.query<{
          checker_model: string | null;
          prompt_version: string | null;
        }>('SELECT checker_model, prompt_version FROM submissions WHERE id = $1', [
          input.submissionId,
        ]),
        client.query<{ published_at: Date | string | null }>(
          'SELECT published_at FROM labs WHERE id = $1',
          [input.labId],
        ),
      ]);
      const subMeta = subMetaRes.rows[0];
      const isPostPublish = Boolean(labPubRes.rows[0]?.published_at);
      const reviewedAtIso = updatedRow.reviewed_at
        ? toIsoString(updatedRow.reviewed_at)
        : new Date().toISOString();

      await client.query(
        `INSERT INTO audit_logs (id, lab_id, submission_id, actor_id, action, before_state, after_state, reason)
         VALUES ($1, $2, $3, $4, 'TA_REVIEW_FINDING', $5::jsonb, $6::jsonb, $7)`,
        [
          `aud_${randomUUID()}`,
          input.labId,
          input.submissionId,
          input.actorId,
          beforeState ? JSON.stringify(beforeState) : null,
          JSON.stringify({
            findingId: input.findingId,
            constraintCode: String(updatedRow.constraint_code),
            reviewStatus,
            decision: input.decision,
            deduction: input.decision === 'VIOLATION' ? input.deduction : 0,
            isPostPublish,
            reviewedBy: input.actorId,
            reviewedAt: reviewedAtIso,
            checkerModel: subMeta?.checker_model ?? null,
            promptVersion: subMeta?.prompt_version ?? null,
          }),
          input.reason ?? null,
        ],
      );

      await client.query('COMMIT');
      return mapConstraintFindingRow(updatedRow);
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure
      }
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Atomically sets or clears a TA manual score override on any submission (FAQ-04, FAQ-12, G3/F8).
   * Preserves DB CHECK invariant: clearing manual score sets both centipoints & reason columns NULL
   * on submissions while retaining the mandatory clearing reason in audit_logs.
   */
  async setSubmissionManualScoreAtomic(input: SetManualScoreInput): Promise<ManualScoreResult> {
    const trimmedReason = input.reason.trim();
    const client = await this.requirePool().connect();
    try {
      await client.query('BEGIN');
      const subRes = await client.query<{
        id: string;
        lab_id: string;
        overall_verdict: string | null;
        manual_score_centipoints: number | string | null;
        manual_score_reason: string | null;
        manual_scored_by: string | null;
        manual_scored_at: Date | string | null;
      }>(
        `SELECT id, lab_id, overall_verdict, manual_score_centipoints,
                manual_score_reason, manual_scored_by, manual_scored_at
         FROM submissions
         WHERE id = $1 AND lab_id = $2
         FOR UPDATE`,
        [input.submissionId, input.labId],
      );
      const subRow = subRes.rows[0];
      if (!subRow) {
        throw problemException(
          HttpStatus.NOT_FOUND,
          `Submission '${input.submissionId}' was not found in lab '${input.labId}'.`,
        );
      }

      const [labPubRes, approvedRes] = await Promise.all([
        client.query<{ published_at: Date | string | null }>(
          'SELECT published_at FROM labs WHERE id = $1',
          [input.labId],
        ),
        client.query<{ constraint_code: string; deduction_cp: number | string }>(
          `SELECT cf.constraint_code,
                  COALESCE(cf.ta_deduction_centipoints, lc.deduction_centipoints, 0) AS deduction_cp
           FROM constraint_findings cf
           LEFT JOIN lab_constraints lc ON lc.id = cf.constraint_id
           WHERE cf.submission_id = $1
             AND cf.review_status = 'APPROVED_VIOLATION'
             AND cf.ta_decision = 'VIOLATION'
           ORDER BY cf.constraint_code ASC`,
          [input.submissionId],
        ),
      ]);

      const isPostPublish = Boolean(labPubRes.rows[0]?.published_at);
      const seenCodes = new Set<string>();
      let totalDedCp = 0;
      for (const row of approvedRes.rows) {
        const code = String(row.constraint_code);
        if (seenCodes.has(code)) continue;
        seenCodes.add(code);
        totalDedCp += Number(row.deduction_cp ?? 0);
      }
      const formulaScore =
        String(subRow.overall_verdict ?? '') === 'AC'
          ? Math.max(0, Math.round(1000 - totalDedCp) / 100)
          : 0;

      const previousManualScore =
        subRow.manual_score_centipoints !== null && subRow.manual_score_centipoints !== undefined
          ? centipointsToPoints(Number(subRow.manual_score_centipoints))
          : null;
      const previousManualReason = subRow.manual_score_reason
        ? String(subRow.manual_score_reason)
        : null;
      const previousFinalScore = previousManualScore !== null ? previousManualScore : formulaScore;

      let newManualScore: number | null = null;
      let newManualReason: string | null = null;
      let newManualScoredBy: string | null = null;
      let newManualScoredAt: string | null = null;

      if (input.score !== null) {
        const scoreCp = pointsToCentipoints(input.score);
        newManualScore = centipointsToPoints(scoreCp);
        newManualReason = trimmedReason;
        newManualScoredBy = input.actorId;
        const updateRes = await client.query<{ manual_scored_at: Date | string }>(
          `UPDATE submissions
           SET manual_score_centipoints = $2,
               manual_score_reason = $3,
               manual_scored_by = $4,
               manual_scored_at = NOW()
           WHERE id = $1
           RETURNING manual_scored_at`,
          [input.submissionId, scoreCp, trimmedReason, input.actorId],
        );
        newManualScoredAt = updateRes.rows[0]?.manual_scored_at
          ? toIsoString(updateRes.rows[0].manual_scored_at)
          : new Date().toISOString();
      } else {
        await client.query(
          `UPDATE submissions
           SET manual_score_centipoints = NULL,
               manual_score_reason = NULL,
               manual_scored_by = NULL,
               manual_scored_at = NULL
           WHERE id = $1`,
          [input.submissionId],
        );
      }

      const newFinalScore = newManualScore !== null ? newManualScore : formulaScore;

      await client.query(
        `INSERT INTO audit_logs (id, lab_id, submission_id, actor_id, action, before_state, after_state, reason)
         VALUES ($1, $2, $3, $4, 'SET_MANUAL_SCORE', $5::jsonb, $6::jsonb, $7)`,
        [
          `aud_${randomUUID()}`,
          input.labId,
          input.submissionId,
          input.actorId,
          JSON.stringify({
            manualScore: previousManualScore,
            manualScoreReason: previousManualReason,
            finalScore: previousFinalScore,
          }),
          JSON.stringify({
            manualScore: newManualScore,
            manualScoreReason: newManualReason,
            finalScore: newFinalScore,
            manualScoredBy: newManualScoredBy,
            manualScoredAt: newManualScoredAt,
            isPostPublish,
          }),
          trimmedReason,
        ],
      );

      await client.query('COMMIT');
      return {
        submissionId: input.submissionId,
        labId: input.labId,
        manualScore: newManualScore,
        manualScoreReason: newManualReason,
        manualScoredBy: newManualScoredBy,
        manualScoredAt: newManualScoredAt,
        finalScore: newFinalScore,
      };
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure
      }
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Lists student-safe post-Publish score adjustments (manual score edits & direct post-Publish
   * TA finding updates with mandatory reason) ordered newest first (FAQ-12, G3).
   */
  async listPostPublishScoreAdjustments(
    submissionId: string,
    publishedAt: string,
  ): Promise<StudentScoreAdjustmentItem[]> {
    const res = await this.requirePool().query<{
      id: string;
      action: string;
      before_state: unknown;
      after_state: unknown;
      reason: string;
      created_at: Date | string;
    }>(
      `SELECT id, action, before_state, after_state, reason, created_at
       FROM audit_logs
       WHERE submission_id = $1
         AND action IN ('SET_MANUAL_SCORE', 'TA_REVIEW_FINDING')
         AND reason IS NOT NULL
         AND btrim(reason) <> ''
         AND ((after_state->>'isPostPublish') = 'true'
              OR ((after_state->>'isPostPublish') IS NULL AND created_at >= $2::timestamptz))
       ORDER BY created_at DESC, id DESC`,
      [submissionId, publishedAt],
    );

    return res.rows.map((row) => {
      const before = parseJsonColumn<Record<string, unknown> | null>(row.before_state, null);
      const after = parseJsonColumn<Record<string, unknown> | null>(row.after_state, null);
      const action = String(row.action);
      if (action === 'SET_MANUAL_SCORE') {
        return {
          id: String(row.id),
          type: 'MANUAL_SCORE',
          constraintCode: null,
          previousScore: typeof before?.finalScore === 'number' ? before.finalScore : null,
          newScore: typeof after?.finalScore === 'number' ? after.finalScore : null,
          decision: null,
          deduction: null,
          reason: String(row.reason),
          adjustedAt: toIsoString(row.created_at),
        };
      }
      return {
        id: String(row.id),
        type: 'FINDING_UPDATE',
        constraintCode: typeof after?.constraintCode === 'string' ? after.constraintCode : null,
        previousScore: null,
        newScore: null,
        decision:
          after?.decision === 'PASS' || after?.decision === 'VIOLATION' ? after.decision : null,
        deduction: typeof after?.deduction === 'number' ? after.deduction : null,
        reason: String(row.reason),
        adjustedAt: toIsoString(row.created_at),
      };
    });
  }

  /**
   * Bulk-approves ONLY PENDING_REVIEW HARD_RULE violations on counted AC submissions (Proposal §2.5).
   * Strictly NEVER touches LLM or unsure findings (Syllabus Rule).
   */
  async bulkApproveHardRuleViolations(
    labId: string,
    actorId: string,
    constraintCode?: string,
    reason?: string | null,
  ): Promise<{ labId: string; approvedCount: number; findingIds: string[] }> {
    const client = await this.requirePool().connect();
    try {
      await client.query('BEGIN');
      const params: unknown[] = [labId];
      let codeClause = '';
      if (constraintCode && constraintCode.trim().length > 0) {
        params.push(constraintCode.trim());
        codeClause = `AND cf.constraint_code = $${params.length}`;
      }

      const rowsRes = await client.query<{
        id: string;
        submission_id: string;
        constraint_code: string;
        evidence: unknown;
        reason: string | null;
        deduction_centipoints: number | string;
        checker_model: string | null;
        prompt_version: string | null;
      }>(
        `SELECT cf.id, cf.submission_id, cf.constraint_code, cf.evidence, cf.reason,
                lc.deduction_centipoints, s.checker_model, s.prompt_version
         FROM constraint_findings cf
         INNER JOIN submissions s ON s.id = cf.submission_id
         INNER JOIN lab_constraints lc ON lc.id = cf.constraint_id
         WHERE s.lab_id = $1
           AND s.is_counting = TRUE
           AND s.overall_verdict = 'AC'
           AND cf.source = 'HARD_RULE'
           AND cf.verdict = 'violation'
           AND cf.review_status = 'PENDING_REVIEW'
           AND jsonb_typeof(cf.evidence) = 'array'
           AND jsonb_array_length(cf.evidence) >= 1
           ${codeClause}
         ORDER BY cf.created_at ASC, cf.id ASC
         FOR UPDATE OF cf`,
        params,
      );

      const labPubRes = await client.query<{ published_at: Date | string | null }>(
        'SELECT published_at FROM labs WHERE id = $1',
        [labId],
      );
      const isPostPublish = Boolean(labPubRes.rows[0]?.published_at);

      const findingIds: string[] = [];
      for (const row of rowsRes.rows) {
        const findingId = String(row.id);
        const submissionId = String(row.submission_id);
        const deductionCp = Number(row.deduction_centipoints ?? 0);
        const effectiveReason =
          reason && reason.trim().length > 0
            ? reason.trim()
            : row.reason
              ? String(row.reason)
              : 'Bulk-approved HARD_RULE AST violation (Proposal §2.5).';

        const bulkUpdatedRes = await client.query<{ reviewed_at: Date | string }>(
          `UPDATE constraint_findings
           SET review_status = 'APPROVED_VIOLATION',
               ta_decision = 'VIOLATION',
               ta_deduction_centipoints = $2,
               ta_evidence = evidence,
               ta_reason = $3,
               reviewed_by = $4,
               reviewed_at = NOW()
           WHERE id = $1
           RETURNING reviewed_at`,
          [findingId, deductionCp, effectiveReason, actorId],
        );
        const reviewedAtIso = bulkUpdatedRes.rows[0]?.reviewed_at
          ? toIsoString(bulkUpdatedRes.rows[0].reviewed_at)
          : new Date().toISOString();

        await client.query(
          `INSERT INTO audit_logs (id, lab_id, submission_id, actor_id, action, before_state, after_state, reason)
           VALUES ($1, $2, $3, $4, 'TA_REVIEW_FINDING', $5::jsonb, $6::jsonb, $7)`,
          [
            `aud_${randomUUID()}`,
            labId,
            submissionId,
            actorId,
            JSON.stringify({
              reviewStatus: 'PENDING_REVIEW',
              taDecision: null,
              taDeduction: null,
              taReason: null,
            }),
            JSON.stringify({
              findingId,
              constraintCode: String(row.constraint_code),
              reviewStatus: 'APPROVED_VIOLATION',
              decision: 'VIOLATION',
              deduction: deductionCp / 100,
              bulkHardRule: true,
              isPostPublish,
              reviewedBy: actorId,
              reviewedAt: reviewedAtIso,
              checkerModel: row.checker_model ?? null,
              promptVersion: row.prompt_version ?? null,
            }),
            effectiveReason,
          ],
        );
        findingIds.push(findingId);
      }

      await client.query('COMMIT');
      return { labId, approvedCount: findingIds.length, findingIds };
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async publishLabAtomic(
    labId: string,
    actorId: string,
    nowMs: number = Date.now(),
  ): Promise<string> {
    const client = await this.requirePool().connect();
    try {
      await client.query('BEGIN');
      const labRes = await client.query(
        'SELECT deadline, published_at FROM labs WHERE id = $1 FOR UPDATE',
        [labId],
      );
      const labRow = labRes.rows[0];
      if (!labRow) {
        throw problemException(
          HttpStatus.NOT_FOUND,
          `The requested lab '${labId}' does not exist.`,
        );
      }
      if (labRow.published_at) {
        await client.query('COMMIT');
        return toIsoString(labRow.published_at);
      }
      if (nowMs < Date.parse(toIsoString(labRow.deadline))) {
        throw problemException(
          HttpStatus.CONFLICT,
          'Cannot publish grades before the lab deadline has passed (FAQ-12).',
        );
      }

      // Ensure all counted submissions have finished judging (FAQ-03, FAQ-12)
      const unjudgedRes = await client.query<{ unjudged_count: string }>(
        `SELECT COUNT(*)::int AS unjudged_count
         FROM submissions
         WHERE lab_id = $1 AND is_counting = TRUE AND pipeline_status <> 'COMPLETED'`,
        [labId],
      );
      const unjudgedCount = Number(unjudgedRes.rows[0]?.unjudged_count ?? 0);
      if (unjudgedCount > 0) {
        throw problemException(
          HttpStatus.CONFLICT,
          `Cannot publish grades while ${unjudgedCount} counted submission(s) have not finished judging (FAQ-03, FAQ-12).`,
        );
      }

      // Ensure all counted AC submissions have finished constraint checking (Syllabus Rule, FAQ-12)
      const uncheckedRes = await client.query<{ unchecked_count: string }>(
        `SELECT COUNT(*)::int AS unchecked_count
         FROM submissions
         WHERE lab_id = $1
           AND is_counting = TRUE
           AND overall_verdict = 'AC'
           AND checker_status <> 'COMPLETED'`,
        [labId],
      );
      const uncheckedCount = Number(uncheckedRes.rows[0]?.unchecked_count ?? 0);
      if (uncheckedCount > 0) {
        throw problemException(
          HttpStatus.CONFLICT,
          `Cannot publish grades while ${uncheckedCount} counted AC submission(s) have not finished constraint checking.`,
        );
      }

      // Ensure FAQ-10 10% pass sampling is balanced across counting AC submissions before publish
      await this.rebalanceLabPassSample(client, labId);

      const pendingRes = await client.query<{ pending_count: string }>(
        `SELECT COUNT(*) AS pending_count
         FROM constraint_findings cf
         INNER JOIN submissions s ON s.id = cf.submission_id
         WHERE s.lab_id = $1 AND s.is_counting = TRUE AND cf.review_status = 'PENDING_REVIEW'`,
        [labId],
      );
      const pendingCount = Number(pendingRes.rows[0]?.pending_count ?? 0);
      if (pendingCount > 0) {
        throw problemException(
          HttpStatus.CONFLICT,
          `Cannot publish grades while ${pendingCount} review item(s) remain PENDING_REVIEW (FAQ-12).`,
        );
      }

      const reviewersRes = await client.query<{ value: string }>(
        `SELECT DISTINCT btrim(cf.reviewed_by) AS value
         FROM constraint_findings cf
         INNER JOIN submissions s ON s.id = cf.submission_id
         WHERE s.lab_id = $1
           AND s.is_counting = TRUE
           AND cf.reviewed_by IS NOT NULL
           AND btrim(cf.reviewed_by) <> ''
         ORDER BY value ASC`,
        [labId],
      );
      const modelsRes = await client.query<{ value: string }>(
        `SELECT DISTINCT value FROM (
           SELECT btrim(s.checker_model) AS value
           FROM submissions s
           WHERE s.lab_id = $1
             AND s.is_counting = TRUE
             AND s.checker_model IS NOT NULL
             AND btrim(s.checker_model) <> ''
           UNION
           SELECT btrim(m.model) AS value
           FROM model_call_logs m
           INNER JOIN submissions s ON s.id = m.submission_id
           WHERE s.lab_id = $1
             AND s.is_counting = TRUE
             AND m.model IS NOT NULL
             AND btrim(m.model) <> ''
         ) t
         ORDER BY value ASC`,
        [labId],
      );
      const promptVersionsRes = await client.query<{ value: string }>(
        `SELECT DISTINCT value FROM (
           SELECT btrim(s.prompt_version) AS value
           FROM submissions s
           WHERE s.lab_id = $1
             AND s.is_counting = TRUE
             AND s.prompt_version IS NOT NULL
             AND btrim(s.prompt_version) <> ''
           UNION
           SELECT btrim(m.prompt_version) AS value
           FROM model_call_logs m
           INNER JOIN submissions s ON s.id = m.submission_id
           WHERE s.lab_id = $1
             AND s.is_counting = TRUE
             AND m.prompt_version IS NOT NULL
             AND btrim(m.prompt_version) <> ''
         ) t
         ORDER BY value ASC`,
        [labId],
      );

      const reviewers = reviewersRes.rows.map((r) => String(r.value));
      const models = modelsRes.rows.map((r) => String(r.value));
      const promptVersions = promptVersionsRes.rows.map((r) => String(r.value));

      const publishedAt = new Date(nowMs).toISOString();
      await client.query('UPDATE labs SET published_at = $2 WHERE id = $1', [labId, publishedAt]);
      await client.query(
        `INSERT INTO audit_logs (id, lab_id, actor_id, action, before_state, after_state)
         VALUES ($1, $2, $3, 'PUBLISH_LAB_GRADES', $4::jsonb, $5::jsonb)`,
        [
          `aud_${randomUUID()}`,
          labId,
          actorId,
          JSON.stringify({ isPublished: false, publishedAt: null }),
          JSON.stringify({
            isPublished: true,
            publishedAt,
            publishedBy: actorId,
            reviewers,
            models,
            promptVersions,
          }),
        ],
      );
      await client.query('COMMIT');
      return publishedAt;
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure
      }
      throw err;
    } finally {
      client.release();
    }
  }

  private mapGradeAppealRow(row: Record<string, unknown>): GradeAppealRecord {
    return {
      id: String(row.id),
      labId: String(row.lab_id),
      submissionId: String(row.submission_id),
      findingId: String(row.finding_id),
      studentId: String(row.student_id),
      studentReason: String(row.student_reason),
      status: String(row.status) as GradeAppealStatus,
      taDecisionReason: row.ta_decision_reason ? String(row.ta_decision_reason) : null,
      resolvedBy: row.resolved_by ? String(row.resolved_by) : null,
      createdAt: toIsoString(row.created_at),
      resolvedAt: row.resolved_at ? toIsoString(row.resolved_at) : null,
    };
  }

  async createGradeAppeal(input: CreateGradeAppealInput): Promise<GradeAppealRecord> {
    const appealWindowMs = 7 * 24 * 60 * 60 * 1000;
    const nowMs = input.nowMs ?? Date.now();
    const trimmedReason = input.reason.trim();
    const client = await this.requirePool().connect();
    try {
      await client.query('BEGIN');

      const labRes = await client.query<{ published_at: Date | string | null }>(
        'SELECT published_at FROM labs WHERE id = $1',
        [input.labId],
      );
      const labRow = labRes.rows[0];
      if (!labRow) {
        throw problemException(
          HttpStatus.NOT_FOUND,
          `The requested lab '${input.labId}' does not exist.`,
        );
      }
      if (!labRow.published_at) {
        throw problemException(
          HttpStatus.CONFLICT,
          'Appeals can only be submitted after lab grades are published (FAQ-13).',
          'lab-not-published',
        );
      }
      const publishedMs = Date.parse(toIsoString(labRow.published_at));
      if (nowMs > publishedMs + appealWindowMs) {
        throw problemException(
          HttpStatus.CONFLICT,
          'The 7-day appeal window for this lab has expired (FAQ-13).',
          'appeal-window-expired',
        );
      }

      const subRes = await client.query<{
        id: string;
        lab_id: string;
        student_id: string;
        is_counting: boolean;
        overall_verdict: string | null;
        manual_score_centipoints: number | string | null;
      }>(
        `SELECT id, lab_id, student_id, is_counting, overall_verdict, manual_score_centipoints
         FROM submissions
         WHERE id = $1 AND lab_id = $2`,
        [input.submissionId, input.labId],
      );
      const subRow = subRes.rows[0];
      if (!subRow) {
        throw problemException(
          HttpStatus.NOT_FOUND,
          `Submission '${input.submissionId}' was not found in lab '${input.labId}'.`,
        );
      }
      if (String(subRow.student_id) !== input.studentId) {
        throw problemException(
          HttpStatus.FORBIDDEN,
          'Students may only appeal deductions on their own submissions.',
        );
      }
      if (
        !subRow.is_counting ||
        String(subRow.overall_verdict ?? '') !== 'AC' ||
        subRow.manual_score_centipoints !== null
      ) {
        throw problemException(
          HttpStatus.CONFLICT,
          'Only constraint deductions on counted AC submissions without manual scores can be appealed (FAQ-13).',
          'appeal-not-eligible',
        );
      }

      const findingRes = await client.query<{
        id: string;
        review_status: string;
        ta_decision: string | null;
      }>(
        `SELECT id, review_status, ta_decision
         FROM constraint_findings
         WHERE id = $1 AND submission_id = $2
         FOR UPDATE`,
        [input.findingId, input.submissionId],
      );
      const findingRow = findingRes.rows[0];
      if (!findingRow) {
        throw problemException(
          HttpStatus.NOT_FOUND,
          `Constraint finding '${input.findingId}' was not found for submission '${input.submissionId}'.`,
        );
      }
      if (
        String(findingRow.review_status) !== 'APPROVED_VIOLATION' ||
        String(findingRow.ta_decision ?? '') !== 'VIOLATION'
      ) {
        throw problemException(
          HttpStatus.CONFLICT,
          'Only confirmed constraint deductions can be appealed (FAQ-13).',
          'finding-not-deducted',
        );
      }

      const existingRes = await client.query<{ id: string }>(
        'SELECT id FROM grade_appeals WHERE finding_id = $1',
        [input.findingId],
      );
      if (existingRes.rows.length > 0) {
        throw problemException(
          HttpStatus.CONFLICT,
          'An appeal has already been submitted for this deduction and cannot be reopened (FAQ-14).',
          'appeal-already-exists',
        );
      }

      const appealId = `apl_${randomUUID()}`;
      const createdAt = new Date(nowMs).toISOString();
      const inserted = await client.query(
        `INSERT INTO grade_appeals (
           id, lab_id, submission_id, finding_id, student_id, student_reason, status, created_at
         )
         VALUES ($1, $2, $3, $4, $5, $6, 'PENDING', $7)
         RETURNING *`,
        [
          appealId,
          input.labId,
          input.submissionId,
          input.findingId,
          input.studentId,
          trimmedReason,
          createdAt,
        ],
      );

      await client.query(
        `INSERT INTO audit_logs (id, lab_id, submission_id, actor_id, action, after_state, reason)
         VALUES ($1, $2, $3, $4, 'SUBMIT_GRADE_APPEAL', $5::jsonb, $6)`,
        [
          `aud_${randomUUID()}`,
          input.labId,
          input.submissionId,
          input.studentId,
          JSON.stringify({
            appealId,
            findingId: input.findingId,
            status: 'PENDING',
            createdAt,
          }),
          trimmedReason,
        ],
      );

      await client.query('COMMIT');
      return this.mapGradeAppealRow(inserted.rows[0]);
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure
      }
      const pgErr = err as { code?: string };
      if (pgErr?.code === '23505') {
        throw problemException(
          HttpStatus.CONFLICT,
          'An appeal has already been submitted for this deduction and cannot be reopened (FAQ-14).',
          'appeal-already-exists',
        );
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async listGradeAppealsForSubmission(submissionId: string): Promise<GradeAppealRecord[]> {
    const res = await this.requirePool().query(
      `SELECT * FROM grade_appeals
       WHERE submission_id = $1
       ORDER BY created_at DESC, id DESC`,
      [submissionId],
    );
    return res.rows.map((row) => this.mapGradeAppealRow(row));
  }

  async listGradeAppealsForLab(
    labId: string,
    status?: GradeAppealStatus,
  ): Promise<GradeAppealRecord[]> {
    const params: unknown[] = [labId];
    let statusClause = '';
    if (status) {
      params.push(status);
      statusClause = `AND status = $${params.length}`;
    }
    const res = await this.requirePool().query(
      `SELECT * FROM grade_appeals
       WHERE lab_id = $1 ${statusClause}
       ORDER BY
         CASE WHEN status = 'PENDING' THEN 0 ELSE 1 END ASC,
         created_at DESC,
         id DESC`,
      params,
    );
    return res.rows.map((row) => this.mapGradeAppealRow(row));
  }

  async resolveGradeAppeal(input: ResolveGradeAppealInput): Promise<GradeAppealRecord> {
    const nowMs = input.nowMs ?? Date.now();
    const resolvedAt = new Date(nowMs).toISOString();
    const trimmedReason = input.reason.trim();
    const client = await this.requirePool().connect();
    try {
      await client.query('BEGIN');

      const appealRes = await client.query(
        `SELECT * FROM grade_appeals
         WHERE id = $1 AND lab_id = $2
         FOR UPDATE`,
        [input.appealId, input.labId],
      );
      const appealRow = appealRes.rows[0];
      if (!appealRow) {
        throw problemException(
          HttpStatus.NOT_FOUND,
          `Grade appeal '${input.appealId}' was not found in lab '${input.labId}'.`,
        );
      }
      const beforeStatus = String(appealRow.status);
      if (beforeStatus !== 'PENDING') {
        throw problemException(
          HttpStatus.CONFLICT,
          `Grade appeal '${input.appealId}' has already been resolved (${beforeStatus}) and cannot be re-decided (FAQ-14).`,
          'appeal-already-resolved',
        );
      }

      const submissionId = String(appealRow.submission_id);
      const findingId = String(appealRow.finding_id);

      const updatedAppealRes = await client.query(
        `UPDATE grade_appeals
         SET status = $2,
             ta_decision_reason = $3,
             resolved_by = $4,
             resolved_at = $5
         WHERE id = $1
         RETURNING *`,
        [input.appealId, input.decision, trimmedReason, input.actorId, resolvedAt],
      );

      let findingBefore: Record<string, unknown> | null = null;
      let findingAfter: Record<string, unknown> | null = null;

      if (input.decision === 'ACCEPTED') {
        const prevFindingRes = await client.query(
          `SELECT review_status, ta_decision, ta_deduction_centipoints, ta_reason
           FROM constraint_findings
           WHERE id = $1 AND submission_id = $2
           FOR UPDATE`,
          [findingId, submissionId],
        );
        const prev = prevFindingRes.rows[0];
        if (prev) {
          findingBefore = {
            reviewStatus: String(prev.review_status),
            taDecision: prev.ta_decision ? String(prev.ta_decision) : null,
            taDeduction:
              prev.ta_deduction_centipoints != null
                ? Number(prev.ta_deduction_centipoints) / 100
                : null,
            taReason: prev.ta_reason ? String(prev.ta_reason) : null,
          };
        }

        await client.query(
          `UPDATE constraint_findings
           SET review_status = 'DISMISSED_PASS',
               ta_decision = 'PASS',
               ta_deduction_centipoints = 0,
               ta_reason = $2,
               reviewed_by = $3,
               reviewed_at = $4
           WHERE id = $1 AND submission_id = $5`,
          [findingId, trimmedReason, input.actorId, resolvedAt, submissionId],
        );

        findingAfter = {
          reviewStatus: 'DISMISSED_PASS',
          taDecision: 'PASS',
          taDeduction: 0,
          taReason: trimmedReason,
        };
      }

      await client.query(
        `INSERT INTO audit_logs (id, lab_id, submission_id, actor_id, action, before_state, after_state, reason)
         VALUES ($1, $2, $3, $4, 'RESOLVE_GRADE_APPEAL', $5::jsonb, $6::jsonb, $7)`,
        [
          `aud_${randomUUID()}`,
          input.labId,
          submissionId,
          input.actorId,
          JSON.stringify({
            appealId: input.appealId,
            findingId,
            status: beforeStatus,
            finding: findingBefore,
          }),
          JSON.stringify({
            appealId: input.appealId,
            findingId,
            status: input.decision,
            resolvedBy: input.actorId,
            resolvedAt,
            finding: findingAfter,
          }),
          trimmedReason,
        ],
      );

      await client.query('COMMIT');
      return this.mapGradeAppealRow(updatedAppealRes.rows[0]);
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure
      }
      throw err;
    } finally {
      client.release();
    }
  }

  // --- Self-Registration & Hashed Refresh Tokens (Proposal A1) ---

  async createStudentUser(input: CreateStudentUserInput): Promise<StoredUser> {
    try {
      const res = await this.requirePool().query(
        `INSERT INTO users (id, username, email, display_name, password_hash, role, is_active)
         VALUES ($1, $2, $3, $4, $5, 'STUDENT', TRUE)
         RETURNING id, username, email, display_name, password_hash, role`,
        [
          input.id,
          input.username.trim(),
          input.email.trim().toLowerCase(),
          input.displayName.trim(),
          input.passwordHash,
        ],
      );
      return mapUserRow(res.rows[0], []);
    } catch (err) {
      const pgErr = err as { code?: string };
      if (pgErr?.code === '23505') {
        throw problemException(
          HttpStatus.CONFLICT,
          'An account with this email or username already exists.',
          'account-already-exists',
        );
      }
      throw err;
    }
  }

  async saveRefreshToken(record: RefreshTokenRecord): Promise<void> {
    await this.requirePool().query(
      `INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, revoked_at, replaced_by, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        record.id,
        record.userId,
        record.tokenHash,
        record.expiresAt,
        record.revokedAt,
        record.replacedBy,
        record.createdAt,
      ],
    );
  }

  async rotateRefreshToken(
    oldTokenHash: string,
    next: RefreshTokenRecord,
    nowIso: string = new Date().toISOString(),
  ): Promise<RefreshRotationResult> {
    const client = await this.requirePool().connect();
    try {
      await client.query('BEGIN');
      const res = await client.query<{
        id: string;
        user_id: string;
        expires_at: Date | string;
        revoked_at: Date | string | null;
      }>(
        `SELECT id, user_id, expires_at, revoked_at
         FROM refresh_tokens
         WHERE token_hash = $1
         FOR UPDATE`,
        [oldTokenHash],
      );
      const existing = res.rows[0];
      if (!existing) {
        await client.query('COMMIT');
        return { status: 'INVALID' };
      }

      const userId = String(existing.user_id);
      if (existing.revoked_at) {
        // Reuse of a rotated/revoked token: revoke all active sessions for this user
        await client.query(
          `UPDATE refresh_tokens
           SET revoked_at = $2
           WHERE user_id = $1 AND revoked_at IS NULL`,
          [userId, nowIso],
        );
        await client.query('COMMIT');
        return { status: 'REUSED', userId };
      }

      if (Date.parse(toIsoString(existing.expires_at)) <= Date.parse(nowIso)) {
        await client.query('COMMIT');
        return { status: 'INVALID' };
      }

      await client.query(
        `UPDATE refresh_tokens
         SET revoked_at = $2, replaced_by = $3
         WHERE id = $1`,
        [String(existing.id), nowIso, next.id],
      );
      await client.query(
        `INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, revoked_at, replaced_by, created_at)
         VALUES ($1, $2, $3, $4, NULL, NULL, $5)`,
        [next.id, userId, next.tokenHash, next.expiresAt, next.createdAt],
      );

      await client.query('COMMIT');
      return { status: 'ROTATED', userId };
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure
      }
      throw err;
    } finally {
      client.release();
    }
  }

  async revokeRefreshTokenByHash(
    tokenHash: string,
    nowIso: string = new Date().toISOString(),
  ): Promise<void> {
    await this.requirePool().query(
      `UPDATE refresh_tokens
       SET revoked_at = COALESCE(revoked_at, $2)
       WHERE token_hash = $1`,
      [tokenHash, nowIso],
    );
  }

  async listLabConstraintRevisions(labId: string): Promise<ConstraintRevisionRecord[]> {
    const res = await this.requirePool().query<Record<string, unknown>>(
      `SELECT id, lab_id, constraint_id, constraint_code, action, is_post_open,
              previous_text, new_text, previous_deduction_centipoints,
              new_deduction_centipoints, changed_by, reason, created_at
       FROM lab_constraint_revisions
       WHERE lab_id = $1
       ORDER BY created_at DESC, id DESC`,
      [labId],
    );
    return res.rows.map((row) => ({
      id: String(row.id),
      labId: String(row.lab_id),
      constraintId: row.constraint_id ? String(row.constraint_id) : null,
      constraintCode: String(row.constraint_code),
      action: String(row.action ?? 'UPDATE') as ConstraintRevisionAction,
      isPostOpen: Boolean(row.is_post_open ?? true),
      previousText: String(row.previous_text ?? ''),
      newText: String(row.new_text ?? ''),
      previousDeduction: centipointsToPoints(Number(row.previous_deduction_centipoints ?? 0)),
      newDeduction: centipointsToPoints(Number(row.new_deduction_centipoints ?? 0)),
      changedBy: String(row.changed_by),
      reason: row.reason !== null && row.reason !== undefined ? String(row.reason) : null,
      createdAt: toIsoString(row.created_at),
    }));
  }

  async updateLabConstraintsAtomic(params: {
    labId: string;
    actorId: string;
    constraints: LabConstraint[];
    reason?: string | null;
    nowMs?: number;
  }): Promise<UpdateLabConstraintsResult> {
    const nowMs = params.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const cleanReason =
      params.reason && params.reason.trim().length > 0 ? params.reason.trim() : null;

    const client = await this.requirePool().connect();
    try {
      await client.query('BEGIN');
      const labRes = await client.query<Record<string, unknown>>(
        `SELECT l.*, c.code AS class_code
         FROM labs l
         LEFT JOIN classes c ON c.id = l.class_id
         WHERE l.id = $1
         FOR UPDATE OF l`,
        [params.labId],
      );
      const labRow = labRes.rows[0];
      if (!labRow) {
        throw problemException(
          HttpStatus.NOT_FOUND,
          `The requested lab with ID '${params.labId}' does not exist.`,
        );
      }

      const tcRes = await client.query<Record<string, unknown>>(
        'SELECT * FROM lab_test_cases WHERE lab_id = $1 ORDER BY ordinal ASC',
        [params.labId],
      );
      const conRes = await client.query<Record<string, unknown>>(
        'SELECT * FROM lab_constraints WHERE lab_id = $1 ORDER BY ordinal ASC FOR UPDATE',
        [params.labId],
      );
      // Preserve real DB primary key (lab_constraints.id) for FK & DELETE operations
      const existingDbConstraints: LabConstraint[] = conRes.rows.map((row) => ({
        ...mapConstraintRow(row),
        id: String(row.id),
        code: String(row.constraint_code ?? row.id),
      }));
      const openedAtIso = labRow.opened_at ? toIsoString(labRow.opened_at) : null;
      const isPostOpen = openedAtIso ? nowMs >= Date.parse(openedAtIso) : true;
      const isPublished = labRow.published_at !== null && labRow.published_at !== undefined;

      const plan = computeConstraintRevisionPlan({
        labId: params.labId,
        existingConstraints: existingDbConstraints,
        incomingConstraints: params.constraints,
        isPostOpen,
        isPublished,
        actorId: params.actorId,
        reason: cleanReason,
        nowIso,
        idForNewConstraint: (code) => `con_${params.labId}_${code}`,
      });

      let recheckQueuedCount = 0;

      if (plan.changed) {
        const deleteRevisions = plan.revisions.filter((r) => r.action === 'DELETE');
        for (const rev of deleteRevisions) {
          await client.query(
            `INSERT INTO lab_constraint_revisions (
               id, lab_id, constraint_id, constraint_code, action, is_post_open,
               previous_text, new_text, previous_deduction_centipoints,
               new_deduction_centipoints, changed_by, reason, created_at
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
            [
              rev.id,
              rev.labId,
              rev.constraintId,
              rev.constraintCode,
              rev.action,
              rev.isPostOpen,
              rev.previousText,
              rev.newText,
              pointsToCentipoints(rev.previousDeduction),
              pointsToCentipoints(rev.newDeduction),
              rev.changedBy,
              rev.reason,
              rev.createdAt,
            ],
          );
        }

        if (plan.deletedConstraintIds.length > 0) {
          await client.query(
            'DELETE FROM lab_constraints WHERE lab_id = $1 AND id = ANY($2::text[])',
            [params.labId, plan.deletedConstraintIds],
          );
        }

        // Shift existing ordinals to avoid transient UNIQUE (lab_id, ordinal) collisions
        await client.query(
          'UPDATE lab_constraints SET ordinal = ordinal + 100000 WHERE lab_id = $1',
          [params.labId],
        );

        for (let idx = 0; idx < plan.nextConstraints.length; idx += 1) {
          const c = plan.nextConstraints[idx];
          const code = (c.code ?? c.id).trim();
          const checkType = c.checkType === 'HARD_RULE' ? 'HARD_RULE' : 'LLM';
          const banPatterns = c.banPatterns ?? [];
          await client.query(
            `INSERT INTO lab_constraints (
               id, lab_id, constraint_code, check_type, constraint_text,
               ban_patterns, deduction_centipoints, ordinal
             ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)
             ON CONFLICT (id) DO UPDATE SET
               constraint_code = EXCLUDED.constraint_code,
               check_type = EXCLUDED.check_type,
               constraint_text = EXCLUDED.constraint_text,
               ban_patterns = EXCLUDED.ban_patterns,
               deduction_centipoints = EXCLUDED.deduction_centipoints,
               ordinal = EXCLUDED.ordinal`,
            [
              c.id,
              params.labId,
              code,
              checkType,
              c.text,
              JSON.stringify(banPatterns),
              pointsToCentipoints(c.deduction),
              idx + 1,
            ],
          );
        }

        const nonDeleteRevisions = plan.revisions.filter((r) => r.action !== 'DELETE');
        for (const rev of nonDeleteRevisions) {
          await client.query(
            `INSERT INTO lab_constraint_revisions (
               id, lab_id, constraint_id, constraint_code, action, is_post_open,
               previous_text, new_text, previous_deduction_centipoints,
               new_deduction_centipoints, changed_by, reason, created_at
             ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
            [
              rev.id,
              rev.labId,
              rev.constraintId,
              rev.constraintCode,
              rev.action,
              rev.isPostOpen,
              rev.previousText,
              rev.newText,
              pointsToCentipoints(rev.previousDeduction),
              pointsToCentipoints(rev.newDeduction),
              rev.changedBy,
              rev.reason,
              rev.createdAt,
            ],
          );
        }

        await client.query('UPDATE labs SET constraints_updated_at = $2 WHERE id = $1', [
          params.labId,
          nowIso,
        ]);

        const updatedConstraintsJson = JSON.stringify(plan.nextConstraints);
        // Keep queued/processing jobs aligned with latest constraints
        await client.query(
          `UPDATE submission_jobs
           SET payload = jsonb_set(payload, '{constraints}', $2::jsonb, true),
               updated_at = NOW()
           WHERE lab_id = $1 AND status IN ('PENDING', 'PROCESSING')`,
          [params.labId, updatedConstraintsJson],
        );

        // FAQ-07 & E6: invalidate stale findings for modified constraints and re-queue counted AC submissions
        if (plan.modifiedConstraintIds.length > 0) {
          await client.query(
            `DELETE FROM constraint_findings
             WHERE lab_id = $1 AND constraint_id = ANY($2::text[])`,
            [params.labId, plan.modifiedConstraintIds],
          );

          const countedAcRes = await client.query<Record<string, unknown>>(
            `SELECT s.*, u.username, u.email, u.display_name
             FROM submissions s
             LEFT JOIN users u ON u.id = s.student_id
             WHERE s.lab_id = $1
               AND s.is_counting = TRUE
               AND s.overall_verdict = 'AC'`,
            [params.labId],
          );

          if (countedAcRes.rows.length > 0) {
            const subIds = countedAcRes.rows.map((r) => String(r.id));
            await client.query(
              `UPDATE submissions
               SET checker_status = 'PENDING', checked_at = NULL
               WHERE id = ANY($1::text[])`,
              [subIds],
            );

            const updatedLabForJobs = mapLabRow(
              { ...labRow, constraints_updated_at: nowIso },
              tcRes.rows.map(mapTestCaseRow),
              plan.nextConstraints,
            );

            for (const subRow of countedAcRes.rows) {
              const subId = String(subRow.id);
              const existingJobRes = await client.query<{ id: string }>(
                'SELECT id FROM submission_jobs WHERE submission_id = $1',
                [subId],
              );
              if (existingJobRes.rows.length > 0) {
                await client.query(
                  `UPDATE submission_jobs
                   SET stage = 'CHECK',
                       status = 'PENDING',
                       attempts = 0,
                       locked_by = NULL,
                       locked_at = NULL,
                       last_error = NULL,
                       available_at = NOW(),
                       payload = jsonb_set(payload, '{constraints}', $2::jsonb, true),
                       updated_at = NOW()
                   WHERE submission_id = $1`,
                  [subId, updatedConstraintsJson],
                );
              } else {
                const mappedSub = mapSubmissionRow(subRow);
                const studentIdentifiers = [
                  mappedSub.studentId,
                  subRow.username ? String(subRow.username) : '',
                  subRow.email ? String(subRow.email) : '',
                  subRow.display_name ? String(subRow.display_name) : '',
                ].filter((v) => v.length > 0);
                const job = buildSubmissionJob(
                  mappedSub,
                  updatedLabForJobs,
                  nowIso,
                  studentIdentifiers,
                );
                await client.query(
                  `INSERT INTO submission_jobs (
                     id, submission_id, lab_id, stage, status, attempts, max_attempts,
                     available_at, payload, created_at, updated_at
                   ) VALUES ($1, $2, $3, 'CHECK', 'PENDING', 0, $4, NOW(), $5::jsonb, $6, $6)`,
                  [job.id, subId, params.labId, 3, JSON.stringify(job), nowIso],
                );
              }
              await client.query("SELECT pg_notify('submission_jobs_ready', $1)", [subId]);
              recheckQueuedCount += 1;
            }
          }
        }

        await client.query(
          `INSERT INTO audit_logs (id, lab_id, submission_id, actor_id, action, before_state, after_state, reason)
           VALUES ($1, $2, NULL, $3, 'UPDATE_LAB_CONSTRAINTS', $4::jsonb, $5::jsonb, $6)`,
          [
            `aud_${randomUUID()}`,
            params.labId,
            params.actorId,
            JSON.stringify({ constraints: existingDbConstraints }),
            JSON.stringify({
              constraints: plan.nextConstraints,
              revisionsCount: plan.revisions.length,
              recheckQueuedCount,
              isPostOpen,
            }),
            cleanReason,
          ],
        );
      }

      await client.query('COMMIT');

      const publicNextConstraints: LabConstraint[] = plan.nextConstraints.map((c) => ({
        ...c,
        id: (c.code ?? c.id).trim(),
      }));
      const updatedLab = mapLabRow(
        plan.changed ? { ...labRow, constraints_updated_at: nowIso } : labRow,
        tcRes.rows.map(mapTestCaseRow),
        publicNextConstraints,
      );
      const normalizedRevisions = plan.revisions.map((rev) =>
        rev.action === 'DELETE' ? { ...rev, constraintId: null } : rev,
      );
      return {
        lab: updatedLab,
        revisions: normalizedRevisions,
        recheckQueuedCount,
      };
    } catch (err) {
      try {
        await client.query('ROLLBACK');
      } catch {
        // Ignore rollback failure
      }
      throw err;
    } finally {
      client.release();
    }
  }

  /** Aggregates all 5 I4 observability dimensions directly from PostgreSQL without N+1 queries. */
  async getObservabilitySnapshot(): Promise<AdminObservabilitySnapshot> {
    const pool = this.requirePool();
    const budget = resolveLlmBudgetLimits();
    const sloWindowSec = resolveSloWindowSec();

    const [queueRes, gradingRes, llmRes, labUsageRes, taReviewRes] = await Promise.all([
      pool.query<{
        judge_pending: string | number;
        judge_processing: string | number;
        judge_retrying: string | number;
        judge_failed: string | number;
        check_pending: string | number;
        check_processing: string | number;
        check_retrying: string | number;
        check_failed: string | number;
        oldest_pending_age_sec: string | number | null;
      }>(
        `SELECT
           COUNT(*) FILTER (WHERE stage = 'JUDGE' AND status = 'PENDING' AND attempts = 0)::int AS judge_pending,
           COUNT(*) FILTER (WHERE stage = 'JUDGE' AND status = 'PROCESSING')::int AS judge_processing,
           COUNT(*) FILTER (WHERE stage = 'JUDGE' AND status = 'PENDING' AND attempts > 0)::int AS judge_retrying,
           COUNT(*) FILTER (WHERE stage = 'JUDGE' AND status = 'FAILED')::int AS judge_failed,
           COUNT(*) FILTER (WHERE stage = 'CHECK' AND status = 'PENDING' AND attempts = 0)::int AS check_pending,
           COUNT(*) FILTER (WHERE stage = 'CHECK' AND status = 'PROCESSING')::int AS check_processing,
           COUNT(*) FILTER (WHERE stage = 'CHECK' AND status = 'PENDING' AND attempts > 0)::int AS check_retrying,
           COUNT(*) FILTER (WHERE stage = 'CHECK' AND status = 'FAILED')::int AS check_failed,
           EXTRACT(EPOCH FROM (NOW() - MIN(created_at) FILTER (WHERE status = 'PENDING')))::double precision AS oldest_pending_age_sec
         FROM submission_jobs`,
      ),
      pool.query<{
        total_submissions: string | number;
        total_judged: string | number;
        v_ac: string | number;
        v_wa: string | number;
        v_tle: string | number;
        v_mle: string | number;
        v_re: string | number;
        v_ce: string | number;
        e2e_avg_ms: string | number | null;
        e2e_p50_ms: string | number | null;
        e2e_p95_ms: string | number | null;
        recent_judged_count: string | number;
        recent_e2e_p95_ms: string | number | null;
        sandbox_avg_ms: string | number | null;
        sandbox_p95_ms: string | number | null;
      }>(
        `SELECT
           COUNT(*)::int AS total_submissions,
           COUNT(*) FILTER (WHERE overall_verdict IS NOT NULL)::int AS total_judged,
           COUNT(*) FILTER (WHERE overall_verdict = 'AC')::int AS v_ac,
           COUNT(*) FILTER (WHERE overall_verdict = 'WA')::int AS v_wa,
           COUNT(*) FILTER (WHERE overall_verdict = 'TLE')::int AS v_tle,
           COUNT(*) FILTER (WHERE overall_verdict = 'MLE')::int AS v_mle,
           COUNT(*) FILTER (WHERE overall_verdict = 'RE')::int AS v_re,
           COUNT(*) FILTER (WHERE overall_verdict = 'CE')::int AS v_ce,
           AVG(GREATEST(0, EXTRACT(EPOCH FROM (judged_at - submitted_at)) * 1000))
             FILTER (WHERE judged_at IS NOT NULL)::double precision AS e2e_avg_ms,
           PERCENTILE_CONT(0.5) WITHIN GROUP (
             ORDER BY GREATEST(0, EXTRACT(EPOCH FROM (judged_at - submitted_at)) * 1000)
           ) FILTER (WHERE judged_at IS NOT NULL)::double precision AS e2e_p50_ms,
           PERCENTILE_CONT(0.95) WITHIN GROUP (
             ORDER BY GREATEST(0, EXTRACT(EPOCH FROM (judged_at - submitted_at)) * 1000)
           ) FILTER (WHERE judged_at IS NOT NULL)::double precision AS e2e_p95_ms,
           COUNT(*) FILTER (
             WHERE judged_at IS NOT NULL
               AND judged_at >= NOW() - ($1::int * INTERVAL '1 second')
           )::int AS recent_judged_count,
           PERCENTILE_CONT(0.95) WITHIN GROUP (
             ORDER BY GREATEST(0, EXTRACT(EPOCH FROM (judged_at - submitted_at)) * 1000)
           ) FILTER (
             WHERE judged_at IS NOT NULL
               AND judged_at >= NOW() - ($1::int * INTERVAL '1 second')
           )::double precision AS recent_e2e_p95_ms,
           AVG(max_time_ms) FILTER (WHERE max_time_ms IS NOT NULL)::double precision AS sandbox_avg_ms,
           PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY max_time_ms)
             FILTER (WHERE max_time_ms IS NOT NULL)::double precision AS sandbox_p95_ms
         FROM submissions`,
        [sloWindowSec],
      ),
      pool.query<{
        total_calls: string | number;
        st_ok: string | number;
        st_schema: string | number;
        st_evidence: string | number;
        st_timeout: string | number;
        st_provider: string | number;
        lat_avg_ms: string | number | null;
        lat_p50_ms: string | number | null;
        lat_p95_ms: string | number | null;
        total_input_tokens: string | number;
        total_output_tokens: string | number;
        total_cost_micros: string | number;
      }>(
        `SELECT
           COUNT(*)::int AS total_calls,
           COUNT(*) FILTER (WHERE status = 'OK')::int AS st_ok,
           COUNT(*) FILTER (WHERE status = 'SCHEMA_INVALID')::int AS st_schema,
           COUNT(*) FILTER (WHERE status = 'EVIDENCE_MISMATCH')::int AS st_evidence,
           COUNT(*) FILTER (WHERE status = 'TIMEOUT')::int AS st_timeout,
           COUNT(*) FILTER (WHERE status = 'PROVIDER_ERROR')::int AS st_provider,
           AVG(latency_ms)::double precision AS lat_avg_ms,
           PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY latency_ms)::double precision AS lat_p50_ms,
           PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY latency_ms)::double precision AS lat_p95_ms,
           COALESCE(SUM(input_tokens), 0)::bigint AS total_input_tokens,
           COALESCE(SUM(output_tokens), 0)::bigint AS total_output_tokens,
           COALESCE(SUM(estimated_cost_micros), 0)::bigint AS total_cost_micros
         FROM model_call_logs`,
      ),
      pool.query<{
        lab_id: string;
        lab_title: string;
        class_code: string;
        calls: string | number;
        input_tokens: string | number;
        output_tokens: string | number;
        cost_micros: string | number;
      }>(
        `SELECT
           l.id AS lab_id,
           l.title AS lab_title,
           c.code AS class_code,
           COUNT(m.id)::int AS calls,
           COALESCE(SUM(m.input_tokens), 0)::bigint AS input_tokens,
           COALESCE(SUM(m.output_tokens), 0)::bigint AS output_tokens,
           COALESCE(SUM(m.estimated_cost_micros), 0)::bigint AS cost_micros
         FROM labs l
         INNER JOIN classes c ON c.id = l.class_id
         LEFT JOIN model_call_logs m ON m.lab_id = l.id
         GROUP BY l.id, l.title, c.code
         ORDER BY cost_micros DESC, calls DESC, l.id ASC`,
      ),
      pool.query<{
        llm_violation_reviewed: string | number;
        llm_violation_rejected: string | number;
        llm_pass_reviewed: string | number;
        llm_pass_overridden: string | number;
        total_findings: string | number;
        unsure_count: string | number;
        unsure_model: string | number;
        unsure_schema: string | number;
        unsure_evidence: string | number;
        unsure_timeout: string | number;
        unsure_cost_cap: string | number;
        unsure_model_off: string | number;
        unsure_provider: string | number;
        recent_findings_count: string | number;
        recent_unsure_count: string | number;
        recent_unsure_cost_cap: string | number;
      }>(
        `SELECT
           COUNT(*) FILTER (WHERE source = 'LLM' AND verdict = 'violation' AND ta_decision IS NOT NULL)::int AS llm_violation_reviewed,
           COUNT(*) FILTER (WHERE source = 'LLM' AND verdict = 'violation' AND ta_decision = 'PASS')::int AS llm_violation_rejected,
           COUNT(*) FILTER (WHERE source = 'LLM' AND verdict = 'pass' AND ta_decision IS NOT NULL)::int AS llm_pass_reviewed,
           COUNT(*) FILTER (WHERE source = 'LLM' AND verdict = 'pass' AND ta_decision = 'VIOLATION')::int AS llm_pass_overridden,
           COUNT(*)::int AS total_findings,
           COUNT(*) FILTER (WHERE verdict = 'unsure')::int AS unsure_count,
           COUNT(*) FILTER (WHERE verdict = 'unsure' AND unsure_reason = 'MODEL_UNSURE')::int AS unsure_model,
           COUNT(*) FILTER (WHERE verdict = 'unsure' AND unsure_reason = 'SCHEMA_INVALID')::int AS unsure_schema,
           COUNT(*) FILTER (WHERE verdict = 'unsure' AND unsure_reason = 'EVIDENCE_MISMATCH')::int AS unsure_evidence,
           COUNT(*) FILTER (WHERE verdict = 'unsure' AND unsure_reason = 'TIMEOUT')::int AS unsure_timeout,
           COUNT(*) FILTER (WHERE verdict = 'unsure' AND unsure_reason = 'COST_CAP_EXCEEDED')::int AS unsure_cost_cap,
           COUNT(*) FILTER (WHERE verdict = 'unsure' AND unsure_reason = 'MODEL_OFF')::int AS unsure_model_off,
           COUNT(*) FILTER (WHERE verdict = 'unsure' AND unsure_reason = 'PROVIDER_ERROR')::int AS unsure_provider,
           COUNT(*) FILTER (
             WHERE created_at >= NOW() - ($1::int * INTERVAL '1 second')
           )::int AS recent_findings_count,
           COUNT(*) FILTER (
             WHERE verdict = 'unsure'
               AND created_at >= NOW() - ($1::int * INTERVAL '1 second')
           )::int AS recent_unsure_count,
           COUNT(*) FILTER (
             WHERE verdict = 'unsure'
               AND unsure_reason = 'COST_CAP_EXCEEDED'
               AND created_at >= NOW() - ($1::int * INTERVAL '1 second')
           )::int AS recent_unsure_cost_cap
         FROM constraint_findings`,
        [sloWindowSec],
      ),
    ]);

    const q = queueRes.rows[0];
    const judgePending = Number(q?.judge_pending ?? 0);
    const judgeProcessing = Number(q?.judge_processing ?? 0);
    const judgeRetrying = Number(q?.judge_retrying ?? 0);
    const judgeFailed = Number(q?.judge_failed ?? 0);
    const checkPending = Number(q?.check_pending ?? 0);
    const checkProcessing = Number(q?.check_processing ?? 0);
    const checkRetrying = Number(q?.check_retrying ?? 0);
    const checkFailed = Number(q?.check_failed ?? 0);
    const oldestPendingAgeSec =
      q?.oldest_pending_age_sec !== null && q?.oldest_pending_age_sec !== undefined
        ? Math.max(0, Math.round(Number(q.oldest_pending_age_sec)))
        : null;

    const g = gradingRes.rows[0];
    const roundOrNull = (val: string | number | null | undefined): number | null =>
      val === null || val === undefined ? null : Math.round(Number(val));

    const l = llmRes.rows[0];
    const totalEstimatedCostUsd = Number(
      (Number(l?.total_cost_micros ?? 0) / 1_000_000).toFixed(6),
    );
    const totalBudgetUsedPct =
      budget.maxCostUsdTotal > 0
        ? Number(((totalEstimatedCostUsd / budget.maxCostUsdTotal) * 100).toFixed(2))
        : 0;

    const byLab: LabUsageMetricItem[] = labUsageRes.rows.map((row) => {
      const calls = Number(row.calls ?? 0);
      const estimatedCostUsd = Number((Number(row.cost_micros ?? 0) / 1_000_000).toFixed(6));
      return {
        labId: String(row.lab_id),
        labTitle: String(row.lab_title),
        classCode: String(row.class_code),
        calls,
        inputTokens: Number(row.input_tokens ?? 0),
        outputTokens: Number(row.output_tokens ?? 0),
        estimatedCostUsd,
        capStatus: computeLabCapStatus({
          calls,
          labCostUsd: estimatedCostUsd,
          totalCostUsd: totalEstimatedCostUsd,
          maxCallsPerLab: budget.maxCallsPerLab,
          maxCostUsdPerLab: budget.maxCostUsdPerLab,
          maxCostUsdTotal: budget.maxCostUsdTotal,
        }),
      };
    });

    const t = taReviewRes.rows[0];
    return {
      generatedAt: new Date().toISOString(),
      persistenceMode: 'postgres',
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
        oldestPendingAgeSec,
      },
      grading: {
        totalSubmissions: Number(g?.total_submissions ?? 0),
        totalJudged: Number(g?.total_judged ?? 0),
        verdictBreakdown: {
          AC: Number(g?.v_ac ?? 0),
          WA: Number(g?.v_wa ?? 0),
          TLE: Number(g?.v_tle ?? 0),
          MLE: Number(g?.v_mle ?? 0),
          RE: Number(g?.v_re ?? 0),
          CE: Number(g?.v_ce ?? 0),
        },
        endToEndAvgMs: roundOrNull(g?.e2e_avg_ms),
        endToEndP50Ms: roundOrNull(g?.e2e_p50_ms),
        endToEndP95Ms: roundOrNull(g?.e2e_p95_ms),
        sandboxAvgMs: roundOrNull(g?.sandbox_avg_ms),
        sandboxP95Ms: roundOrNull(g?.sandbox_p95_ms),
      },
      llm: {
        totalCalls: Number(l?.total_calls ?? 0),
        statusBreakdown: {
          OK: Number(l?.st_ok ?? 0),
          SCHEMA_INVALID: Number(l?.st_schema ?? 0),
          EVIDENCE_MISMATCH: Number(l?.st_evidence ?? 0),
          TIMEOUT: Number(l?.st_timeout ?? 0),
          PROVIDER_ERROR: Number(l?.st_provider ?? 0),
        },
        latencyAvgMs: roundOrNull(l?.lat_avg_ms),
        latencyP50Ms: roundOrNull(l?.lat_p50_ms),
        latencyP95Ms: roundOrNull(l?.lat_p95_ms),
      },
      usage: {
        totalInputTokens: Number(l?.total_input_tokens ?? 0),
        totalOutputTokens: Number(l?.total_output_tokens ?? 0),
        totalEstimatedCostUsd,
        budget: {
          ...budget,
          totalBudgetUsedPct,
        },
        byLab,
      },
      taReview: buildTaReviewMetrics({
        llmViolationReviewed: Number(t?.llm_violation_reviewed ?? 0),
        llmViolationRejectedToPass: Number(t?.llm_violation_rejected ?? 0),
        llmPassReviewed: Number(t?.llm_pass_reviewed ?? 0),
        llmPassOverriddenToViolation: Number(t?.llm_pass_overridden ?? 0),
      }),
      http: getHttpMetricsSnapshot(),
      unsure: buildUnsureMetrics({
        totalFindings: Number(t?.total_findings ?? 0),
        unsureCount: Number(t?.unsure_count ?? 0),
        byReason: {
          MODEL_UNSURE: Number(t?.unsure_model ?? 0),
          SCHEMA_INVALID: Number(t?.unsure_schema ?? 0),
          EVIDENCE_MISMATCH: Number(t?.unsure_evidence ?? 0),
          TIMEOUT: Number(t?.unsure_timeout ?? 0),
          COST_CAP_EXCEEDED: Number(t?.unsure_cost_cap ?? 0),
          MODEL_OFF: Number(t?.unsure_model_off ?? 0),
          PROVIDER_ERROR: Number(t?.unsure_provider ?? 0),
        },
      }),
      recentWindow: (() => {
        const recentFindingsCount = Number(t?.recent_findings_count ?? 0);
        const recentUnsureCount = Number(t?.recent_unsure_count ?? 0);
        return {
          windowSec: sloWindowSec,
          judgedCount: Number(g?.recent_judged_count ?? 0),
          endToEndP95Ms: roundOrNull(g?.recent_e2e_p95_ms),
          findingsCount: recentFindingsCount,
          unsureCount: recentUnsureCount,
          unsureRatePct:
            recentFindingsCount > 0
              ? Number(((recentUnsureCount / recentFindingsCount) * 100).toFixed(2))
              : 0,
          costCapExceededCount: Number(t?.recent_unsure_cost_cap ?? 0),
        };
      })(),
    };
  }

  async recordObservabilityLog(
    input: RecordObservabilityLogInput,
    extraPii?: ReadonlyArray<string>,
  ): Promise<ObservabilityLogEntry> {
    const entry = normalizeObservabilityLogEntry(input, extraPii);
    await this.requirePool().query(
      `INSERT INTO observability_logs (
         id, ts, level, service, trace_id, request_id, submission_id,
         lab_id, event, duration_ms, metadata_json
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)`,
      [
        entry.id,
        entry.ts,
        entry.level,
        entry.service,
        entry.traceId,
        entry.requestId,
        entry.submissionId,
        entry.labId,
        entry.event,
        entry.durationMs,
        JSON.stringify(entry.metadata),
      ],
    );
    return entry;
  }

  async recordTraceSpan(
    input: RecordTraceSpanInput,
    extraPii?: ReadonlyArray<string>,
  ): Promise<SubmissionTraceSpanRecord> {
    const span = normalizeTraceSpanRecord(input, extraPii);
    await this.requirePool().query(
      `INSERT INTO submission_trace_spans (
         id, submission_id, trace_id, service, span_name, status,
         started_at, ended_at, duration_ms, metadata_json
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)`,
      [
        span.id,
        span.submissionId,
        span.traceId,
        span.service,
        span.spanName,
        span.status,
        span.startedAt,
        span.endedAt,
        span.durationMs,
        JSON.stringify(span.metadata),
      ],
    );
    return span;
  }

  /**
   * Read-only structured log query (PA#5 D3/D4): strictly selects metadata columns only,
   * never joins prompts, source code, raw LLM responses, or user PII.
   */
  async getSubmissionLogs(query: ObservabilityLogQuery): Promise<ObservabilityLogEntry[]> {
    const limit = Math.min(500, Math.max(1, Math.floor(query.limit ?? 200)));
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (query.submissionId?.trim()) {
      params.push(query.submissionId.trim());
      conditions.push(`submission_id = $${params.length}`);
    }
    if (query.traceId?.trim()) {
      params.push(query.traceId.trim());
      conditions.push(`trace_id = $${params.length}`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const orderClause =
      conditions.length > 0 ? 'ORDER BY ts ASC, id ASC' : 'ORDER BY ts DESC, id DESC';
    params.push(limit);

    const res = await this.requirePool().query<{
      id: string;
      ts: string | Date;
      level: ObservabilityLogEntry['level'];
      service: ObservabilityLogEntry['service'];
      trace_id: string | null;
      request_id: string | null;
      submission_id: string | null;
      lab_id: string | null;
      event: string;
      duration_ms: number | null;
      metadata_json: unknown;
    }>(
      `SELECT id, ts, level, service, trace_id, request_id, submission_id,
              lab_id, event, duration_ms, metadata_json
       FROM observability_logs
       ${whereClause}
       ${orderClause}
       LIMIT $${params.length}`,
      params,
    );

    return res.rows.map((row) => ({
      id: String(row.id),
      ts: toIsoString(row.ts),
      level: row.level,
      service: row.service,
      traceId: row.trace_id ? String(row.trace_id) : null,
      requestId: row.request_id ? String(row.request_id) : null,
      submissionId: row.submission_id ? String(row.submission_id) : null,
      labId: row.lab_id ? String(row.lab_id) : null,
      event: String(row.event),
      durationMs:
        row.duration_ms === null || row.duration_ms === undefined ? null : Number(row.duration_ms),
      metadata: sanitizeObservabilityMetadata(
        parseJsonColumn<Record<string, unknown>>(row.metadata_json, {}),
      ),
    }));
  }

  /**
   * Read-only distributed trace query for a single submissionId (PA#5 D3/D4).
   * Strictly omits prompts, source code, raw responses, and student PII.
   */
  async getSubmissionTrace(submissionId: string): Promise<SubmissionTraceView> {
    const trimmedId = submissionId.trim();
    const res = await this.requirePool().query<{
      id: string;
      submission_id: string;
      trace_id: string;
      service: SubmissionTraceSpanRecord['service'];
      span_name: SubmissionTraceSpanRecord['spanName'];
      status: SubmissionTraceSpanRecord['status'];
      started_at: string | Date;
      ended_at: string | Date;
      duration_ms: number;
      metadata_json: unknown;
    }>(
      `SELECT id, submission_id, trace_id, service, span_name, status,
              started_at, ended_at, duration_ms, metadata_json
       FROM submission_trace_spans
       WHERE submission_id = $1
       ORDER BY started_at ASC, id ASC`,
      [trimmedId],
    );

    const spans: SubmissionTraceSpanRecord[] = res.rows.map((row) => ({
      id: String(row.id),
      submissionId: String(row.submission_id),
      traceId: String(row.trace_id),
      service: row.service,
      spanName: row.span_name,
      status: row.status,
      startedAt: toIsoString(row.started_at),
      endedAt: toIsoString(row.ended_at),
      durationMs: Math.max(0, Number(row.duration_ms ?? 0)),
      metadata: sanitizeObservabilityMetadata(
        parseJsonColumn<Record<string, unknown>>(row.metadata_json, {}),
      ),
    }));

    const traceId = spans[0]?.traceId ?? null;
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

  /** Persists a durable SLO alert transition (FIRING / RESOLVED) into slo_alert_events (PA#5 D4). */
  async recordSloAlertEvent(input: RecordSloAlertEventInput): Promise<SloAlertEventRecord> {
    const id = input.id?.trim() || `alt_${randomUUID()}`;
    const triggeredAt = input.triggeredAt?.trim() || new Date().toISOString();
    const webhookDelivered = Boolean(input.webhookDelivered);
    const metadata = sanitizeObservabilityMetadata(input.metadata ?? {});
    const summary =
      String(input.summary).trim() || `${input.sloKey} transitioned to ${input.state}`;

    await this.requirePool().query(
      `INSERT INTO slo_alert_events (
         id, slo_key, state, measured_value, threshold_value,
         summary, webhook_delivered, metadata_json, triggered_at
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
      [
        id,
        input.sloKey,
        input.state,
        input.measuredValue,
        input.thresholdValue,
        summary,
        webhookDelivered,
        JSON.stringify(metadata),
        triggeredAt,
      ],
    );

    return {
      id,
      sloKey: input.sloKey,
      state: input.state,
      measuredValue: input.measuredValue,
      thresholdValue: input.thresholdValue,
      summary,
      webhookDelivered,
      metadata,
      triggeredAt,
    };
  }

  /** Lists persisted SLO alert events newest-first (PA#5 D4). */
  async listSloAlertEvents(limit = 50): Promise<SloAlertEventRecord[]> {
    const safeLimit = Math.min(500, Math.max(1, Math.floor(limit)));
    const res = await this.requirePool().query<{
      id: string;
      slo_key: string;
      state: SloAlertEventRecord['state'];
      measured_value: string | number;
      threshold_value: string | number;
      summary: string;
      webhook_delivered: boolean;
      metadata_json: unknown;
      triggered_at: string | Date;
    }>(
      `SELECT id, slo_key, state, measured_value, threshold_value,
              summary, webhook_delivered, metadata_json, triggered_at
       FROM slo_alert_events
       ORDER BY triggered_at DESC, id DESC
       LIMIT $1`,
      [safeLimit],
    );

    return res.rows.map((row) => ({
      id: String(row.id),
      sloKey: String(row.slo_key),
      state: row.state,
      measuredValue: Number(row.measured_value ?? 0),
      thresholdValue: Number(row.threshold_value ?? 0),
      summary: String(row.summary),
      webhookDelivered: Boolean(row.webhook_delivered),
      metadata: sanitizeObservabilityMetadata(
        parseJsonColumn<Record<string, unknown>>(row.metadata_json, {}),
      ),
      triggeredAt: toIsoString(row.triggered_at),
    }));
  }
}
