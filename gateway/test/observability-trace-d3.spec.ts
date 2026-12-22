import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import request from 'supertest';
import {
  formatStructuredLogJson,
  normalizeObservabilityLogEntry,
  sanitizeObservabilityMetadata,
} from '../src/observability/log-redactor';
import { ObservabilityService } from '../src/observability/observability.service';
import {
  OBSERVABILITY_TRACES_MIGRATION_VERSION,
  listMigrationPairs,
} from '../src/persistence/migrations';
import type { PgPoolLike, PgQueryResult } from '../src/persistence/pg.types';
import { PostgresPersistence } from '../src/persistence/postgres.store';
import { createTestApp } from './support/test-app';
import { submissionStore } from './support/submissions.fixtures';

describe('PA#5 Task D3: Unified Structured Logs, Cross-Queue 7-Span Trace & Secret/PII Redaction', () => {
  let app: INestApplication;

  async function login(username: string, password: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .set('Content-Type', 'application/json')
      .send({ username, password })
      .expect(200);
    return res.body.accessToken as string;
  }

  beforeEach(async () => {
    app = await createTestApp();
  });

  afterEach(async () => {
    delete process.env.LOG_HTTP_REQUESTS;
    await app.close();
  });

  it('defines migration 0006 with lock_timeout, nullable trace_id, 7-span CHECK, observability_logs, slo_alert_events, and clean down rollback', () => {
    const pairs = listMigrationPairs();
    const m0006 = pairs.find((p) => p.version === OBSERVABILITY_TRACES_MIGRATION_VERSION);
    expect(m0006).toBeDefined();
    expect(m0006!.version).toBe('0006_add_observability_traces_and_alerts');

    const upSql = readFileSync(m0006!.upPath, 'utf8');
    const downSql = readFileSync(m0006!.downPath, 'utf8');

    expect(upSql).toContain("SET lock_timeout = '2s'");
    expect(upSql).toContain('ALTER TABLE submissions');
    expect(upSql).toContain('ADD COLUMN IF NOT EXISTS trace_id TEXT NULL');
    expect(upSql).toContain('ALTER TABLE submission_jobs');
    expect(upSql).toContain('CREATE TABLE IF NOT EXISTS submission_trace_spans');
    expect(upSql).toContain('CREATE TABLE IF NOT EXISTS observability_logs');
    expect(upSql).toContain('CREATE TABLE IF NOT EXISTS slo_alert_events');

    for (const spanName of [
      'http.submit',
      'queue.wait_judge',
      'judge.sandbox',
      'queue.wait_check',
      'checker.hard_rules',
      'checker.llm_call',
      'store.verdict',
    ]) {
      expect(upSql).toContain(`'${spanName}'`);
    }

    expect(downSql).toContain('DROP TABLE IF EXISTS slo_alert_events');
    expect(downSql).toContain('DROP TABLE IF EXISTS observability_logs');
    expect(downSql).toContain('DROP TABLE IF EXISTS submission_trace_spans');
    expect(downSql).toContain('DROP COLUMN IF EXISTS trace_id');
  });

  it('propagates traceId from HTTP submit and returns logs from all 3 services plus all 7 trace spans by one submissionId', async () => {
    const ta1Token = await login('ta1', 'ta123');
    const stu1Token = await login('student1', 'student123');

    const labRes = await request(app.getHttpServer())
      .post('/labs')
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({
        classId: 'class_cs101',
        title: 'D3 Trace Propagation Lab',
        statement: 'Implement merge sort.',
        deadline: '2099-12-31T23:59:59.000Z',
        testCases: [{ id: 'tc1', input: '2\n2 1\n', expectedOutput: '1 2\n', isHidden: false }],
        constraints: [
          { id: 'C1', text: 'Do not call `std::sort`.', deduction: 3 },
          { id: 'C2', text: 'Use merge sort.', deduction: 4 },
        ],
      })
      .expect(201);
    const labId = labRes.body.id as string;

    const stdoutLines: string[] = [];
    const writeSpy = jest
      .spyOn(process.stdout, 'write')
      .mockImplementation((chunk: string | Uint8Array) => {
        stdoutLines.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
        return true;
      });

    process.env.LOG_HTTP_REQUESTS = 'true';
    const traceId = 'trace-d3-e2e-001';
    let subId = '';
    try {
      const subRes = await request(app.getHttpServer())
        .post(`/labs/${labId}/submissions`)
        .set('Authorization', `Bearer ${stu1Token}`)
        .set('Idempotency-Key', randomUUID())
        .set('X-Request-Id', traceId)
        .set('Content-Type', 'application/json')
        .send({ code: '#include <iostream>\nint main() { return 0; }\n' })
        .expect(201);
      subId = subRes.body.id as string;
    } finally {
      writeSpy.mockRestore();
    }

    // Verify Gateway stdout access log is structured JSON with traceId + submissionId and zero PII
    const httpLogRaw = stdoutLines.find(
      (line) => line.includes('"event":"http_request"') && line.includes(subId),
    );
    expect(httpLogRaw).toBeDefined();
    const httpLog = JSON.parse(httpLogRaw!) as Record<string, unknown>;
    expect(httpLog.service).toBe('gateway');
    expect(httpLog.traceId).toBe(traceId);
    expect(httpLog.submissionId).toBe(subId);
    expect(httpLog.labId).toBe(labId);
    expect(httpLogRaw).not.toContain('Nguyễn Nhật Duy');
    expect(httpLogRaw).not.toContain('student1@leetkob.edu.vn');
    expect(httpLogRaw).not.toContain('#include <iostream>');

    // Verify stored submission & job carry traceId
    const storedSub = submissionStore.getSubmission(subId);
    expect(storedSub?.traceId).toBe(traceId);

    // Simulate worker + checker recording the remaining 6 spans and logs for the same submissionId
    const baseMs = Date.now() + 100;
    const iso = (offsetMs: number) => new Date(baseMs + offsetMs).toISOString();

    await submissionStore.recordTraceSpanAsync({
      submissionId: subId,
      traceId,
      service: 'judge-worker',
      spanName: 'queue.wait_judge',
      startedAt: iso(10),
      endedAt: iso(35),
    });
    await submissionStore.recordTraceSpanAsync({
      submissionId: subId,
      traceId,
      service: 'judge-worker',
      spanName: 'judge.sandbox',
      startedAt: iso(35),
      endedAt: iso(420),
      metadata: { overallVerdict: 'AC', testCount: 1, passedTests: 1 },
    });
    await submissionStore.recordTraceSpanAsync({
      submissionId: subId,
      traceId,
      service: 'judge-worker',
      spanName: 'queue.wait_check',
      startedAt: iso(420),
      endedAt: iso(445),
    });
    await submissionStore.recordTraceSpanAsync({
      submissionId: subId,
      traceId,
      service: 'checker',
      spanName: 'checker.hard_rules',
      startedAt: iso(445),
      endedAt: iso(460),
      metadata: { hardRuleCount: 1 },
    });
    await submissionStore.recordTraceSpanAsync({
      submissionId: subId,
      traceId,
      service: 'checker',
      spanName: 'checker.llm_call',
      startedAt: iso(460),
      endedAt: iso(980),
      metadata: {
        callOrdinal: 1,
        model: 'claude-haiku-4-5-20251001',
        inputTokens: 910,
        outputTokens: 145,
        estimatedCostUsd: 0.001635,
        callStatus: 'OK',
      },
    });
    await submissionStore.recordTraceSpanAsync({
      submissionId: subId,
      traceId,
      service: 'judge-worker',
      spanName: 'store.verdict',
      startedAt: iso(980),
      endedAt: iso(1005),
      metadata: { stage: 'CHECK', findingsCount: 2 },
    });

    await submissionStore.recordObservabilityLogAsync({
      ts: iso(420),
      level: 'info',
      service: 'judge-worker',
      traceId,
      submissionId: subId,
      labId,
      event: 'judge_completed',
      durationMs: 385,
      metadata: { verdict: 'AC' },
    });
    await submissionStore.recordObservabilityLogAsync({
      ts: iso(980),
      level: 'info',
      service: 'checker',
      traceId,
      submissionId: subId,
      labId,
      event: 'checker_completed',
      durationMs: 535,
      metadata: { model: 'claude-haiku-4-5-20251001', inputTokens: 910, outputTokens: 145 },
    });

    const obsService = app.get(ObservabilityService);
    const logs = await obsService.getSubmissionLogs({ submissionId: subId });
    const services = new Set(logs.map((l) => l.service));
    expect(services).toEqual(new Set(['gateway', 'judge-worker', 'checker']));
    expect(logs.every((l) => l.submissionId === subId && l.traceId === traceId)).toBe(true);

    const trace = await obsService.getSubmissionTrace(subId);
    expect(trace.submissionId).toBe(subId);
    expect(trace.traceId).toBe(traceId);
    expect(trace.totalDurationMs).toBeGreaterThan(0);
    expect(trace.spans.map((s) => s.spanName)).toEqual([
      'http.submit',
      'queue.wait_judge',
      'judge.sandbox',
      'queue.wait_check',
      'checker.hard_rules',
      'checker.llm_call',
      'store.verdict',
    ]);
    const llmSpan = trace.spans.find((s) => s.spanName === 'checker.llm_call')!;
    expect(llmSpan.metadata).toMatchObject({
      model: 'claude-haiku-4-5-20251001',
      inputTokens: 910,
      outputTokens: 145,
      estimatedCostUsd: 0.001635,
    });
  });

  it('strictly strips API keys, JWT secrets, student PII, sanitized_prompt, sourceCode, and rawResponse from logs and spans', async () => {
    const prevAnthropic = process.env.ANTHROPIC_API_KEY;
    const prevGemini = process.env.GEMINI_API_KEY;
    const prevJwt = process.env.JWT_SECRET;

    const fakeAnthropic = 'sk-ant-api03-CANARY-SECRET-DO-NOT-LOG-9999';
    const fakeGemini = 'AIzaSyCANARYGEMINIKEY1234567890ABCD';
    const fakeJwt = 'jwt-canary-secret-value-must-never-appear-12345';
    const studentPii = [
      'Nguyễn Nhật Duy',
      '23120244',
      'duy23120244@student.hcmus.edu.vn',
      'nhatduy_student',
    ];

    process.env.ANTHROPIC_API_KEY = fakeAnthropic;
    process.env.GEMINI_API_KEY = fakeGemini;
    process.env.JWT_SECRET = fakeJwt;

    try {
      const toxicMetadata: Record<string, unknown> = {
        sanitized_prompt: 'PROMPT_CANARY_WITH_STUDENT_CODE',
        sanitizedPrompt: 'PROMPT_CANARY_2',
        sourceCode: 'int main() { /* SECRET_CODE */ }',
        raw_response: '{"verdict":"violation","secret":"raw"}',
        rawResponse: '{"raw":"body"}',
        apiKey: fakeAnthropic,
        password: 'SuperSecretPassword123!',
        studentName: 'Nguyễn Nhật Duy',
        displayName: 'Nguyễn Nhật Duy',
        username: 'nhatduy_student',
        email: 'duy23120244@student.hcmus.edu.vn',
        code: 'int main() {}',
        safeMetric: 42,
        errorDetail: `Failed calling ${fakeAnthropic} / ${fakeGemini} with ${fakeJwt} for Nguyễn Nhật Duy (23120244, duy23120244@student.hcmus.edu.vn) postgres://leetkob:DbPass999@postgres:5432/leetkob`,
      };

      const cleaned = sanitizeObservabilityMetadata(toxicMetadata, studentPii);
      expect(cleaned.safeMetric).toBe(42);

      const entry = normalizeObservabilityLogEntry(
        {
          level: 'error',
          service: 'gateway',
          traceId: 'trace-privacy-1',
          submissionId: 'sub_privacy_1',
          event: `Failed for Nguyễn Nhật Duy (23120244) key=${fakeAnthropic}`,
          metadata: toxicMetadata,
        },
        studentPii,
      );
      const serialized = [
        JSON.stringify(cleaned),
        JSON.stringify(entry),
        formatStructuredLogJson(entry),
      ].join('\n');

      for (const forbidden of [
        fakeAnthropic,
        fakeGemini,
        fakeJwt,
        'DbPass999',
        'SuperSecretPassword123!',
        'Nguyễn Nhật Duy',
        '23120244',
        'duy23120244@student.hcmus.edu.vn',
        'nhatduy_student',
        'PROMPT_CANARY_WITH_STUDENT_CODE',
        'PROMPT_CANARY_2',
        'SECRET_CODE',
        'sanitized_prompt',
        'sanitizedPrompt',
        'sourceCode',
        'raw_response',
        'rawResponse',
      ]) {
        expect(serialized).not.toContain(forbidden);
      }
    } finally {
      if (prevAnthropic === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = prevAnthropic;
      if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevGemini;
      if (prevJwt === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = prevJwt;
    }
  });

  it('PostgresPersistence read-only log/trace queries never SELECT sanitized_prompt, raw_response, or submissions.code', async () => {
    const executedSql: string[] = [];
    const mockPool: PgPoolLike = {
      query: async <R extends Record<string, unknown> = Record<string, unknown>>(
        sql: string,
      ): Promise<PgQueryResult<R>> => {
        executedSql.push(sql);
        if (sql.includes('FROM observability_logs')) {
          return {
            rows: [
              {
                id: 'log_1',
                ts: '2026-12-15T10:00:00.000Z',
                level: 'info',
                service: 'checker',
                trace_id: 'tr_1',
                request_id: 'tr_1',
                submission_id: 'sub_pg_1',
                lab_id: 'lab_1',
                event: 'checker_completed',
                duration_ms: 120,
                metadata_json: {
                  model: 'claude-haiku-4-5-20251001',
                  sanitized_prompt: 'MUST_BE_STRIPPED_ON_READ',
                  email: 'leak@student.hcmus.edu.vn',
                },
              },
            ] as unknown as R[],
            rowCount: 1,
          };
        }
        return { rows: [] as R[], rowCount: 0 };
      },
      connect: jest.fn(),
      end: jest.fn(async () => undefined),
    };

    const pg = new PostgresPersistence(undefined, mockPool);
    const logs = await pg.getSubmissionLogs({ submissionId: 'sub_pg_1' });
    await pg.getSubmissionTrace('sub_pg_1');

    expect(executedSql).toHaveLength(2);
    for (const sql of executedSql) {
      expect(sql).not.toMatch(/sanitized_prompt|raw_response|submissions\.code|model_call_logs/i);
    }
    expect(JSON.stringify(logs)).not.toContain('MUST_BE_STRIPPED_ON_READ');
    expect(JSON.stringify(logs)).not.toContain('leak@student.hcmus.edu.vn');
    expect(logs[0].metadata.model).toBe('claude-haiku-4-5-20251001');
  });
});
