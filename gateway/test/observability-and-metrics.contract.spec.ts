import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createTestApp } from './support/test-app';
import { submissionStore } from './support/submissions.fixtures';

describe('I4 / E3 / I1 Observability, Trace ID & Prometheus Metrics Contract Suite', () => {
  let app: INestApplication;

  async function loginAs(username: string, password: string): Promise<string> {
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
    await app.close();
  });

  it('attaches X-Request-Id to every response (auto-generated or echoed) and enforces ADMIN-only RBAC on /admin/observability and /admin/metrics', async () => {
    const adminToken = await loginAs('admin', 'admin123');
    const ta1Token = await loginAs('ta1', 'ta123');
    const student1Token = await loginAs('student1', 'student123');

    // Echo custom X-Request-Id on normal 200 requests
    const healthRes = await request(app.getHttpServer())
      .get('/health')
      .set('X-Request-Id', 'trace-custom-123')
      .expect(200);
    expect(healthRes.headers['x-request-id']).toBe('trace-custom-123');

    // Auto-generate X-Request-Id when omitted
    const autoIdRes = await request(app.getHttpServer()).get('/health').expect(200);
    expect(autoIdRes.headers['x-request-id']).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );

    // 401 unauthenticated
    for (const path of ['/admin/observability', '/v1/admin/observability', '/admin/metrics']) {
      const unauth = await request(app.getHttpServer()).get(path).expect(401);
      expect(unauth.headers['content-type']).toMatch(/application\/problem\+json/);
      expect(unauth.headers['x-request-id']).toBeDefined();
    }

    // 403 for TA and STUDENT
    for (const deniedToken of [ta1Token, student1Token]) {
      for (const path of ['/admin/observability', '/admin/metrics']) {
        const res = await request(app.getHttpServer())
          .get(path)
          .set('Authorization', `Bearer ${deniedToken}`)
          .expect(403);
        expect(res.headers['content-type']).toMatch(/application\/problem\+json/);
        expect(res.body.type).toBe('https://leetkob.edu.vn/errors/forbidden');
      }
    }

    // 200 ADMIN on both /admin/observability and /v1/admin/observability
    for (const path of ['/admin/observability', '/v1/admin/observability']) {
      const okRes = await request(app.getHttpServer())
        .get(path)
        .set('Authorization', `Bearer ${adminToken}`)
        .expect(200);
      expect(okRes.body.usage.budget).toMatchObject({
        maxCallsPerLab: 200,
        maxCostUsdPerLab: 2.0,
        maxCostUsdTotal: 100.0,
      });
    }
  });

  it('aggregates all 5 I4 dimensions accurately (queue depth, grading latency, LLM latency, token/USD usage, TA rejection rate) and exports valid Prometheus metrics', async () => {
    const adminToken = await loginAs('admin', 'admin123');
    const ta1Token = await loginAs('ta1', 'ta123');
    const student1Token = await loginAs('student1', 'student123');
    const student2Token = await loginAs('student2', 'student123');

    const labRes = await request(app.getHttpServer())
      .post('/classes/class_cs101/labs')
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({
        classId: 'class_cs101',
        title: 'Observability Test Lab',
        statement: '# Merge Sort',
        deadline: '2099-12-31T23:59:59.000Z',
        testCases: [{ id: 'tc1', input: '1\n', expectedOutput: '1\n', isHidden: false }],
        constraints: [{ id: 'C2', text: 'Implement merge sort yourself.', deduction: 4 }],
      })
      .expect(201);
    const labId = labRes.body.id as string;

    // Submit 3 submissions: sub1 (AC + LLM violation rejected by TA), sub2 (AC + LLM violation approved), sub3 (pending in JUDGE queue)
    const sub1 = (
      await request(app.getHttpServer())
        .post(`/labs/${labId}/submissions`)
        .set('Authorization', `Bearer ${student1Token}`)
        .set('Idempotency-Key', randomUUID())
        .set('Content-Type', 'application/json')
        .send({ code: 'int main() { return 0; }\n' })
        .expect(201)
    ).body.id as string;

    const sub2 = (
      await request(app.getHttpServer())
        .post(`/labs/${labId}/submissions`)
        .set('Authorization', `Bearer ${student2Token}`)
        .set('Idempotency-Key', randomUUID())
        .set('Content-Type', 'application/json')
        .send({ code: 'int main() { return 1; }\n' })
        .expect(201)
    ).body.id as string;

    // sub3 stays queued (PENDING in JUDGE stage)
    await request(app.getHttpServer())
      .post(`/labs/${labId}/submissions`)
      .set('Authorization', `Bearer ${student1Token}`)
      .set('Idempotency-Key', randomUUID())
      .set('Content-Type', 'application/json')
      .send({ code: 'int main() { return 2; }\n' })
      .expect(201);

    const judgedAt = new Date(Date.now() + 500).toISOString();
    await submissionStore.recordJudgeResultAsync({
      submissionId: sub1,
      overallVerdict: 'AC',
      compileOutput: null,
      testResults: [{ ordinal: 1, verdict: 'AC', timeMs: 40, memoryKb: 2048 }],
      maxTimeMs: 40,
      maxMemoryKb: 2048,
      judgedAt,
    });
    await submissionStore.recordCheckerResultAsync({
      submissionId: sub1,
      labId,
      model: 'claude-haiku-4-5-20251001',
      promptVersion: 'v1',
      findings: [
        {
          constraintCode: 'C2',
          source: 'LLM',
          verdict: 'violation',
          unsureReason: null,
          evidence: [{ line: 1, text: 'int main() { return 0; }' }],
          reason: 'Missing merge sort.',
        },
      ],
      callLogs: [
        {
          requestId: 'req_obs_1',
          model: 'claude-haiku-4-5-20251001',
          promptVersion: 'v1',
          constraints: ['C2'],
          sanitizedPrompt: 'sanitized',
          inputTokens: 1500,
          outputTokens: 200,
          latencyMs: 1200,
          estimatedCostUsd: 0.0025,
          status: 'OK',
        },
      ],
    });

    await submissionStore.recordJudgeResultAsync({
      submissionId: sub2,
      overallVerdict: 'AC',
      compileOutput: null,
      testResults: [{ ordinal: 1, verdict: 'AC', timeMs: 80, memoryKb: 2048 }],
      maxTimeMs: 80,
      maxMemoryKb: 2048,
      judgedAt,
    });
    await submissionStore.recordCheckerResultAsync({
      submissionId: sub2,
      labId,
      model: 'claude-haiku-4-5-20251001',
      promptVersion: 'v1',
      findings: [
        {
          constraintCode: 'C2',
          source: 'LLM',
          verdict: 'violation',
          unsureReason: null,
          evidence: [{ line: 1, text: 'int main() { return 1; }' }],
          reason: 'Missing merge sort.',
        },
      ],
      callLogs: [
        {
          requestId: 'req_obs_2',
          model: 'claude-haiku-4-5-20251001',
          promptVersion: 'v1',
          constraints: ['C2'],
          sanitizedPrompt: 'sanitized',
          inputTokens: 2500,
          outputTokens: 300,
          latencyMs: 2400,
          estimatedCostUsd: 0.004,
          status: 'OK',
        },
        {
          requestId: '',
          model: 'claude-haiku-4-5-20251001',
          promptVersion: 'v1',
          constraints: ['C2'],
          sanitizedPrompt: 'sanitized',
          inputTokens: 0,
          outputTokens: 0,
          latencyMs: 30000,
          estimatedCostUsd: 0,
          status: 'TIMEOUT',
        },
      ],
    });

    // TA rejects sub1 LLM violation -> PASS, approves sub2 LLM violation -> VIOLATION (50% TA rejection rate!)
    const f1 = (await submissionStore.getSubmissionFindingsAsync(sub1))[0];
    const f2 = (await submissionStore.getSubmissionFindingsAsync(sub2))[0];
    await request(app.getHttpServer())
      .patch(`/labs/${labId}/submissions/${sub1}/findings/${f1.id}`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({ decision: 'PASS', reason: 'False positive by model' })
      .expect(200);
    await request(app.getHttpServer())
      .patch(`/labs/${labId}/submissions/${sub2}/findings/${f2.id}`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({
        decision: 'VIOLATION',
        deduction: 4,
        evidence: [{ line: 1, text: 'int main() { return 1; }' }],
        reason: 'Confirmed missing merge sort',
      })
      .expect(200);

    const obsRes = await request(app.getHttpServer())
      .get('/admin/observability')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    // 1. Queue depth: sub3 still PENDING in JUDGE
    expect(obsRes.body.queue.judgePending).toBe(1);
    expect(obsRes.body.queue.totalDepth).toBe(1);
    expect(typeof obsRes.body.queue.oldestPendingAgeSec).toBe('number');

    // 2. Grading metrics
    expect(obsRes.body.grading.totalSubmissions).toBe(3);
    expect(obsRes.body.grading.totalJudged).toBe(2);
    expect(obsRes.body.grading.verdictBreakdown.AC).toBe(2);
    expect(obsRes.body.grading.sandboxAvgMs).toBe(60);
    expect(obsRes.body.grading.endToEndP50Ms).toBeGreaterThanOrEqual(0);

    // 3. LLM latency & call statuses
    expect(obsRes.body.llm.totalCalls).toBe(3);
    expect(obsRes.body.llm.statusBreakdown.OK).toBe(2);
    expect(obsRes.body.llm.statusBreakdown.TIMEOUT).toBe(1);
    expect(obsRes.body.llm.latencyP50Ms).toBe(2400);

    // 4. Token & USD usage + per-lab breakdown
    expect(obsRes.body.usage.totalInputTokens).toBe(4000);
    expect(obsRes.body.usage.totalOutputTokens).toBe(500);
    expect(obsRes.body.usage.totalEstimatedCostUsd).toBeCloseTo(0.0065, 5);
    const labEntry = obsRes.body.usage.byLab.find(
      (item: { labId: string }) => item.labId === labId,
    );
    expect(labEntry).toMatchObject({
      labId,
      labTitle: 'Observability Test Lab',
      calls: 3,
      inputTokens: 4000,
      outputTokens: 500,
      capStatus: 'OK',
    });

    // 5. TA rejection rate = 1 rejected / 2 reviewed = 50%
    expect(obsRes.body.taReview).toMatchObject({
      totalReviewedLlmFindings: 2,
      llmViolationReviewed: 2,
      llmViolationRejectedToPass: 1,
      rejectionRatePct: 50,
      violationRejectionRatePct: 50,
      blindReviewWarning: false,
    });

    // Prometheus exposition endpoint
    const promRes = await request(app.getHttpServer())
      .get('/admin/metrics')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(promRes.headers['content-type']).toMatch(/text\/plain/);
    expect(promRes.text).toContain('leetkob_queue_depth{stage="judge",status="pending"} 1');
    expect(promRes.text).toContain('leetkob_llm_tokens_total{direction="input"} 4000');
    expect(promRes.text).toContain('leetkob_llm_estimated_cost_usd 0.0065');
    expect(promRes.text).toContain('leetkob_llm_budget_limit_usd{scope="per_lab"} 2');
    expect(promRes.text).toContain('leetkob_llm_budget_limit_usd{scope="total"} 100');
    expect(promRes.text).toContain('leetkob_ta_llm_rejection_rate_ratio 0.5');
    expect(promRes.text).toContain('leetkob_ta_blind_review_warning 0');
  });

  it('raises blindReviewWarning when >= 10 LLM findings are reviewed with < 2% rejection rate (Proposal §2.5)', async () => {
    const adminToken = await loginAs('admin', 'admin123');
    const ta1Token = await loginAs('ta1', 'ta123');
    const student1Token = await loginAs('student1', 'student123');

    const labRes = await request(app.getHttpServer())
      .post('/classes/class_cs101/labs')
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({
        classId: 'class_cs101',
        title: 'Blind Review Detection Lab',
        statement: '# Merge Sort',
        deadline: '2099-12-31T23:59:59.000Z',
        testCases: [{ id: 'tc1', input: '1\n', expectedOutput: '1\n', isHidden: false }],
        constraints: [{ id: 'C2', text: 'Implement merge sort yourself.', deduction: 4 }],
      })
      .expect(201);
    const labId = labRes.body.id as string;

    for (let i = 0; i < 10; i += 1) {
      const subId = (
        await request(app.getHttpServer())
          .post(`/labs/${labId}/submissions`)
          .set('Authorization', `Bearer ${student1Token}`)
          .set('Idempotency-Key', randomUUID())
          .set('Content-Type', 'application/json')
          .send({ code: `int main() { return ${i}; }\n` })
          .expect(201)
      ).body.id as string;

      await submissionStore.recordJudgeResultAsync({
        submissionId: subId,
        overallVerdict: 'AC',
        compileOutput: null,
        testResults: [{ ordinal: 1, verdict: 'AC', timeMs: 20, memoryKb: 1024 }],
        maxTimeMs: 20,
        maxMemoryKb: 1024,
        judgedAt: new Date().toISOString(),
      });
      await submissionStore.recordCheckerResultAsync({
        submissionId: subId,
        labId,
        model: 'claude-haiku-4-5-20251001',
        promptVersion: 'v1',
        findings: [
          {
            constraintCode: 'C2',
            source: 'LLM',
            verdict: 'violation',
            unsureReason: null,
            evidence: [{ line: 1, text: `int main() { return ${i}; }` }],
            reason: 'Violation',
          },
        ],
        callLogs: [],
      });
      const f = (await submissionStore.getSubmissionFindingsAsync(subId))[0];
      await request(app.getHttpServer())
        .patch(`/labs/${labId}/submissions/${subId}/findings/${f.id}`)
        .set('Authorization', `Bearer ${ta1Token}`)
        .set('Content-Type', 'application/json')
        .send({
          decision: 'VIOLATION',
          deduction: 4,
          evidence: [{ line: 1, text: `int main() { return ${i}; }` }],
        })
        .expect(200);
    }

    const res = await request(app.getHttpServer())
      .get('/admin/observability')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    expect(res.body.taReview.totalReviewedLlmFindings).toBe(10);
    expect(res.body.taReview.rejectionRatePct).toBe(0);
    expect(res.body.taReview.blindReviewWarning).toBe(true);
  });
});
