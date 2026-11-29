import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createTestApp } from './support/test-app';
import { submissionStore } from './support/submissions.fixtures';

describe('Student Submission Source Code Endpoint (GET .../source)', () => {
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
    await app.close();
  });

  it('returns own C++17 source code via both baseline and /v1 routes while preserving StudentSubmissionResultView redaction and IDOR/cross-class 403', async () => {
    const adminToken = await login('admin', 'admin123');
    const ta1Token = await login('ta1', 'ta123');
    const ta2Token = await login('ta2', 'ta123');
    const student1Token = await login('student1', 'student123');
    const student2Token = await login('student2', 'student123');

    const labRes = await request(app.getHttpServer())
      .post('/labs')
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({
        classId: 'class_cs101',
        title: 'Source Review Lab',
        statement: 'Implement sorting cleanly.',
        deadline: '2099-12-31T23:59:59.000Z',
        testCases: [
          {
            id: 'tc_hidden',
            input: 'HIDDEN_IN_SENTINEL\n',
            expectedOutput: 'HIDDEN_OUT_SENTINEL\n',
            isHidden: true,
          },
        ],
        constraints: [{ id: 'C1', text: 'Do not call `std::sort`.', deduction: 3 }],
      })
      .expect(201);
    const labId = labRes.body.id as string;

    const submittedSource = [
      '#include <algorithm>',
      '#include <iostream>',
      'int main() {',
      '  int a[2] = {2, 1};',
      '  std::sort(a, a + 2);',
      '  return 0;',
      '}',
    ].join('\n');

    const submitRes = await request(app.getHttpServer())
      .post(`/labs/${labId}/submissions`)
      .set('Authorization', `Bearer ${student1Token}`)
      .set('Idempotency-Key', randomUUID())
      .set('Content-Type', 'application/json')
      .send({ code: submittedSource })
      .expect(201);
    const subId = submitRes.body.id as string;

    // Seed completed judge + checker violation BEFORE Publish
    await submissionStore.recordJudgeResultAsync({
      submissionId: subId,
      overallVerdict: 'AC',
      compileOutput: null,
      maxTimeMs: 12,
      maxMemoryKb: 3100,
      testResults: [{ ordinal: 1, verdict: 'AC', timeMs: 12, memoryKb: 3100 }],
      judgedAt: new Date().toISOString(),
    });
    await submissionStore.recordCheckerResultAsync({
      submissionId: subId,
      labId,
      findings: [
        {
          constraintCode: 'C1',
          source: 'HARD_RULE',
          verdict: 'violation',
          evidence: [{ line: 5, text: 'std::sort(a, a + 2);' }],
          unsureReason: null,
          reason: 'SECRET_CHECKER_RATIONALE_DO_NOT_LEAK',
        },
      ],
      callLogs: [],
    });

    // 1) Unauthenticated -> 401 RFC 9457
    const unauth = await request(app.getHttpServer())
      .get(`/submissions/${subId}/source`)
      .expect(401);
    expect(unauth.headers['content-type']).toContain('application/problem+json');

    // 2) Student 1 (owner) -> 200 on all 4 route aliases with ONLY source metadata
    for (const url of [
      `/submissions/${subId}/source`,
      `/v1/submissions/${subId}/source`,
      `/labs/${labId}/submissions/${subId}/source`,
      `/v1/labs/${labId}/submissions/${subId}/source`,
    ]) {
      const res = await request(app.getHttpServer())
        .get(url)
        .set('Authorization', `Bearer ${student1Token}`)
        .expect(200);

      expect(Object.keys(res.body).sort()).toEqual([
        'code',
        'labId',
        'studentId',
        'submissionId',
        'submittedAt',
      ]);
      expect(res.body.submissionId).toBe(subId);
      expect(res.body.labId).toBe(labId);
      expect(res.body.code).toBe(submittedSource);

      const serialized = JSON.stringify(res.body);
      expect(serialized).not.toContain('HIDDEN_IN_SENTINEL');
      expect(serialized).not.toContain('HIDDEN_OUT_SENTINEL');
      expect(serialized).not.toContain('SECRET_CHECKER_RATIONALE_DO_NOT_LEAK');
    }

    // 3) Existing polling endpoint STILL omits code & checker data before Publish
    const resultRes = await request(app.getHttpServer())
      .get(`/labs/${labId}/submissions/${subId}`)
      .set('Authorization', `Bearer ${student1Token}`)
      .expect(200);
    expect(resultRes.body.code).toBeUndefined();
    expect(resultRes.body.findings).toBeUndefined();

    // 4) Student 2 (IDOR) -> 403 RFC 9457 on both routes
    for (const url of [
      `/submissions/${subId}/source`,
      `/labs/${labId}/submissions/${subId}/source`,
    ]) {
      const idor = await request(app.getHttpServer())
        .get(url)
        .set('Authorization', `Bearer ${student2Token}`)
        .expect(403);
      expect(idor.headers['content-type']).toContain('application/problem+json');
      expect(idor.body.type).toBe('https://leetkob.edu.vn/errors/forbidden');
    }

    // 5) Cross-class TA 2 -> 403 RFC 9457
    const ta2Res = await request(app.getHttpServer())
      .get(`/submissions/${subId}/source`)
      .set('Authorization', `Bearer ${ta2Token}`)
      .expect(403);
    expect(ta2Res.body.type).toBe('https://leetkob.edu.vn/errors/forbidden');

    // 6) Owning TA 1 and Admin -> 200 OK
    for (const token of [ta1Token, adminToken]) {
      const staffRes = await request(app.getHttpServer())
        .get(`/submissions/${subId}/source`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(staffRes.body.code).toBe(submittedSource);
    }

    // 7) Unknown submissionId -> 404 RFC 9457
    const notFound = await request(app.getHttpServer())
      .get('/submissions/sub_does_not_exist/source')
      .set('Authorization', `Bearer ${student1Token}`)
      .expect(404);
    expect(notFound.headers['content-type']).toContain('application/problem+json');
    expect(notFound.body.type).toBe('https://leetkob.edu.vn/errors/not-found');
  });
});
