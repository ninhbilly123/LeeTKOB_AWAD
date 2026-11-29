import { readFileSync } from 'node:fs';
import {
  deriveConstraintMetadataFromText,
  parseBanListFromConstraintText,
} from '../src/labs/constraint-metadata.util';
import { HARDENING_MIGRATION_VERSION, listMigrationPairs } from '../src/persistence/migrations';
import type { PgClientLike, PgPoolLike, PgQueryResult } from '../src/persistence/pg.types';
import { PostgresPersistence } from '../src/persistence/postgres.store';

function createRecordingPool(
  customHandler?: (text: string, values?: unknown[]) => PgQueryResult | undefined,
): {
  pool: PgPoolLike;
  queries: Array<{ text: string; values?: unknown[] }>;
} {
  const queries: Array<{ text: string; values?: unknown[] }> = [];
  const client: PgClientLike = {
    query: async <R extends Record<string, unknown>>(
      text: string,
      values?: unknown[],
    ): Promise<PgQueryResult<R>> => {
      queries.push({ text: text.trim(), values });
      const custom = customHandler?.(text.trim(), values);
      if (custom) {
        return custom as unknown as PgQueryResult<R>;
      }
      return { rows: [], rowCount: 0 };
    },
    release: jest.fn(),
  };
  const pool: PgPoolLike = {
    query: client.query,
    connect: async () => client,
    end: async () => undefined,
  };
  return { pool, queries };
}

describe('DB Schema Hardening Migration 0002 & Source Bug Fixes (AC1, AC2, AC3)', () => {
  it('AC3: defines paired 0002_harden_schema_and_indexes up/down SQL with lock_timeout, case-insensitive unique indexes, hot indexes, and invariants', () => {
    const pairs = listMigrationPairs();
    const m2 = pairs.find((p) => p.version === HARDENING_MIGRATION_VERSION);
    expect(m2).toBeDefined();

    const upSql = readFileSync(m2!.upPath, 'utf8');
    const downSql = readFileSync(m2!.downPath, 'utf8');

    expect(upSql).toContain("SET lock_timeout = '2s';");
    expect(downSql).toContain("SET lock_timeout = '2s';");

    for (const indexName of [
      'uniq_users_username_lower',
      'uniq_users_email_lower',
      'idx_users_role_cursor',
      'uniq_classes_invite_code_upper',
      'idx_enrollments_class_active',
      'idx_constraint_revisions_lab',
      'idx_submissions_lab_submitted',
      'idx_jobs_stale_processing',
      'idx_model_call_logs_lab',
      'idx_audit_logs_lab_created',
      'idx_audit_logs_submission',
    ]) {
      expect(upSql).toContain(indexName);
      expect(downSql).toContain(`DROP INDEX IF EXISTS ${indexName};`);
    }

    for (const constraintName of [
      'chk_users_trimmed_ids',
      'chk_classes_trimmed_codes',
      'chk_enrollments_dropped_at',
      'chk_lab_constraints_check_type',
      'chk_lab_constraints_ban_patterns_array',
      'uniq_lab_constraints_id_lab',
      'fk_constraint_revisions_constraint_lab',
      'chk_jobs_processing_lease',
      'chk_idempotency_expiry',
      'chk_findings_pass_zero_deduction',
    ]) {
      expect(upSql).toContain(constraintName);
      expect(downSql).toContain(`DROP CONSTRAINT IF EXISTS ${constraintName};`);
    }
  });

  it('AC1: scopes lab_test_cases.id by lab.id so two labs sending tc_1/tc_2 never overwrite each other (and avoids double prefixing)', async () => {
    const { pool, queries } = createRecordingPool();
    const pg = new PostgresPersistence(undefined, pool);

    await pg.saveLab({
      id: 'lab_alpha',
      classId: 'class_cs101',
      title: 'Lab Alpha',
      statement: 'Statement A',
      deadline: '2099-01-01T00:00:00.000Z',
      maxPayloadSize: 65536,
      isActive: true,
      testCases: [
        { id: 'tc_1', ordinal: 1, input: '1\n', expectedOutput: '1\n', isHidden: false },
        { id: 'tc_2', ordinal: 2, input: '2\n', expectedOutput: '2\n', isHidden: true },
      ],
      constraints: [],
    });

    await pg.saveLab({
      id: 'lab_beta',
      classId: 'class_cs101',
      title: 'Lab Beta',
      statement: 'Statement B',
      deadline: '2099-01-02T00:00:00.000Z',
      maxPayloadSize: 65536,
      isActive: true,
      testCases: [
        { id: 'tc_1', ordinal: 1, input: '9\n', expectedOutput: '9\n', isHidden: false },
        // Already lab-scoped IDs returned by getLab() must not be double-prefixed
        {
          id: 'tc_lab_beta_tc_2',
          ordinal: 2,
          input: '8\n',
          expectedOutput: '8\n',
          isHidden: true,
        },
      ],
      constraints: [],
    });

    const tcInserts = queries.filter((q) => q.text.startsWith('INSERT INTO lab_test_cases'));
    expect(tcInserts).toHaveLength(4);
    expect(tcInserts.map((q) => q.values?.[0])).toEqual([
      'tc_lab_alpha_tc_1',
      'tc_lab_alpha_tc_2',
      'tc_lab_beta_tc_1',
      'tc_lab_beta_tc_2',
    ]);
  });

  it('AC1: derives check_type and ban_patterns directly from constraint_text per Proposal §2.1', async () => {
    expect(
      parseBanListFromConstraintText('Do not call `std::sort`, `qsort`, or `std::sort`.'),
    ).toEqual(['std::sort', 'qsort']);
    expect(parseBanListFromConstraintText('Implement merge sort recursively.')).toBeNull();
    expect(
      deriveConstraintMetadataFromText('Do not use `<algorithm>` or `std::stable_sort`.'),
    ).toEqual({
      checkType: 'HARD_RULE',
      banPatterns: ['<algorithm>', 'std::stable_sort'],
    });
    expect(deriveConstraintMetadataFromText('Sort in place without a second buffer.')).toEqual({
      checkType: 'LLM',
      banPatterns: [],
    });

    const { pool, queries } = createRecordingPool();
    const pg = new PostgresPersistence(undefined, pool);

    await pg.saveLab({
      id: 'lab_meta',
      classId: 'class_cs101',
      title: 'Proposal §2.1 Single Source of Truth',
      statement: 'Sort array.',
      deadline: '2099-01-01T00:00:00.000Z',
      maxPayloadSize: 65536,
      isActive: true,
      testCases: [{ id: 'tc_1', input: '1', expectedOutput: '1', isHidden: false }],
      constraints: [
        // Even without banPatterns supplied, DB stores HARD_RULE + parsed backticks
        {
          id: 'C1',
          text: 'Do not call a library sort: `std::sort`, `qsort`.',
          deduction: 3,
        },
        // Even if legacy SEMANTIC_LLM was passed, DB canonicalizes to LLM + []
        {
          id: 'C2',
          checkType: 'SEMANTIC_LLM',
          text: 'Use divide-and-conquer merge sort.',
          banPatterns: ['stale_pattern'],
          deduction: 4,
        },
      ],
    });

    const conInserts = queries.filter((q) => q.text.startsWith('INSERT INTO lab_constraints'));
    expect(conInserts).toHaveLength(2);
    expect(conInserts[0].values?.[3]).toBe('HARD_RULE');
    expect(conInserts[0].values?.[5]).toBe(JSON.stringify(['std::sort', 'qsort']));
    expect(conInserts[1].values?.[3]).toBe('LLM');
    expect(conInserts[1].values?.[5]).toBe('[]');
  });

  it('AC2: resets submission_jobs attempts on JUDGE -> CHECK, marks failed stale JUDGE jobs as JUDGE_ERROR, and preserves TA-reviewed constraint_findings', async () => {
    const { pool, queries } = createRecordingPool((text) => {
      if (text.includes('AS affected_count')) {
        return { rows: [{ affected_count: 2 }], rowCount: 1 };
      }
      if (text.includes('SELECT id, constraint_code FROM lab_constraints')) {
        return { rows: [{ id: 'con_lab_1_C1', constraint_code: 'C1' }], rowCount: 1 };
      }
      return undefined;
    });
    const pg = new PostgresPersistence(undefined, pool);

    // 1. JUDGE -> CHECK resets attempts = 0 & last_error = NULL
    await pg.recordJudgeResult({
      submissionId: 'sub_ac_1',
      overallVerdict: 'AC',
      compileOutput: null,
      testResults: [{ ordinal: 1, verdict: 'AC', timeMs: 12, memoryKb: 2048 }],
      maxTimeMs: 12,
      maxMemoryKb: 2048,
      judgedAt: '2026-11-29T00:00:00.000Z',
    });
    const checkTransition = queries.find(
      (q) => q.text.includes('UPDATE submission_jobs') && q.text.includes("stage = 'CHECK'"),
    );
    expect(checkTransition?.text).toContain('attempts = 0');
    expect(checkTransition?.text).toContain('last_error = NULL');

    // 2. requeueStaleJobs atomically updates submissions.pipeline_status = 'JUDGE_ERROR' when JUDGE exhausts retries
    const affected = await pg.requeueStaleJobs(120);
    expect(affected).toBe(2);
    const staleSql = queries.find((q) => q.text.includes('WITH updated_jobs AS'));
    expect(staleSql?.text).toContain("pipeline_status = 'JUDGE_ERROR'");
    expect(staleSql?.text).toContain("status = 'FAILED' AND stage = 'JUDGE'");

    // 3. recordCheckerResult preserves review_status & is_sampled_pass when ta_decision IS NOT NULL
    await pg.recordCheckerResult({
      submissionId: 'sub_ac_1',
      labId: 'lab_1',
      model: null,
      promptVersion: null,
      checkedAt: '2026-11-29T00:01:00.000Z',
      findings: [
        {
          constraintCode: 'C1',
          source: 'HARD_RULE',
          verdict: 'violation',
          unsureReason: null,
          evidence: [{ line: 2, text: 'std::sort(a, a+n);' }],
          reason: 'Banned call',
        },
      ],
      callLogs: [],
    });
    const findingUpsert = queries.find((q) => q.text.startsWith('INSERT INTO constraint_findings'));
    expect(findingUpsert?.text).toContain('WHEN constraint_findings.ta_decision IS NOT NULL');
  });
});
