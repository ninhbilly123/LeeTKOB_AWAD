import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import request from 'supertest';
import {
  HttpMetricsTracker,
  recordHttpRequestMetric,
  resetHttpMetrics,
} from '../src/observability/http-metrics.tracker';
import { SloAlertService } from '../src/observability/slo-alert.service';
import { LATEST_MIGRATION_VERSION, listMigrationPairs } from '../src/persistence/migrations';
import { createTestApp } from './support/test-app';
import { submissionStore } from './support/submissions.fixtures';

describe('PA#5 Task D4: Dashboard Metrics (HTTP & Unsure), Read-Only OBSERVER RBAC, Logs/Traces APIs & SLO Alerts', () => {
  let app: INestApplication;
  let sloAlertService: SloAlertService;

  const LAB_ID = 'lab_018f2d5e-7a91-7f3c-b26a-98124d63e001';

  async function login(username: string, password: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .set('Content-Type', 'application/json')
      .send({ username, password })
      .expect(200);
    return res.body.accessToken as string;
  }

  beforeEach(async () => {
    resetHttpMetrics();
    app = await createTestApp();
    sloAlertService = app.get(SloAlertService);
    sloAlertService.resetStateForTesting();
    sloAlertService.setWebhookFetchForTesting(null);
  });

  afterEach(async () => {
    sloAlertService.setWebhookFetchForTesting(null);
    delete process.env.ALERT_WEBHOOK_URL;
    delete process.env.SLO_WINDOW_SEC;
    delete process.env.SLO_QUEUE_AGE_MAX_SEC;
    delete process.env.SLO_JUDGE_P95_MAX_MS;
    delete process.env.SLO_HTTP_5XX_MAX_PCT;
    delete process.env.SLO_HTTP_MIN_SAMPLES;
    delete process.env.SLO_LLM_BUDGET_WARN_PCT;
    delete process.env.SLO_UNSURE_MAX_PCT;
    delete process.env.SLO_UNSURE_MIN_FINDINGS;
    await app.close();
  });

  it('defines migration 0007_add_observer_role expanding users.role CHECK constraint with lock_timeout and clean rollback', () => {
    const pairs = listMigrationPairs();
    const latest = pairs.find((p) => p.version === LATEST_MIGRATION_VERSION);
    expect(latest).toBeDefined();
    expect(latest!.version).toBe('0007_add_observer_role');

    const upSql = readFileSync(latest!.upPath, 'utf8');
    const downSql = readFileSync(latest!.downPath, 'utf8');

    expect(upSql).toContain("SET lock_timeout = '2s'");
    expect(upSql).toContain('DROP CONSTRAINT IF EXISTS users_role_check');
    expect(upSql).toContain("CHECK (role IN ('STUDENT', 'TA', 'ADMIN', 'OBSERVER'))");
    expect(downSql).toContain("SET lock_timeout = '2s'");
    expect(downSql).toContain("DELETE FROM users WHERE role = 'OBSERVER'");
    expect(downSql).toContain("CHECK (role IN ('STUDENT', 'TA', 'ADMIN'))");
  });

  it('enforces strict read-only OBSERVER RBAC: 200 on observability GETs and 403 RFC 9457 on every write or non-observability route', async () => {
    const observerToken = await login('observer', 'observer123');
    const taToken = await login('ta1', 'ta123');
    const studentToken = await login('student1', 'student123');

    // OBSERVER profile works
    const me = await request(app.getHttpServer())
      .get('/auth/me')
      .set('Authorization', `Bearer ${observerToken}`)
      .expect(200);
    expect(me.body.role).toBe('OBSERVER');
    expect(me.body.classIds).toEqual([]);

    // OBSERVER reads ALL 5 observability endpoints (baseline + /v1 alias)
    for (const path of [
      '/admin/observability',
      '/v1/admin/observability',
      '/admin/logs',
      '/v1/admin/logs',
      '/admin/traces/sub_nonexistent',
      '/v1/admin/traces/sub_nonexistent',
      '/admin/alerts',
      '/v1/admin/alerts',
    ]) {
      await request(app.getHttpServer())
        .get(path)
        .set('Authorization', `Bearer ${observerToken}`)
        .expect(200);
    }

    const promRes = await request(app.getHttpServer())
      .get('/admin/metrics')
      .set('Authorization', `Bearer ${observerToken}`)
      .expect(200);
    expect(promRes.headers['content-type']).toContain('text/plain');
    expect(promRes.text).toContain('leetkob_http_requests_total');

    // OBSERVER is STRICTLY 403 Forbidden on POST /admin/alerts/evaluate & every class/lab/user/submission route
    const forbiddenChecks: Array<{
      method: 'get' | 'post' | 'patch';
      path: string;
      body?: Record<string, unknown>;
    }> = [
      { method: 'post', path: '/admin/alerts/evaluate' },
      { method: 'post', path: '/v1/admin/alerts/evaluate' },
      { method: 'get', path: '/users' },
      { method: 'get', path: '/classes' },
      {
        method: 'post',
        path: '/classes',
        body: { code: 'OBS-101', name: 'Blocked', term: 'HK1', taIds: ['usr_ta_01'] },
      },
      { method: 'post', path: '/classes/join', body: { inviteCode: 'LK-24CLC1' } },
      {
        method: 'post',
        path: '/classes/class_cs101/enrollments',
        body: { identifiers: ['student1'] },
      },
      { method: 'get', path: '/classes/class_cs101/labs' },
      { method: 'post', path: '/classes/class_cs101/labs', body: { title: 'Blocked' } },
      { method: 'get', path: '/labs' },
      { method: 'post', path: '/labs', body: { title: 'Blocked' } },
      { method: 'get', path: `/labs/${LAB_ID}` },
      { method: 'get', path: `/labs/${LAB_ID}/constraints/revisions` },
      { method: 'patch', path: `/labs/${LAB_ID}/constraints`, body: { constraints: [] } },
      { method: 'get', path: `/labs/${LAB_ID}/submissions` },
      {
        method: 'post',
        path: `/labs/${LAB_ID}/submissions`,
        body: { code: 'int main(){return 0;}' },
      },
      { method: 'get', path: `/labs/${LAB_ID}/review-queue` },
      { method: 'post', path: `/labs/${LAB_ID}/publish` },
      { method: 'get', path: `/labs/${LAB_ID}/appeals` },
      { method: 'get', path: '/submissions/sub_any' },
      { method: 'get', path: '/submissions/sub_any/source' },
      { method: 'get', path: '/submissions/sub_any/events' },
    ];

    for (const check of forbiddenChecks) {
      const agent = request(app.getHttpServer());
      let req = agent[check.method](check.path).set('Authorization', `Bearer ${observerToken}`);
      if (check.body) {
        req = req.set('Content-Type', 'application/json').send(check.body);
      }
      const res = await req.expect(403);
      expect(res.headers['content-type']).toContain('application/problem+json');
      expect(res.body.type).toBe('https://leetkob.edu.vn/errors/forbidden');
      expect(res.body.status).toBe(403);
    }

    // TA and STUDENT remain 403 Forbidden on all new observability endpoints
    for (const token of [taToken, studentToken]) {
      await request(app.getHttpServer())
        .get('/admin/logs')
        .set('Authorization', `Bearer ${token}`)
        .expect(403);
      await request(app.getHttpServer())
        .get('/admin/traces/sub_any')
        .set('Authorization', `Bearer ${token}`)
        .expect(403);
      await request(app.getHttpServer())
        .get('/admin/alerts')
        .set('Authorization', `Bearer ${token}`)
        .expect(403);
      await request(app.getHttpServer())
        .post('/admin/alerts/evaluate')
        .set('Authorization', `Bearer ${token}`)
        .expect(403);
    }

    // Invalid limit query validation returns 400 RFC 9457
    for (const badPath of [
      '/admin/logs?limit=0',
      '/admin/logs?limit=501',
      '/admin/logs?limit=abc',
      '/admin/alerts?limit=-5',
    ]) {
      const bad = await request(app.getHttpServer())
        .get(badPath)
        .set('Authorization', `Bearer ${observerToken}`)
        .expect(400);
      expect(bad.headers['content-type']).toContain('application/problem+json');
      expect(bad.body.type).toBe('https://leetkob.edu.vn/errors/bad-request');
    }
  });

  it('tracks sliding-window HTTP request/error rates (1m/5m/15m) and % unsure breakdown in both JSON and Prometheus', async () => {
    // Unit-check sliding window expiration on HttpMetricsTracker directly
    const tracker = new HttpMetricsTracker();
    const baseMs = Date.parse('2026-12-16T12:00:00.000Z');
    tracker.record(200, 15, baseMs - 10 * 60_000); // 10m ago (in 15m, outside 5m & 1m)
    tracker.record(404, 25, baseMs - 3 * 60_000); // 3m ago (in 5m & 15m, outside 1m)
    tracker.record(500, 80, baseMs - 10_000); // 10s ago (in 1m, 5m, 15m)
    tracker.record(200, 10, baseMs - 5_000); // 5s ago (in 1m, 5m, 15m)

    const winSnap = tracker.snapshot(baseMs);
    expect(winSnap.window1m.requestCount).toBe(2);
    expect(winSnap.window1m.status5xx).toBe(1);
    expect(winSnap.window1m.error5xxRatePct).toBe(50);
    expect(winSnap.window5m.requestCount).toBe(3);
    expect(winSnap.window5m.status4xx).toBe(1);
    expect(winSnap.window5m.status5xx).toBe(1);
    expect(winSnap.window15m.requestCount).toBe(4);
    expect(winSnap.total.requestCount).toBe(4);

    // Seed HTTP traffic + checker findings with unsure reasons in live Nest app
    const observerToken = await login('observer', 'observer123');
    const studentToken = await login('student1', 'student123');

    // Trigger a 404 and record a 500 sample
    await request(app.getHttpServer())
      .get('/labs/lab_does_not_exist')
      .set('Authorization', `Bearer ${studentToken}`)
      .expect(404);
    recordHttpRequestMetric(500, 120);

    // Create 1 submission and record 4 findings: 1 pass, 1 violation, 2 unsure (TIMEOUT + COST_CAP_EXCEEDED)
    const subRes = await request(app.getHttpServer())
      .post(`/labs/${LAB_ID}/submissions`)
      .set('Authorization', `Bearer ${studentToken}`)
      .set('Content-Type', 'application/json')
      .set('Idempotency-Key', randomUUID())
      .send({ code: '#include <iostream>\nint main(){ std::cout << 1; return 0; }\n' })
      .expect(201);
    const submissionId = (subRes.body.id ?? subRes.body.submissionId) as string;

    await submissionStore.recordJudgeResultAsync({
      submissionId,
      overallVerdict: 'AC',
      compileOutput: null,
      testResults: [{ ordinal: 1, verdict: 'AC', timeMs: 12, memoryKb: 2048 }],
      maxTimeMs: 12,
      maxMemoryKb: 2048,
      judgedAt: new Date().toISOString(),
    });

    await submissionStore.recordCheckerResultAsync({
      submissionId,
      labId: LAB_ID,
      model: 'claude-haiku-4-5-20251001',
      promptVersion: 'v1',
      checkedAt: new Date().toISOString(),
      findings: [
        {
          constraintCode: 'C1',
          source: 'HARD_RULE',
          verdict: 'pass',
          unsureReason: null,
          evidence: [],
          reason: 'Clean AST.',
        },
        {
          constraintCode: 'C2',
          source: 'LLM',
          verdict: 'violation',
          unsureReason: null,
          evidence: [{ line: 2, text: 'std::cout << 1;' }],
          reason: 'Violation sample.',
        },
        {
          constraintCode: 'C3',
          source: 'LLM',
          verdict: 'unsure',
          unsureReason: 'TIMEOUT',
          evidence: [],
          reason: 'Checker timed out.',
        },
        {
          constraintCode: 'C4',
          source: 'LLM',
          verdict: 'unsure',
          unsureReason: 'COST_CAP_EXCEEDED',
          evidence: [],
          reason: 'Per-lab cap exceeded.',
        },
      ],
      callLogs: [],
    });

    const obsRes = await request(app.getHttpServer())
      .get('/admin/observability')
      .set('Authorization', `Bearer ${observerToken}`)
      .expect(200);

    expect(obsRes.body.http.window1m.requestCount).toBeGreaterThanOrEqual(4);
    expect(obsRes.body.http.window5m.status4xx).toBeGreaterThanOrEqual(1);
    expect(obsRes.body.http.window5m.status5xx).toBeGreaterThanOrEqual(1);
    expect(obsRes.body.http.total.requestCount).toBeGreaterThanOrEqual(4);

    expect(obsRes.body.unsure).toEqual({
      totalFindings: 4,
      unsureCount: 2,
      unsureRatePct: 50,
      byReason: {
        MODEL_UNSURE: 0,
        SCHEMA_INVALID: 0,
        EVIDENCE_MISMATCH: 0,
        TIMEOUT: 1,
        COST_CAP_EXCEEDED: 1,
        MODEL_OFF: 0,
        PROVIDER_ERROR: 0,
      },
    });

    const promRes = await request(app.getHttpServer())
      .get('/admin/metrics')
      .set('Authorization', `Bearer ${observerToken}`)
      .expect(200);

    expect(promRes.text).toContain('leetkob_http_requests_total ');
    expect(promRes.text).toContain('leetkob_http_errors_total{class="4xx"} ');
    expect(promRes.text).toContain('leetkob_http_errors_total{class="5xx"} ');
    expect(promRes.text).toContain('leetkob_http_error_rate_pct{window="5m",class="5xx"} ');
    expect(promRes.text).toContain('leetkob_http_latency_ms{window="5m",stat="p95"} ');
    expect(promRes.text).toContain('leetkob_checker_findings_total 4');
    expect(promRes.text).toContain('leetkob_checker_unsure_total 2');
    expect(promRes.text).toContain('leetkob_checker_unsure_rate_pct 50');
    expect(promRes.text).toContain('leetkob_checker_unsure_by_reason_total{reason="TIMEOUT"} 1');
    expect(promRes.text).toContain(
      'leetkob_checker_unsure_by_reason_total{reason="COST_CAP_EXCEEDED"} 1',
    );
  });

  it('serves metadata-only GET /admin/logs and 7-span GET /admin/traces/:submissionId for OBSERVER without leaking secrets or PII', async () => {
    const observerToken = await login('observer', 'observer123');
    const studentToken = await login('student1', 'student123');
    const traceId = `trc_${randomUUID()}`;

    const subRes = await request(app.getHttpServer())
      .post(`/labs/${LAB_ID}/submissions`)
      .set('Authorization', `Bearer ${studentToken}`)
      .set('Content-Type', 'application/json')
      .set('X-Request-Id', traceId)
      .set('Idempotency-Key', randomUUID())
      .send({ code: '#include <iostream>\nint main(){ return 0; }\n' })
      .expect(201);
    const submissionId = (subRes.body.id ?? subRes.body.submissionId) as string;

    const t0 = Date.now();
    await submissionStore.recordObservabilityLogAsync({
      ts: new Date(t0 + 20).toISOString(),
      level: 'info',
      service: 'judge-worker',
      traceId,
      requestId: traceId,
      submissionId,
      labId: LAB_ID,
      event: 'judge_completed',
      durationMs: 210,
      metadata: {
        overallVerdict: 'AC',
        sanitizedPrompt: 'MUST_BE_STRIPPED_PROMPT',
        apiKey: 'sk-ant-api03-SECRETLEAK1234567890',
        studentEmail: 'student1@leetkob.edu.vn',
      },
    });
    await submissionStore.recordObservabilityLogAsync({
      ts: new Date(t0 + 350).toISOString(),
      level: 'info',
      service: 'checker',
      traceId,
      requestId: traceId,
      submissionId,
      labId: LAB_ID,
      event: 'checker_llm_completed',
      durationMs: 920,
      metadata: {
        model: 'claude-haiku-4-5-20251001',
        inputTokens: 1120,
        outputTokens: 140,
        estimatedCostUsd: 0.00182,
      },
    });

    const spanSpecs = [
      { service: 'judge-worker', spanName: 'queue.wait_judge', off: 20, dur: 45 },
      { service: 'judge-worker', spanName: 'judge.sandbox', off: 65, dur: 210 },
      { service: 'judge-worker', spanName: 'queue.wait_check', off: 275, dur: 35 },
      { service: 'checker', spanName: 'checker.hard_rules', off: 310, dur: 18 },
      {
        service: 'checker',
        spanName: 'checker.llm_call',
        off: 328,
        dur: 920,
        metadata: {
          model: 'claude-haiku-4-5-20251001',
          inputTokens: 1120,
          outputTokens: 140,
          estimatedCostUsd: 0.00182,
          callStatus: 'OK',
          sanitizedPrompt: 'NEVER_EXPOSE_PROMPT',
        },
      },
      { service: 'judge-worker', spanName: 'store.verdict', off: 1248, dur: 14 },
    ] as const;

    for (const sp of spanSpecs) {
      await submissionStore.recordTraceSpanAsync({
        submissionId,
        traceId,
        service: sp.service,
        spanName: sp.spanName,
        status: 'OK',
        startedAt: new Date(t0 + sp.off).toISOString(),
        endedAt: new Date(t0 + sp.off + sp.dur).toISOString(),
        durationMs: sp.dur,
        metadata: 'metadata' in sp ? { ...sp.metadata } : {},
      });
    }

    const logsRes = await request(app.getHttpServer())
      .get(`/admin/logs?submissionId=${encodeURIComponent(submissionId)}`)
      .set('Authorization', `Bearer ${observerToken}`)
      .expect(200);

    const services = new Set(
      (logsRes.body.items as Array<{ service: string }>).map((i) => i.service),
    );
    expect(services.has('gateway')).toBe(true);
    expect(services.has('judge-worker')).toBe(true);
    expect(services.has('checker')).toBe(true);

    const logsRaw = JSON.stringify(logsRes.body);
    expect(logsRaw).not.toContain('MUST_BE_STRIPPED_PROMPT');
    expect(logsRaw).not.toContain('sk-ant-api03-SECRETLEAK');
    expect(logsRaw).not.toContain('student1@leetkob.edu.vn');

    const traceRes = await request(app.getHttpServer())
      .get(`/admin/traces/${encodeURIComponent(submissionId)}`)
      .set('Authorization', `Bearer ${observerToken}`)
      .expect(200);

    expect(traceRes.body.submissionId).toBe(submissionId);
    expect(traceRes.body.traceId).toBe(traceId);
    const spanNames = (traceRes.body.spans as Array<{ spanName: string }>).map((s) => s.spanName);
    expect(spanNames).toEqual([
      'http.submit',
      'queue.wait_judge',
      'judge.sandbox',
      'queue.wait_check',
      'checker.hard_rules',
      'checker.llm_call',
      'store.verdict',
    ]);
    const llmSpan = (
      traceRes.body.spans as Array<{ spanName: string; metadata: Record<string, unknown> }>
    ).find((s) => s.spanName === 'checker.llm_call');
    expect(llmSpan?.metadata.model).toBe('claude-haiku-4-5-20251001');
    expect(llmSpan?.metadata.inputTokens).toBe(1120);
    expect(llmSpan?.metadata.outputTokens).toBe(140);
    expect(llmSpan?.metadata.estimatedCostUsd).toBe(0.00182);
    expect(JSON.stringify(traceRes.body)).not.toContain('NEVER_EXPOSE_PROMPT');
  });

  it('evaluates SLO breaches, transitions FIRING -> RESOLVED without duplicates, dispatches webhook, and writes exact matching log timestamps', async () => {
    process.env.SLO_QUEUE_AGE_MAX_SEC = '10';
    process.env.ALERT_WEBHOOK_URL = 'https://hooks.example.test/secret-webhook-token-999';

    const webhookCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    sloAlertService.setWebhookFetchForTesting(async (url, init) => {
      webhookCalls.push({ url, body: JSON.parse(init.body) as Record<string, unknown> });
      return { ok: true, status: 204 };
    });

    const adminToken = await login('admin', 'admin123');
    const observerToken = await login('observer', 'observer123');
    const studentToken = await login('student1', 'student123');

    // Enqueue a submission and backdate its pending job by 120 seconds to breach SLO_QUEUE_AGE_MAX_SEC=10
    const subRes = await request(app.getHttpServer())
      .post(`/labs/${LAB_ID}/submissions`)
      .set('Authorization', `Bearer ${studentToken}`)
      .set('Content-Type', 'application/json')
      .set('Idempotency-Key', randomUUID())
      .send({ code: 'int main(){return 0;}' })
      .expect(201);
    const submissionId = (subRes.body.id ?? subRes.body.submissionId) as string;

    const jobs = submissionStore.getAllJobs();
    expect(jobs.length).toBeGreaterThanOrEqual(1);
    jobs[0].createdAt = new Date(Date.now() - 120_000).toISOString();

    // Trigger evaluation #1 as ADMIN -> fires queue_oldest_pending_age
    const eval1 = await request(app.getHttpServer())
      .post('/admin/alerts/evaluate')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    expect(eval1.body.webhookConfigured).toBe(true);
    const queueSlo = (eval1.body.slos as Array<{ key: string; status: string }>).find(
      (s) => s.key === 'queue_oldest_pending_age',
    );
    expect(queueSlo?.status).toBe('BREACHING');
    expect(eval1.body.history).toHaveLength(1);
    expect(eval1.body.history[0].sloKey).toBe('queue_oldest_pending_age');
    expect(eval1.body.history[0].state).toBe('FIRING');
    expect(eval1.body.history[0].webhookDelivered).toBe(true);
    expect(webhookCalls).toHaveLength(1);
    expect(webhookCalls[0].body.state).toBe('FIRING');
    expect(webhookCalls[0].body.sloKey).toBe('queue_oldest_pending_age');

    const firingTimestamp = eval1.body.history[0].triggeredAt as string;

    // Verify matching structured log line with identical timestamp & zero webhook URL leakage
    const logsAfterFire = await request(app.getHttpServer())
      .get('/admin/logs?limit=50')
      .set('Authorization', `Bearer ${observerToken}`)
      .expect(200);
    const firingLog = (
      logsAfterFire.body.items as Array<{
        event: string;
        ts: string;
        metadata: Record<string, unknown>;
      }>
    ).find((entry) => entry.event === 'slo_alert_firing');
    expect(firingLog).toBeDefined();
    expect(firingLog!.ts).toBe(firingTimestamp);
    expect(JSON.stringify(logsAfterFire.body)).not.toContain('secret-webhook-token-999');

    // Trigger evaluation #2 while still breaching -> NO duplicate FIRING event
    const eval2 = await request(app.getHttpServer())
      .post('/admin/alerts/evaluate')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(eval2.body.history).toHaveLength(1);
    expect(webhookCalls).toHaveLength(1);

    // Resolve the job (record judge completion) and simulate webhook network error (must fail-open!)
    await submissionStore.recordJudgeResultAsync({
      submissionId,
      overallVerdict: 'WA',
      compileOutput: null,
      testResults: [{ ordinal: 1, verdict: 'WA', timeMs: 10, memoryKb: 2048 }],
      maxTimeMs: 10,
      maxMemoryKb: 2048,
      judgedAt: new Date().toISOString(),
    });
    jobs[0].status = 'DONE';

    sloAlertService.setWebhookFetchForTesting(async () => {
      throw new Error('ECONNREFUSED');
    });

    const eval3 = await request(app.getHttpServer())
      .post('/admin/alerts/evaluate')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    const queueSloAfter = (eval3.body.slos as Array<{ key: string; status: string }>).find(
      (s) => s.key === 'queue_oldest_pending_age',
    );
    expect(queueSloAfter?.status).toBe('OK');
    expect(eval3.body.history).toHaveLength(2);
    expect(eval3.body.history[0].state).toBe('RESOLVED');
    expect(eval3.body.history[0].webhookDelivered).toBe(false);

    // OBSERVER reads persisted alert history via GET /admin/alerts
    const alertsGet = await request(app.getHttpServer())
      .get('/admin/alerts')
      .set('Authorization', `Bearer ${observerToken}`)
      .expect(200);
    expect(alertsGet.body.history).toHaveLength(2);
    expect(alertsGet.body.history[0].state).toBe('RESOLVED');
    expect(alertsGet.body.history[1].state).toBe('FIRING');
  });

  it('evaluates judge_latency_p95 over a rolling 15m window so historical bursts auto-resolve (Post-mortem Follow-up #6)', async () => {
    process.env.SLO_WINDOW_SEC = '900';
    process.env.SLO_JUDGE_P95_MAX_MS = '60000';

    const adminToken = await login('admin', 'admin123');
    const observerToken = await login('observer', 'observer123');
    const studentToken = await login('student1', 'student123');

    const nowMs = Date.now();

    // 1. Seed a historical slow submission (120s e2e) judged 30 minutes ago — outside the 15m window.
    const oldSubRes = await request(app.getHttpServer())
      .post(`/labs/${LAB_ID}/submissions`)
      .set('Authorization', `Bearer ${studentToken}`)
      .set('Content-Type', 'application/json')
      .set('Idempotency-Key', randomUUID())
      .send({ code: 'int main(){return 0;}' })
      .expect(201);
    const oldSubId = (oldSubRes.body.id ?? oldSubRes.body.submissionId) as string;
    const oldSubmittedIso = new Date(nowMs - 32 * 60_000).toISOString();
    const oldJudgedIso = new Date(nowMs - 30 * 60_000).toISOString();

    await submissionStore.recordJudgeResultAsync({
      submissionId: oldSubId,
      overallVerdict: 'WA',
      compileOutput: null,
      testResults: [{ ordinal: 1, verdict: 'WA', timeMs: 12, memoryKb: 2048 }],
      maxTimeMs: 12,
      maxMemoryKb: 2048,
      judgedAt: oldJudgedIso,
    });
    const oldSub = submissionStore.getSubmission(oldSubId);
    expect(oldSub).toBeDefined();
    oldSub!.submittedAt = oldSubmittedIso;

    // Lifetime p95 is 120,000 ms, yet rolling 15m window has 0 judged submissions -> judge_latency_p95 stays OK!
    const snapOld = await request(app.getHttpServer())
      .get('/admin/observability')
      .set('Authorization', `Bearer ${observerToken}`)
      .expect(200);
    expect(snapOld.body.grading.endToEndP95Ms).toBeGreaterThanOrEqual(120_000);
    expect(snapOld.body.recentWindow.windowSec).toBe(900);
    expect(snapOld.body.recentWindow.judgedCount).toBe(0);
    expect(snapOld.body.recentWindow.endToEndP95Ms).toBeNull();

    const evalOld = await request(app.getHttpServer())
      .post('/admin/alerts/evaluate')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    const judgeSloOld = (evalOld.body.slos as Array<{ key: string; status: string }>).find(
      (s) => s.key === 'judge_latency_p95',
    );
    expect(judgeSloOld?.status).toBe('OK');
    expect(evalOld.body.history).toHaveLength(0);

    // 2. Seed a recent slow submission (90s e2e) judged 30s ago -> breaches 15m judge_latency_p95!
    const recentSubRes = await request(app.getHttpServer())
      .post(`/labs/${LAB_ID}/submissions`)
      .set('Authorization', `Bearer ${studentToken}`)
      .set('Content-Type', 'application/json')
      .set('Idempotency-Key', randomUUID())
      .send({ code: 'int main(){return 0;}' })
      .expect(201);
    const recentSubId = (recentSubRes.body.id ?? recentSubRes.body.submissionId) as string;
    const recentSubmittedIso = new Date(nowMs - 120_000).toISOString();
    const recentJudgedIso = new Date(nowMs - 30_000).toISOString();

    await submissionStore.recordJudgeResultAsync({
      submissionId: recentSubId,
      overallVerdict: 'WA',
      compileOutput: null,
      testResults: [{ ordinal: 1, verdict: 'WA', timeMs: 12, memoryKb: 2048 }],
      maxTimeMs: 12,
      maxMemoryKb: 2048,
      judgedAt: recentJudgedIso,
    });
    const recentSub = submissionStore.getSubmission(recentSubId);
    expect(recentSub).toBeDefined();
    recentSub!.submittedAt = recentSubmittedIso;

    const evalBreach = await request(app.getHttpServer())
      .post('/admin/alerts/evaluate')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    const judgeSloBreach = (
      evalBreach.body.slos as Array<{ key: string; status: string; measured: number | null }>
    ).find((s) => s.key === 'judge_latency_p95');
    expect(judgeSloBreach?.status).toBe('BREACHING');
    expect(judgeSloBreach?.measured).toBeGreaterThanOrEqual(90_000);
    expect(evalBreach.body.history).toHaveLength(1);
    expect(evalBreach.body.history[0].sloKey).toBe('judge_latency_p95');
    expect(evalBreach.body.history[0].state).toBe('FIRING');

    const promDuringBreach = await request(app.getHttpServer())
      .get('/admin/metrics')
      .set('Authorization', `Bearer ${observerToken}`)
      .expect(200);
    expect(promDuringBreach.text).toContain(
      'leetkob_grading_end_to_end_recent_p95_ms{window="900s"} 90000',
    );

    // 3. Age the recent submission past the 15m rolling window -> judge_latency_p95 auto-resolves!
    recentSub!.submittedAt = new Date(nowMs - 22 * 60_000).toISOString();
    recentSub!.judgedAt = new Date(nowMs - 20 * 60_000).toISOString();

    const evalResolved = await request(app.getHttpServer())
      .post('/admin/alerts/evaluate')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    const judgeSloResolved = (
      evalResolved.body.slos as Array<{ key: string; status: string }>
    ).find((s) => s.key === 'judge_latency_p95');
    expect(judgeSloResolved?.status).toBe('OK');
    expect(evalResolved.body.history).toHaveLength(2);
    expect(evalResolved.body.history[0].sloKey).toBe('judge_latency_p95');
    expect(evalResolved.body.history[0].state).toBe('RESOLVED');
  });

  it('triggers and auto-resolves the 5th SLO unsure_rate on COST_CAP_EXCEEDED spikes with matching log timestamps (Post-mortem Follow-up #6)', async () => {
    process.env.SLO_WINDOW_SEC = '900';
    process.env.SLO_UNSURE_MAX_PCT = '20';
    process.env.SLO_UNSURE_MIN_FINDINGS = '10';

    const adminToken = await login('admin', 'admin123');
    const observerToken = await login('observer', 'observer123');
    const studentToken = await login('student1', 'student123');

    const subRes = await request(app.getHttpServer())
      .post(`/labs/${LAB_ID}/submissions`)
      .set('Authorization', `Bearer ${studentToken}`)
      .set('Content-Type', 'application/json')
      .set('Idempotency-Key', randomUUID())
      .send({ code: '#include <iostream>\nint main(){ std::cout << 1; return 0; }\n' })
      .expect(201);
    const submissionId = (subRes.body.id ?? subRes.body.submissionId) as string;

    const nowIso = new Date().toISOString();
    await submissionStore.recordJudgeResultAsync({
      submissionId,
      overallVerdict: 'AC',
      compileOutput: null,
      testResults: [{ ordinal: 1, verdict: 'AC', timeMs: 10, memoryKb: 2048 }],
      maxTimeMs: 10,
      maxMemoryKb: 2048,
      judgedAt: nowIso,
    });

    const makeFinding = (
      idx: number,
      verdict: 'pass' | 'unsure',
      unsureReason: 'COST_CAP_EXCEEDED' | null = null,
    ) => ({
      constraintCode: `C${idx}`,
      source: 'LLM' as const,
      verdict,
      unsureReason,
      evidence: [],
      reason: unsureReason ? 'Lab cap reached.' : 'Looks good.',
    });

    // 1. Only 5 findings (< minFindings=10) -> even at 100% unsure, unsure_rate stays OK (no false alarm)
    await submissionStore.recordCheckerResultAsync({
      submissionId,
      labId: LAB_ID,
      model: null,
      promptVersion: null,
      checkedAt: nowIso,
      findings: Array.from({ length: 5 }, (_, i) =>
        makeFinding(i + 1, 'unsure', 'COST_CAP_EXCEEDED'),
      ),
      callLogs: [],
    });

    const evalSmall = await request(app.getHttpServer())
      .post('/admin/alerts/evaluate')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(evalSmall.body.slos).toHaveLength(5);
    const unsureSmall = (evalSmall.body.slos as Array<{ key: string; status: string }>).find(
      (s) => s.key === 'unsure_rate',
    );
    expect(unsureSmall?.status).toBe('OK');

    // 2. 10 findings with 5 COST_CAP_EXCEEDED (50% >= 20%) -> fires unsure_rate SLO!
    await submissionStore.recordCheckerResultAsync({
      submissionId,
      labId: LAB_ID,
      model: null,
      promptVersion: null,
      checkedAt: nowIso,
      findings: [
        ...Array.from({ length: 5 }, (_, i) => makeFinding(i + 1, 'unsure', 'COST_CAP_EXCEEDED')),
        ...Array.from({ length: 5 }, (_, i) => makeFinding(i + 6, 'pass', null)),
      ],
      callLogs: [],
    });

    const evalFire = await request(app.getHttpServer())
      .post('/admin/alerts/evaluate')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    const unsureFire = (
      evalFire.body.slos as Array<{
        key: string;
        status: string;
        measured: number;
        summary: string;
      }>
    ).find((s) => s.key === 'unsure_rate');
    expect(unsureFire?.status).toBe('BREACHING');
    expect(unsureFire?.measured).toBe(50);
    expect(unsureFire?.summary).toContain('5 COST_CAP_EXCEEDED');
    expect(evalFire.body.history).toHaveLength(1);
    expect(evalFire.body.history[0].sloKey).toBe('unsure_rate');
    expect(evalFire.body.history[0].state).toBe('FIRING');

    const fireTs = evalFire.body.history[0].triggeredAt as string;
    const logsRes = await request(app.getHttpServer())
      .get('/admin/logs?limit=50')
      .set('Authorization', `Bearer ${observerToken}`)
      .expect(200);
    const matchLog = (logsRes.body.items as Array<{ event: string; ts: string }>).find(
      (item) => item.event === 'slo_alert_firing' && item.ts === fireTs,
    );
    expect(matchLog).toBeDefined();

    const promRes = await request(app.getHttpServer())
      .get('/admin/metrics')
      .set('Authorization', `Bearer ${observerToken}`)
      .expect(200);
    expect(promRes.text).toContain('leetkob_checker_recent_unsure_rate_pct{window="900s"} 50');
    expect(promRes.text).toContain(
      'leetkob_checker_recent_cost_cap_exceeded_total{window="900s"} 5',
    );

    // 3. Recovery: 30 findings with 5 unsure (16.67% < 20%) -> resolves unsure_rate SLO!
    await submissionStore.recordCheckerResultAsync({
      submissionId,
      labId: LAB_ID,
      model: 'claude-haiku-4-5-20251001',
      promptVersion: 'v1',
      checkedAt: new Date().toISOString(),
      findings: [
        ...Array.from({ length: 5 }, (_, i) => makeFinding(i + 1, 'unsure', 'COST_CAP_EXCEEDED')),
        ...Array.from({ length: 25 }, (_, i) => makeFinding(i + 6, 'pass', null)),
      ],
      callLogs: [],
    });

    const evalRecover = await request(app.getHttpServer())
      .post('/admin/alerts/evaluate')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    const unsureRecover = (evalRecover.body.slos as Array<{ key: string; status: string }>).find(
      (s) => s.key === 'unsure_rate',
    );
    expect(unsureRecover?.status).toBe('OK');
    expect(evalRecover.body.history).toHaveLength(2);
    expect(evalRecover.body.history[0].sloKey).toBe('unsure_rate');
    expect(evalRecover.body.history[0].state).toBe('RESOLVED');
  });
});
