import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createTestApp } from './support/test-app';
import { submissionStore } from './support/submissions.fixtures';

describe('Task G3 & F8: Manual Score Override & Post-Publish Score Adjustments (FAQ-04, FAQ-12)', () => {
  let app: INestApplication;

  async function login(username: string, password: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .set('Content-Type', 'application/json')
      .send({ username, password })
      .expect(200);
    return res.body.accessToken as string;
  }

  async function createLab(taToken: string, deadline: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/labs')
      .set('Authorization', `Bearer ${taToken}`)
      .set('Content-Type', 'application/json')
      .send({
        classId: 'class_cs101',
        title: 'Merge Sort — Manual Score & Post-Publish Adjustment Lab',
        statement: 'Implement merge sort without calling library sort functions.',
        openedAt: '2020-01-01T00:00:00.000Z',
        deadline,
        testCases: [
          { id: 'tc_1', input: '3\n3 1 2\n', expectedOutput: '1 2 3\n', isHidden: false },
          { id: 'tc_2', input: '4\n9 7 5 3\n', expectedOutput: '3 5 7 9\n', isHidden: true },
        ],
        constraints: [
          {
            id: 'C1',
            text: 'Do not call a library sort function: `std::sort`.',
            deduction: 3,
          },
        ],
      })
      .expect(201);
    return res.body.id as string;
  }

  async function submitCode(labId: string, studentToken: string, code: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post(`/labs/${labId}/submissions`)
      .set('Authorization', `Bearer ${studentToken}`)
      .set('Idempotency-Key', randomUUID())
      .set('Content-Type', 'application/json')
      .send({ code })
      .expect(201);
    return res.body.id as string;
  }

  beforeEach(async () => {
    app = await createTestApp();
  });

  afterEach(async () => {
    await app.close();
  });

  it('supports manual partial credit on non-AC submissions (FAQ-04) while hiding it until Publish (FAQ-08)', async () => {
    const ta1Token = await login('ta1', 'ta123');
    const student1Token = await login('student1', 'student123');

    const labId = await createLab(ta1Token, '2099-12-31T23:59:59.000Z');
    const waSubId = await submitCode(labId, student1Token, 'int main() { return 1; }');

    await submissionStore.recordJudgeResultAsync({
      submissionId: waSubId,
      overallVerdict: 'WA',
      compileOutput: null,
      testResults: [
        { ordinal: 1, verdict: 'AC', timeMs: 8, memoryKb: 2048 },
        { ordinal: 2, verdict: 'WA', timeMs: 10, memoryKb: 2048 },
      ],
      maxTimeMs: 10,
      maxMemoryKb: 2048,
      judgedAt: new Date().toISOString(),
    });

    // TA sets partial credit 4.5 / 10 on WA submission with mandatory reason
    const manualRes = await request(app.getHttpServer())
      .patch(`/labs/${labId}/submissions/${waSubId}/manual-score`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({
        score: 4.5,
        reason: 'Cộng điểm bán phần cho phần chia mảng đúng logic (FAQ-04).',
      })
      .expect(200);

    expect(manualRes.body.submissionId).toBe(waSubId);
    expect(manualRes.body.labId).toBe(labId);
    expect(manualRes.body.manualScore).toBe(4.5);
    expect(manualRes.body.manualScoreReason).toBe(
      'Cộng điểm bán phần cho phần chia mảng đúng logic (FAQ-04).',
    );
    expect(manualRes.body.manualScoredBy).toBe('usr_ta_01');
    expect(manualRes.body.manualScoredAt).toBeTruthy();
    expect(manualRes.body.finalScore).toBe(4.5);

    // Audit log recorded SET_MANUAL_SCORE with before/after state
    const logs = submissionStore.getAuditLogs();
    const manualLog = logs.find(
      (entry) => entry.action === 'SET_MANUAL_SCORE' && entry.submissionId === waSubId,
    );
    expect(manualLog).toBeDefined();
    expect(manualLog?.beforeState).toEqual({
      manualScore: null,
      manualScoreReason: null,
      finalScore: 0,
    });
    expect(manualLog?.afterState?.finalScore).toBe(4.5);
    expect(manualLog?.afterState?.isPostPublish).toBe(false);
    expect(manualLog?.reason).toBe('Cộng điểm bán phần cho phần chia mảng đúng logic (FAQ-04).');

    // Before Publish: student MUST NOT see finalScore, manualScore, manualScoreReason, or scoreAdjustments
    const prePublishRes = await request(app.getHttpServer())
      .get(`/labs/${labId}/submissions/${waSubId}`)
      .set('Authorization', `Bearer ${student1Token}`)
      .expect(200);

    expect(prePublishRes.body.isPublished).toBe(false);
    expect(prePublishRes.body.finalScore).toBeUndefined();
    expect(prePublishRes.body.manualScore).toBeUndefined();
    expect(prePublishRes.body.manualScoreReason).toBeUndefined();
    expect(prePublishRes.body.scoreAdjustments).toBeUndefined();

    // After Publish: student sees manualScore, manualScoreReason, and finalScore = 4.5
    await submissionStore.publishLabAtomicAsync(
      labId,
      'usr_ta_01',
      Date.parse('2100-01-01T00:00:00.000Z'),
    );

    const postPublishRes = await request(app.getHttpServer())
      .get(`/labs/${labId}/submissions/${waSubId}`)
      .set('Authorization', `Bearer ${student1Token}`)
      .expect(200);

    expect(postPublishRes.body.isPublished).toBe(true);
    expect(postPublishRes.body.finalScore).toBe(4.5);
    expect(postPublishRes.body.manualScore).toBe(4.5);
    expect(postPublishRes.body.manualScoreReason).toBe(
      'Cộng điểm bán phần cho phần chia mảng đúng logic (FAQ-04).',
    );
    // Pre-publish manual score is NOT listed as a post-Publish adjustment
    expect(postPublishRes.body.scoreAdjustments).toEqual([]);
  });

  it('supports post-Publish manual score override, clearing back to formula, and post-Publish finding update visibility (FAQ-12)', async () => {
    const ta1Token = await login('ta1', 'ta123');
    const student1Token = await login('student1', 'student123');

    const labId = await createLab(ta1Token, '2099-12-31T23:59:59.000Z');
    const subId = await submitCode(
      labId,
      student1Token,
      '#include <algorithm>\nint main() { std::sort(a, a + n); return 0; }',
    );

    await submissionStore.recordJudgeResultAsync({
      submissionId: subId,
      overallVerdict: 'AC',
      compileOutput: null,
      testResults: [
        { ordinal: 1, verdict: 'AC', timeMs: 10, memoryKb: 3000 },
        { ordinal: 2, verdict: 'AC', timeMs: 12, memoryKb: 3200 },
      ],
      maxTimeMs: 12,
      maxMemoryKb: 3200,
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
          unsureReason: null,
          evidence: [{ line: 2, text: 'int main() { std::sort(a, a + n); return 0; }' }],
          reason: 'AST detected std::sort.',
        },
      ],
      callLogs: [],
    });

    const findingId = `fnd_${subId}_C1`;
    // Pre-publish TA confirms C1 violation (-3 => score 7) with a reason
    await request(app.getHttpServer())
      .patch(`/labs/${labId}/submissions/${subId}/findings/${findingId}`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({
        decision: 'VIOLATION',
        deduction: 3,
        evidence: [{ line: 2, text: 'int main() { std::sort(a, a + n); return 0; }' }],
        reason: 'Pre-publish confirmation of std::sort usage.',
      })
      .expect(200);

    await submissionStore.publishLabAtomicAsync(
      labId,
      'usr_ta_01',
      Date.parse('2100-01-01T00:00:00.000Z'),
    );

    // Immediately after Publish: finalScore = 7, scoreAdjustments = [] (pre-publish review is excluded)
    const initialStu = await request(app.getHttpServer())
      .get(`/labs/${labId}/submissions/${subId}`)
      .set('Authorization', `Bearer ${student1Token}`)
      .expect(200);
    expect(initialStu.body.finalScore).toBe(7);
    expect(initialStu.body.manualScore).toBeNull();
    expect(initialStu.body.scoreAdjustments).toEqual([]);

    // 1) TA adjusts single submission manually after Publish via /v1 alias
    const editRes = await request(app.getHttpServer())
      .patch(`/v1/labs/${labId}/submissions/${subId}/manual-score`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({
        score: 8.5,
        reason: 'Sửa điểm sau công bố do sinh viên đã tự cài hàm trộn riêng (FAQ-12).',
      })
      .expect(200);

    expect(editRes.body.finalScore).toBe(8.5);
    expect(editRes.body.manualScore).toBe(8.5);

    const afterManualStu = await request(app.getHttpServer())
      .get(`/labs/${labId}/submissions/${subId}`)
      .set('Authorization', `Bearer ${student1Token}`)
      .expect(200);
    expect(afterManualStu.body.finalScore).toBe(8.5);
    expect(afterManualStu.body.manualScore).toBe(8.5);
    expect(afterManualStu.body.manualScoreReason).toBe(
      'Sửa điểm sau công bố do sinh viên đã tự cài hàm trộn riêng (FAQ-12).',
    );
    expect(afterManualStu.body.scoreAdjustments).toHaveLength(1);
    expect(afterManualStu.body.scoreAdjustments[0]).toMatchObject({
      type: 'MANUAL_SCORE',
      previousScore: 7,
      newScore: 8.5,
      reason: 'Sửa điểm sau công bố do sinh viên đã tự cài hàm trộn riêng (FAQ-12).',
    });

    // 2) TA clears manual score back to formula (score: null) with mandatory reason
    const clearRes = await request(app.getHttpServer())
      .patch(`/labs/${labId}/submissions/${subId}/manual-score`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({
        score: null,
        reason: 'Gỡ điểm chỉnh tay để quay về công thức chuẩn.',
      })
      .expect(200);

    expect(clearRes.body.manualScore).toBeNull();
    expect(clearRes.body.manualScoreReason).toBeNull();
    expect(clearRes.body.manualScoredBy).toBeNull();
    expect(clearRes.body.manualScoredAt).toBeNull();
    expect(clearRes.body.finalScore).toBe(7);

    // 3) TA updates finding directly post-Publish (without an appeal) -> student sees 10 & FINDING_UPDATE adjustment
    await request(app.getHttpServer())
      .patch(`/labs/${labId}/submissions/${subId}/findings/${findingId}`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({
        decision: 'PASS',
        reason: 'Gỡ vi phạm C1 sau kiểm tra trực tiếp mã nguồn (FAQ-12).',
      })
      .expect(200);

    const finalStu = await request(app.getHttpServer())
      .get(`/labs/${labId}/submissions/${subId}`)
      .set('Authorization', `Bearer ${student1Token}`)
      .expect(200);

    expect(finalStu.body.finalScore).toBe(10);
    expect(finalStu.body.manualScore).toBeNull();
    expect(finalStu.body.deductions).toEqual([]);
    expect(finalStu.body.scoreAdjustments).toHaveLength(3);
    expect(finalStu.body.scoreAdjustments[0]).toMatchObject({
      type: 'FINDING_UPDATE',
      constraintCode: 'C1',
      decision: 'PASS',
      deduction: 0,
      reason: 'Gỡ vi phạm C1 sau kiểm tra trực tiếp mã nguồn (FAQ-12).',
    });
  });

  it('enforces RFC 9457 validation (400/415), RBAC/IDOR (403), and existence (404) on manual-score endpoint', async () => {
    const ta1Token = await login('ta1', 'ta123');
    const ta2Token = await login('ta2', 'ta123');
    const student1Token = await login('student1', 'student123');

    const labId = await createLab(ta1Token, '2099-12-31T23:59:59.000Z');
    const subId = await submitCode(labId, student1Token, 'int main() { return 0; }');

    // 415 without application/json
    const ctRes = await request(app.getHttpServer())
      .patch(`/labs/${labId}/submissions/${subId}/manual-score`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'text/plain')
      .send('invalid')
      .expect(415);
    expect(ctRes.headers['content-type']).toContain('application/problem+json');
    expect(ctRes.body.type).toBe('https://leetkob.edu.vn/errors/unsupported-media-type');

    // 400 with multiple field errors (out-of-range score + empty reason)
    const badRes = await request(app.getHttpServer())
      .patch(`/labs/${labId}/submissions/${subId}/manual-score`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({ score: 11.5, reason: '   ' })
      .expect(400);
    expect(badRes.headers['content-type']).toContain('application/problem+json');
    expect(badRes.body.type).toBe('https://leetkob.edu.vn/errors/bad-request');
    expect(badRes.body.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'score' }),
        expect.objectContaining({ field: 'reason' }),
      ]),
    );

    // 403 for STUDENT and cross-class TA
    for (const token of [student1Token, ta2Token]) {
      const denied = await request(app.getHttpServer())
        .patch(`/labs/${labId}/submissions/${subId}/manual-score`)
        .set('Authorization', `Bearer ${token}`)
        .set('Content-Type', 'application/json')
        .send({ score: 9, reason: 'Unauthorized attempt' })
        .expect(403);
      expect(denied.headers['content-type']).toContain('application/problem+json');
      expect(denied.body.type).toBe('https://leetkob.edu.vn/errors/forbidden');
    }

    // 404 for unknown submissionId
    const notFound = await request(app.getHttpServer())
      .patch(`/labs/${labId}/submissions/sub_missing_999/manual-score`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({ score: 9, reason: 'Missing submission' })
      .expect(404);
    expect(notFound.headers['content-type']).toContain('application/problem+json');
    expect(notFound.body.type).toBe('https://leetkob.edu.vn/errors/not-found');
  });
});
