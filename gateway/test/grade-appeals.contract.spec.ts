import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createTestApp } from './support/test-app';
import { labsStore, submissionStore } from './support/submissions.fixtures';

describe('Grade Appeals Contract (G2: FAQ-13 7-day window & FAQ-14 single-shot accept/reject with mandatory reason)', () => {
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

  it('enforces post-publish gate, 7-day window, per-deduction appeals, mandatory TA reason, atomic deduction removal on ACCEPTED, and no reopen on REJECTED', async () => {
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
        title: 'Appeals Verification Lab',
        statement: 'Implement merge sort without std::sort.',
        deadline: '2099-12-31T23:59:59.000Z',
        testCases: [{ id: 'tc1', input: '2\n2 1\n', expectedOutput: '1 2\n', isHidden: true }],
        constraints: [
          { id: 'C1', text: 'Do not call `std::sort`.', deduction: 3 },
          { id: 'C2', text: 'Implement merge sort recursively.', deduction: 4 },
        ],
      })
      .expect(201);
    const labId = labRes.body.id as string;

    const subRes = await request(app.getHttpServer())
      .post(`/labs/${labId}/submissions`)
      .set('Authorization', `Bearer ${student1Token}`)
      .set('Idempotency-Key', randomUUID())
      .set('Content-Type', 'application/json')
      .send({ code: '#include <algorithm>\nint main() { return 0; }' })
      .expect(201);
    const subId = subRes.body.id as string;

    // Student 2 submits WA (not eligible for constraint appeal per FAQ-13)
    const waRes = await request(app.getHttpServer())
      .post(`/labs/${labId}/submissions`)
      .set('Authorization', `Bearer ${student2Token}`)
      .set('Idempotency-Key', randomUUID())
      .set('Content-Type', 'application/json')
      .send({ code: 'int main() { return 0; }' })
      .expect(201);
    const waSubId = waRes.body.id as string;

    await submissionStore.recordJudgeResultAsync({
      submissionId: subId,
      overallVerdict: 'AC',
      compileOutput: null,
      testResults: [{ ordinal: 1, verdict: 'AC', timeMs: 8, memoryKb: 2560 }],
      maxTimeMs: 8,
      maxMemoryKb: 2560,
      judgedAt: new Date().toISOString(),
    });
    await submissionStore.recordJudgeResultAsync({
      submissionId: waSubId,
      overallVerdict: 'WA',
      compileOutput: null,
      testResults: [{ ordinal: 1, verdict: 'WA', timeMs: 6, memoryKb: 2048 }],
      maxTimeMs: 6,
      maxMemoryKb: 2048,
      judgedAt: new Date().toISOString(),
    });
    await submissionStore.recordCheckerResultAsync({
      submissionId: subId,
      labId,
      model: 'gemini-3.1-flash-lite',
      promptVersion: 'v1',
      findings: [
        {
          constraintCode: 'C1',
          source: 'HARD_RULE',
          verdict: 'violation',
          unsureReason: null,
          evidence: [{ line: 1, text: '#include <algorithm>' }],
          reason: 'Included algorithm',
        },
        {
          constraintCode: 'C2',
          source: 'LLM',
          verdict: 'violation',
          unsureReason: null,
          evidence: [{ line: 2, text: 'int main() { return 0; }' }],
          reason: 'Missing merge sort',
        },
      ],
      callLogs: [],
    });

    const fndC1 = `fnd_${subId}_C1`;
    const fndC2 = `fnd_${subId}_C2`;

    // TA approves both violations
    await request(app.getHttpServer())
      .patch(`/labs/${labId}/submissions/${subId}/findings/${fndC1}`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({
        decision: 'VIOLATION',
        deduction: 3,
        evidence: [{ line: 1, text: '#include <algorithm>' }],
        reason: 'Confirmed C1 violation.',
      })
      .expect(200);
    await request(app.getHttpServer())
      .patch(`/labs/${labId}/submissions/${subId}/findings/${fndC2}`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({
        decision: 'VIOLATION',
        deduction: 4,
        evidence: [{ line: 2, text: 'int main() { return 0; }' }],
        reason: 'Confirmed C2 violation.',
      })
      .expect(200);

    // 1) Before Publish: student cannot appeal (409 lab-not-published) & result view omits appeals
    const preResult = await request(app.getHttpServer())
      .get(`/labs/${labId}/submissions/${subId}`)
      .set('Authorization', `Bearer ${student1Token}`)
      .expect(200);
    expect(preResult.body.appeals).toBeUndefined();

    const preAppeal = await request(app.getHttpServer())
      .post(`/labs/${labId}/submissions/${subId}/findings/${fndC1}/appeals`)
      .set('Authorization', `Bearer ${student1Token}`)
      .set('Content-Type', 'application/json')
      .send({ reason: 'Early appeal before publish.' })
      .expect(409);
    expect(preAppeal.body.type).toBe('https://leetkob.edu.vn/errors/lab-not-published');

    // Publish the lab now
    const lab = labsStore.getLab(labId)!;
    labsStore.saveLab({ ...lab, deadline: '2020-01-01T00:00:00.000Z' });
    await request(app.getHttpServer())
      .post(`/labs/${labId}/publish`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .expect(200);

    // 2) Validation & RBAC guards
    const badReason = await request(app.getHttpServer())
      .post(`/labs/${labId}/submissions/${subId}/findings/${fndC1}/appeals`)
      .set('Authorization', `Bearer ${student1Token}`)
      .set('Content-Type', 'application/json')
      .send({ reason: '   ' })
      .expect(400);
    expect(badReason.body.errors[0].field).toBe('reason');

    await request(app.getHttpServer())
      .post(`/labs/${labId}/submissions/${subId}/findings/${fndC1}/appeals`)
      .set('Authorization', `Bearer ${student2Token}`)
      .set('Content-Type', 'application/json')
      .send({ reason: 'IDOR attempt' })
      .expect(403);

    await request(app.getHttpServer())
      .post(`/labs/${labId}/submissions/${subId}/findings/${fndC1}/appeals`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({ reason: 'TA cannot file student appeal' })
      .expect(403);

    await request(app.getHttpServer())
      .get(`/labs/${labId}/appeals`)
      .set('Authorization', `Bearer ${student1Token}`)
      .expect(403);

    await request(app.getHttpServer())
      .get(`/labs/${labId}/appeals`)
      .set('Authorization', `Bearer ${ta2Token}`)
      .expect(403);

    // WA submission is not eligible for constraint appeal (FAQ-13)
    const waAppeal = await request(app.getHttpServer())
      .post(`/labs/${labId}/submissions/${waSubId}/findings/fnd_none/appeals`)
      .set('Authorization', `Bearer ${student2Token}`)
      .set('Content-Type', 'application/json')
      .send({ reason: 'Appealing WA verdict' })
      .expect(409);
    expect(waAppeal.body.type).toBe('https://leetkob.edu.vn/errors/appeal-not-eligible');

    // 3) Student 1 appeals C1 and C2 separately within 7-day window (baseline & /v1)
    const appealC1Res = await request(app.getHttpServer())
      .post(`/labs/${labId}/submissions/${subId}/findings/${fndC1}/appeals`)
      .set('Authorization', `Bearer ${student1Token}`)
      .set('Content-Type', 'application/json')
      .send({ reason: 'I only included <algorithm> for std::swap, never called std::sort.' })
      .expect(201);
    expect(appealC1Res.body.status).toBe('PENDING');
    expect(appealC1Res.body.constraintCode).toBe('C1');
    const appealC1Id = appealC1Res.body.id as string;

    const appealC2Res = await request(app.getHttpServer())
      .post(`/v1/labs/${labId}/submissions/${subId}/findings/${fndC2}/appeals`)
      .set('Authorization', `Bearer ${student1Token}`)
      .set('Content-Type', 'application/json')
      .send({ reason: 'Please reconsider my C2 implementation.' })
      .expect(201);
    const appealC2Id = appealC2Res.body.id as string;

    // Duplicate appeal while PENDING -> 409 appeal-already-exists (FAQ-14)
    const dupRes = await request(app.getHttpServer())
      .post(`/labs/${labId}/submissions/${subId}/findings/${fndC1}/appeals`)
      .set('Authorization', `Bearer ${student1Token}`)
      .set('Content-Type', 'application/json')
      .send({ reason: 'Second attempt' })
      .expect(409);
    expect(dupRes.body.type).toBe('https://leetkob.edu.vn/errors/appeal-already-exists');

    // 4) TA 1 lists appeals -> sees both PENDING
    const listRes = await request(app.getHttpServer())
      .get(`/labs/${labId}/appeals?status=PENDING`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .expect(200);
    expect(listRes.body.pendingCount).toBe(2);
    expect(listRes.body.appeals).toHaveLength(2);

    // TA resolve without reason MUST fail with 400 for both ACCEPTED and REJECTED
    for (const decision of ['ACCEPTED', 'REJECTED'] as const) {
      const noReason = await request(app.getHttpServer())
        .patch(`/labs/${labId}/appeals/${appealC1Id}`)
        .set('Authorization', `Bearer ${ta1Token}`)
        .set('Content-Type', 'application/json')
        .send({ decision, reason: '  ' })
        .expect(400);
      expect(noReason.body.errors[0].field).toBe('reason');
    }

    // Cross-class TA 2 cannot resolve -> 403
    await request(app.getHttpServer())
      .patch(`/labs/${labId}/appeals/${appealC1Id}`)
      .set('Authorization', `Bearer ${ta2Token}`)
      .set('Content-Type', 'application/json')
      .send({ decision: 'ACCEPTED', reason: 'Unauthorized TA' })
      .expect(403);

    // 5) TA 1 ACCEPTS C1 appeal -> removes deduction & updates finalScore from 3 -> 6
    const acceptRes = await request(app.getHttpServer())
      .patch(`/labs/${labId}/appeals/${appealC1Id}`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({
        decision: 'ACCEPTED',
        reason: 'Verified: only std::swap was used, no banned sort function called.',
      })
      .expect(200);
    expect(acceptRes.body.status).toBe('ACCEPTED');
    expect(acceptRes.body.taDecisionReason).toContain('only std::swap');

    // 6) TA 1 REJECTS C2 appeal -> keeps deduction & records mandatory reason
    const rejectRes = await request(app.getHttpServer())
      .patch(`/v1/labs/${labId}/appeals/${appealC2Id}`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({
        decision: 'REJECTED',
        reason: 'No divide-and-conquer merge step exists in the submitted code.',
      })
      .expect(200);
    expect(rejectRes.body.status).toBe('REJECTED');

    // 7) FAQ-14: Rejected appeal CANNOT be reopened by student OR re-decided via appeal endpoint
    const reopenRes = await request(app.getHttpServer())
      .post(`/labs/${labId}/submissions/${subId}/findings/${fndC2}/appeals`)
      .set('Authorization', `Bearer ${student1Token}`)
      .set('Content-Type', 'application/json')
      .send({ reason: 'Trying to reopen rejected appeal.' })
      .expect(409);
    expect(reopenRes.body.type).toBe('https://leetkob.edu.vn/errors/appeal-already-exists');

    const reResolveRes = await request(app.getHttpServer())
      .patch(`/labs/${labId}/appeals/${appealC2Id}`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({ decision: 'ACCEPTED', reason: 'Trying to re-decide.' })
      .expect(409);
    expect(reResolveRes.body.type).toBe('https://leetkob.edu.vn/errors/appeal-already-resolved');

    // 8) Student sees updated finalScore (10 - 4 = 6), only C2 in deductions[], and both resolved appeals with TA reasons
    const postResult = await request(app.getHttpServer())
      .get(`/labs/${labId}/submissions/${subId}`)
      .set('Authorization', `Bearer ${student1Token}`)
      .expect(200);
    expect(postResult.body.finalScore).toBe(6);
    expect(postResult.body.deductions).toHaveLength(1);
    expect(postResult.body.deductions[0].constraintCode).toBe('C2');
    expect(postResult.body.deductions[0].findingId).toBe(fndC2);
    expect(postResult.body.appeals).toHaveLength(2);
    expect(postResult.body.appeals.find((a: { id: string }) => a.id === appealC1Id)?.status).toBe(
      'ACCEPTED',
    );
    expect(postResult.body.appeals.find((a: { id: string }) => a.id === appealC2Id)?.status).toBe(
      'REJECTED',
    );

    // Verify audit logs captured both SUBMIT_GRADE_APPEAL and RESOLVE_GRADE_APPEAL
    const auditLogs = submissionStore.getAuditLogs().filter((l) => l.labId === labId);
    expect(auditLogs.filter((l) => l.action === 'SUBMIT_GRADE_APPEAL')).toHaveLength(2);
    expect(auditLogs.filter((l) => l.action === 'RESOLVE_GRADE_APPEAL')).toHaveLength(2);
  });

  it('blocks appeals submitted more than 7 days after publishedAt (FAQ-13)', async () => {
    const ta1Token = await login('ta1', 'ta123');
    const student1Token = await login('student1', 'student123');

    const labRes = await request(app.getHttpServer())
      .post('/labs')
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({
        classId: 'class_cs101',
        title: 'Expired Appeal Window Lab',
        statement: 'Sort array.',
        deadline: '2020-01-01T00:00:00.000Z',
        testCases: [{ id: 'tc1', input: '1\n', expectedOutput: '1\n', isHidden: true }],
        constraints: [{ id: 'C1', text: 'Do not call `std::sort`.', deduction: 3 }],
      })
      .expect(201);
    const labId = labRes.body.id as string;

    const lab = labsStore.getLab(labId)!;
    // Temporarily open deadline to submit, then backdate publishedAt to 8 days ago
    labsStore.saveLab({ ...lab, deadline: '2099-01-01T00:00:00.000Z' });
    const subRes = await request(app.getHttpServer())
      .post(`/labs/${labId}/submissions`)
      .set('Authorization', `Bearer ${student1Token}`)
      .set('Idempotency-Key', randomUUID())
      .set('Content-Type', 'application/json')
      .send({ code: '#include <algorithm>\nint main() { return 0; }' })
      .expect(201);
    const subId = subRes.body.id as string;

    await submissionStore.recordJudgeResultAsync({
      submissionId: subId,
      overallVerdict: 'AC',
      compileOutput: null,
      testResults: [{ ordinal: 1, verdict: 'AC', timeMs: 5, memoryKb: 2048 }],
      maxTimeMs: 5,
      maxMemoryKb: 2048,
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
          evidence: [{ line: 1, text: '#include <algorithm>' }],
          reason: 'AST violation',
        },
      ],
      callLogs: [],
    });
    await request(app.getHttpServer())
      .patch(`/labs/${labId}/submissions/${subId}/findings/fnd_${subId}_C1`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({
        decision: 'VIOLATION',
        deduction: 3,
        evidence: [{ line: 1, text: '#include <algorithm>' }],
        reason: 'Confirmed.',
      })
      .expect(200);

    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString();
    labsStore.saveLab({
      ...labsStore.getLab(labId)!,
      deadline: '2020-01-01T00:00:00.000Z',
      isPublished: true,
      publishedAt: eightDaysAgo,
    });

    const expiredRes = await request(app.getHttpServer())
      .post(`/labs/${labId}/submissions/${subId}/findings/fnd_${subId}_C1/appeals`)
      .set('Authorization', `Bearer ${student1Token}`)
      .set('Content-Type', 'application/json')
      .send({ reason: 'Appeal submitted on day 8.' })
      .expect(409);
    expect(expiredRes.body.type).toBe('https://leetkob.edu.vn/errors/appeal-window-expired');
  });

  it('returns resolvedByName, resolvedAt, and taDecisionReason across student/TA endpoints and enforces PA#5 Criterion 2 walkthrough errors', async () => {
    const ta1Token = await login('ta1', 'ta123');
    const student1Token = await login('student1', 'student123');
    const student2Token = await login('student2', 'student123');

    const labRes = await request(app.getHttpServer())
      .post('/labs')
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({
        classId: 'class_cs101',
        title: 'PA5 Criterion 2 Walkthrough Lab',
        statement: 'Implement merge sort without calling std::sort.',
        deadline: '2099-12-31T23:59:59.000Z',
        testCases: [{ id: 'tc1', input: '3\n3 1 2\n', expectedOutput: '1 2 3\n', isHidden: true }],
        constraints: [
          { id: 'C1', text: 'Do not call `std::sort`.', deduction: 3 },
          { id: 'C2', text: 'Sort with a merge sort you wrote yourself.', deduction: 4 },
        ],
      })
      .expect(201);
    const labId = labRes.body.id as string;

    // Student 1 compliant submission, Student 2 violates both C1 and C2
    const sub1Res = await request(app.getHttpServer())
      .post(`/labs/${labId}/submissions`)
      .set('Authorization', `Bearer ${student1Token}`)
      .set('Idempotency-Key', randomUUID())
      .set('Content-Type', 'application/json')
      .send({ code: 'int main() { return 0; }' })
      .expect(201);
    const sub2Res = await request(app.getHttpServer())
      .post(`/labs/${labId}/submissions`)
      .set('Authorization', `Bearer ${student2Token}`)
      .set('Idempotency-Key', randomUUID())
      .set('Content-Type', 'application/json')
      .send({ code: '#include <algorithm>\nint main() { return 0; }' })
      .expect(201);
    const sub1Id = sub1Res.body.id as string;
    const sub2Id = sub2Res.body.id as string;

    for (const submissionId of [sub1Id, sub2Id]) {
      await submissionStore.recordJudgeResultAsync({
        submissionId,
        overallVerdict: 'AC',
        compileOutput: null,
        testResults: [{ ordinal: 1, verdict: 'AC', timeMs: 10, memoryKb: 2048 }],
        maxTimeMs: 10,
        maxMemoryKb: 2048,
        judgedAt: new Date().toISOString(),
      });
    }

    await submissionStore.recordCheckerResultAsync({
      submissionId: sub1Id,
      labId,
      findings: [
        {
          constraintCode: 'C1',
          source: 'HARD_RULE',
          verdict: 'pass',
          unsureReason: null,
          evidence: [],
          reason: null,
        },
        {
          constraintCode: 'C2',
          source: 'LLM',
          verdict: 'pass',
          unsureReason: null,
          evidence: [],
          reason: 'Valid merge sort.',
        },
      ],
      callLogs: [],
    });
    await submissionStore.recordCheckerResultAsync({
      submissionId: sub2Id,
      labId,
      findings: [
        {
          constraintCode: 'C1',
          source: 'HARD_RULE',
          verdict: 'violation',
          unsureReason: null,
          evidence: [{ line: 1, text: '#include <algorithm>' }],
          reason: 'Uses forbidden library sort.',
        },
        {
          constraintCode: 'C2',
          source: 'LLM',
          verdict: 'violation',
          unsureReason: null,
          evidence: [{ line: 2, text: 'int main() { return 0; }' }],
          reason: 'Missing custom merge sort.',
        },
      ],
      callLogs: [],
    });

    const fndC1 = `fnd_${sub2Id}_C1`;
    const fndC2 = `fnd_${sub2Id}_C2`;

    // Step 2: Early appeal before Publish MUST fail with RFC 9457 409 lab-not-published
    const earlyAppeal = await request(app.getHttpServer())
      .post(`/labs/${labId}/submissions/${sub2Id}/findings/${fndC1}/appeals`)
      .set('Authorization', `Bearer ${student2Token}`)
      .set('Content-Type', 'application/json')
      .send({ reason: 'Trying to appeal before lab grades are published.' })
      .expect(409);
    expect(earlyAppeal.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(earlyAppeal.body.type).toBe('https://leetkob.edu.vn/errors/lab-not-published');

    // Step 3: TA resolves review queue (including any 10% sampled pass) and publishes after deadline
    const queueRes = await request(app.getHttpServer())
      .get(`/labs/${labId}/review-queue?scope=counted`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .expect(200);
    for (const item of queueRes.body.items as Array<{
      findingId: string;
      submissionId: string;
      constraintCode: string;
      verdict: string;
      reviewStatus: string;
      configuredDeduction: number;
    }>) {
      if (item.reviewStatus !== 'PENDING_REVIEW') continue;
      const isViolation = item.submissionId === sub2Id;
      await request(app.getHttpServer())
        .patch(`/labs/${labId}/submissions/${item.submissionId}/findings/${item.findingId}`)
        .set('Authorization', `Bearer ${ta1Token}`)
        .set('Content-Type', 'application/json')
        .send(
          isViolation
            ? {
                decision: 'VIOLATION',
                deduction: item.configuredDeduction,
                evidence: [{ line: 1, text: '#include <algorithm>' }],
                reason: `Confirmed ${item.constraintCode} violation.`,
              }
            : { decision: 'PASS', deduction: 0, reason: 'Sampled pass verified.' },
        )
        .expect(200);
    }

    const lab = labsStore.getLab(labId)!;
    labsStore.saveLab({ ...lab, deadline: '2020-01-01T00:00:00.000Z' });
    await request(app.getHttpServer())
      .post(`/labs/${labId}/publish`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .expect(200);

    // Step 5: Student 2 appeals C1 & C2; PENDING appeals have resolvedByName === null
    const apl1Create = await request(app.getHttpServer())
      .post(`/labs/${labId}/submissions/${sub2Id}/findings/${fndC1}/appeals`)
      .set('Authorization', `Bearer ${student2Token}`)
      .set('Content-Type', 'application/json')
      .send({ reason: 'Requesting TA review for C1 deduction.' })
      .expect(201);
    expect(apl1Create.body.resolvedBy).toBeNull();
    expect(apl1Create.body.resolvedByName).toBeNull();

    const apl2Create = await request(app.getHttpServer())
      .post(`/labs/${labId}/submissions/${sub2Id}/findings/${fndC2}/appeals`)
      .set('Authorization', `Bearer ${student2Token}`)
      .set('Content-Type', 'application/json')
      .send({ reason: 'My merge sort helper is implemented iteratively.' })
      .expect(201);
    expect(apl2Create.body.resolvedByName).toBeNull();

    // TA rejects C1 with reason and accepts C2 with reason
    const rejectRes = await request(app.getHttpServer())
      .patch(`/labs/${labId}/appeals/${apl1Create.body.id as string}`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({ decision: 'REJECTED', reason: 'Direct std::sort call verified on line 1.' })
      .expect(200);
    expect(rejectRes.body.resolvedBy).toBe('usr_ta_01');
    expect(rejectRes.body.resolvedByName).toBe('TA Nguyễn Minh Tuấn');
    expect(rejectRes.body.resolvedAt).toEqual(expect.any(String));
    expect(rejectRes.body.taDecisionReason).toBe('Direct std::sort call verified on line 1.');

    const acceptRes = await request(app.getHttpServer())
      .patch(`/labs/${labId}/appeals/${apl2Create.body.id as string}`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({ decision: 'ACCEPTED', reason: 'Bottom-up merge sort confirmed on re-inspection.' })
      .expect(200);
    expect(acceptRes.body.resolvedBy).toBe('usr_ta_01');
    expect(acceptRes.body.resolvedByName).toBe('TA Nguyễn Minh Tuấn');
    expect(acceptRes.body.resolvedAt).toEqual(expect.any(String));

    // TA list endpoint and Student result endpoint both return resolvedByName + resolvedAt + taDecisionReason
    const taAppeals = await request(app.getHttpServer())
      .get(`/labs/${labId}/appeals`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .expect(200);
    expect(taAppeals.body.appeals).toHaveLength(2);
    for (const item of taAppeals.body.appeals as Array<{
      resolvedByName: string | null;
      resolvedAt: string | null;
      taDecisionReason: string | null;
    }>) {
      expect(item.resolvedByName).toBe('TA Nguyễn Minh Tuấn');
      expect(item.resolvedAt).toEqual(expect.any(String));
      expect(item.taDecisionReason).toEqual(expect.any(String));
    }

    const stu2Result = await request(app.getHttpServer())
      .get(`/labs/${labId}/submissions/${sub2Id}`)
      .set('Authorization', `Bearer ${student2Token}`)
      .expect(200);
    expect(stu2Result.body.finalScore).toBe(7); // 10 - 3 (C2 deduction removed)
    expect(stu2Result.body.appeals).toHaveLength(2);
    const rejectedAppeal = stu2Result.body.appeals.find(
      (a: { id: string }) => a.id === apl1Create.body.id,
    );
    const acceptedAppeal = stu2Result.body.appeals.find(
      (a: { id: string }) => a.id === apl2Create.body.id,
    );
    expect(rejectedAppeal.resolvedByName).toBe('TA Nguyễn Minh Tuấn');
    expect(rejectedAppeal.resolvedAt).toEqual(expect.any(String));
    expect(rejectedAppeal.taDecisionReason).toBe('Direct std::sort call verified on line 1.');
    expect(acceptedAppeal.resolvedByName).toBe('TA Nguyễn Minh Tuấn');
    expect(acceptedAppeal.resolvedAt).toEqual(expect.any(String));
    expect(acceptedAppeal.taDecisionReason).toBe(
      'Bottom-up merge sort confirmed on re-inspection.',
    );

    // Step 5 (FAQ-12): TA can still override score manually after rejected appeal
    const manualRes = await request(app.getHttpServer())
      .patch(`/labs/${labId}/submissions/${sub2Id}/manual-score`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({ score: 8, reason: 'Post-publish manual adjustment per FAQ-12.' })
      .expect(200);
    expect(manualRes.body.finalScore).toBe(8);

    // Step 6: Student 1 trying to appeal Student 2's submission MUST fail with RFC 9457 403 Forbidden
    const crossStudentAppeal = await request(app.getHttpServer())
      .post(`/labs/${labId}/submissions/${sub2Id}/findings/${fndC1}/appeals`)
      .set('Authorization', `Bearer ${student1Token}`)
      .set('Content-Type', 'application/json')
      .send({ reason: 'Cross-student appeal attempt.' })
      .expect(403);
    expect(crossStudentAppeal.headers['content-type']).toMatch(/application\/problem\+json/);
    expect(crossStudentAppeal.body.type).toBe('https://leetkob.edu.vn/errors/forbidden');
  });
});
