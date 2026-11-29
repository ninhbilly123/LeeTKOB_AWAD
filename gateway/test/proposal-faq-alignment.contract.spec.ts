import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createTestApp } from './support/test-app';
import { submissionStore } from './support/submissions.fixtures';

describe('Proposal / FAQ / PA#2 Alignment Contracts (AC1, AC2, AC3, AC5)', () => {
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

  it('AC1: POST /classes/:classId/labs preserves constraint code, checkType, banPatterns, testCase ordinal, and openedAt', async () => {
    const ta1Token = await login('ta1', 'ta123');
    const student1Token = await login('student1', 'student123');

    const created = await request(app.getHttpServer())
      .post('/classes/class_cs101/labs')
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({
        title: 'Merge Sort Metadata Round-Trip',
        statement: 'Implement recursive merge sort.',
        openedAt: '2026-11-01T00:00:00.000Z',
        deadline: '2099-12-31T23:59:59.000Z',
        cpuTimeLimitSec: 2,
        memoryLimitMb: 256,
        testCases: [
          {
            id: 'tc_1',
            ordinal: 1,
            input: '3\n3 1 2\n',
            expectedOutput: '1 2 3\n',
            isHidden: false,
          },
          { id: 'tc_2', ordinal: 2, input: '2\n9 4\n', expectedOutput: '4 9\n', isHidden: true },
        ],
        constraints: [
          {
            id: 'C1',
            code: 'NO_STD_SORT',
            checkType: 'HARD_RULE',
            text: 'Do not call `std::sort` or `qsort`.',
            banPatterns: ['std::sort', 'qsort'],
            deduction: 3,
          },
          {
            id: 'C2',
            code: 'MERGE_RECURSIVE',
            checkType: 'LLM',
            text: 'Implement recursive divide-and-conquer merge sort.',
            deduction: 4,
          },
        ],
      })
      .expect(201);

    expect(created.body.openedAt).toBe('2026-11-01T00:00:00.000Z');
    expect(created.body.testCases[0].ordinal).toBe(1);
    expect(created.body.testCases[1].ordinal).toBe(2);
    expect(created.body.constraints[0]).toMatchObject({
      id: 'C1',
      code: 'NO_STD_SORT',
      checkType: 'HARD_RULE',
      banPatterns: ['std::sort', 'qsort'],
      deduction: 3,
    });
    expect(created.body.constraints[1]).toMatchObject({
      id: 'C2',
      code: 'MERGE_RECURSIVE',
      checkType: 'LLM',
      deduction: 4,
    });

    // Student view MUST strip hidden test cases & banPatterns while preserving code & reviewNotice
    const studentView = await request(app.getHttpServer())
      .get(`/labs/${created.body.id as string}`)
      .set('Authorization', `Bearer ${student1Token}`)
      .expect(200);

    expect(studentView.body.testCases).toHaveLength(1);
    expect(studentView.body.testCases[0].ordinal).toBe(1);
    expect(studentView.body.constraints[0].code).toBe('NO_STD_SORT');
    expect(studentView.body.constraints[0].banPatterns).toBeUndefined();
    expect(studentView.body.reviewNotice).toContain('TA');
  });

  it('AC2: POST /labs/:labId/submissions rejects future openedAt with 409 lab-not-open and zero side effects', async () => {
    const ta1Token = await login('ta1', 'ta123');
    const student1Token = await login('student1', 'student123');

    const futureLab = await request(app.getHttpServer())
      .post('/classes/class_cs101/labs')
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({
        title: 'Future Opening Lab',
        statement: 'Opens next year.',
        openedAt: '2099-01-01T00:00:00.000Z',
        deadline: '2099-12-31T23:59:59.000Z',
        testCases: [{ id: 'tc_1', input: '1\n', expectedOutput: '1\n', isHidden: false }],
        constraints: [{ id: 'C1', text: 'Do not call `std::sort`.', deduction: 3 }],
      })
      .expect(201);

    const rejected = await request(app.getHttpServer())
      .post(`/labs/${futureLab.body.id as string}/submissions`)
      .set('Authorization', `Bearer ${student1Token}`)
      .set('Idempotency-Key', randomUUID())
      .set('Content-Type', 'application/json')
      .send({ code: 'int main() { return 0; }' })
      .expect(409);

    expect(rejected.headers['content-type']).toContain('application/problem+json');
    expect(rejected.body.type).toBe('https://leetkob.edu.vn/errors/lab-not-open');

    // Zero side effects: no submission row persisted
    const subs = await request(app.getHttpServer())
      .get(`/labs/${futureLab.body.id as string}/submissions`)
      .set('Authorization', `Bearer ${student1Token}`)
      .expect(200);
    expect(subs.body.submissions).toHaveLength(0);
  });

  it('AC3: auto-generates inviteCode, supports STUDENT POST /classes/join (case-insensitive) and TA/ADMIN POST /classes/:id/enrollments', async () => {
    const adminToken = await login('admin', 'admin123');
    const ta1Token = await login('ta1', 'ta123');
    const ta2Token = await login('ta2', 'ta123');
    const student1Token = await login('student1', 'student123');
    const student2Token = await login('student2', 'student123');

    // 1. Admin creates a class with multiple TAs -> auto-generates inviteCode (LK-XXXXXX)
    const createdClass = await request(app.getHttpServer())
      .post('/classes')
      .set('Authorization', `Bearer ${adminToken}`)
      .set('Content-Type', 'application/json')
      .send({
        code: 'CSC10002-24CLC3',
        name: 'Kỹ thuật lập trình — Nhóm 3',
        term: 'HK1 2026-2027',
        taIds: ['usr_ta_01', 'usr_ta_02'],
      })
      .expect(201);

    const inviteCode = createdClass.body.inviteCode as string;
    expect(inviteCode).toMatch(/^LK-[A-Z0-9]{6}$/);
    expect(createdClass.body.taIds).toEqual(['usr_ta_01', 'usr_ta_02']);

    // 2. TA cannot call POST /classes/join (403); unknown code returns 404
    await request(app.getHttpServer())
      .post('/classes/join')
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({ inviteCode })
      .expect(403);

    await request(app.getHttpServer())
      .post('/classes/join')
      .set('Authorization', `Bearer ${student1Token}`)
      .set('Content-Type', 'application/json')
      .send({ inviteCode: 'LK-NOPE99' })
      .expect(404);

    // 3. Student 1 joins via lowercase inviteCode -> succeeds & unlocks GET /classes/:id/labs
    const joined = await request(app.getHttpServer())
      .post('/classes/join')
      .set('Authorization', `Bearer ${student1Token}`)
      .set('Content-Type', 'application/json')
      .send({ inviteCode: inviteCode.toLowerCase() })
      .expect(200);

    expect(joined.body.id).toBe(createdClass.body.id);
    expect(joined.body.studentCount).toBe(1);

    await request(app.getHttpServer())
      .get(`/classes/${createdClass.body.id as string}/labs`)
      .set('Authorization', `Bearer ${student1Token}`)
      .expect(200);

    // 4. Owning TA batch-enrolls Student 2 by email + unknown identifier; Student cannot enroll (403)
    await request(app.getHttpServer())
      .post(`/classes/${createdClass.body.id as string}/enrollments`)
      .set('Authorization', `Bearer ${student1Token}`)
      .set('Content-Type', 'application/json')
      .send({ identifiers: ['student2@leetkob.edu.vn'] })
      .expect(403);

    // Cross-class TA (ta1 does NOT own class_cs102) gets 403
    await request(app.getHttpServer())
      .post('/classes/class_cs102/enrollments')
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({ identifiers: ['student2'] })
      .expect(403);

    const enrolled = await request(app.getHttpServer())
      .post(`/classes/${createdClass.body.id as string}/enrollments`)
      .set('Authorization', `Bearer ${ta2Token}`)
      .set('Content-Type', 'application/json')
      .send({
        identifiers: ['student2@leetkob.edu.vn', 'student1', 'ghost@leetkob.edu.vn'],
      })
      .expect(200);

    expect(enrolled.body.enrolledCount).toBe(2);
    expect(enrolled.body.enrolledStudentIds).toEqual(
      expect.arrayContaining(['std_23120244', 'std_second_student']),
    );
    expect(enrolled.body.unknownIdentifiers).toEqual(['ghost@leetkob.edu.vn']);

    await request(app.getHttpServer())
      .get(`/classes/${createdClass.body.id as string}/labs`)
      .set('Authorization', `Bearer ${student2Token}`)
      .expect(200);
  });

  it('AC5: enforces FAQ-11 reason on custom deduction override AND bulk-approves ONLY HARD_RULE violations (never LLM or unsure)', async () => {
    const ta1Token = await login('ta1', 'ta123');
    const student1Token = await login('student1', 'student123');
    const student2Token = await login('student2', 'student123');

    const labRes = await request(app.getHttpServer())
      .post('/classes/class_cs101/labs')
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({
        title: 'Bulk Hard-Rule & Custom Deduction Lab',
        statement: 'Do not call std::sort and implement merge sort.',
        deadline: '2099-12-31T23:59:59.000Z',
        testCases: [{ id: 'tc_1', input: '1\n', expectedOutput: '1\n', isHidden: false }],
        constraints: [
          {
            id: 'C1',
            code: 'C1',
            checkType: 'HARD_RULE',
            text: 'Do not call `std::sort`.',
            deduction: 3,
          },
          { id: 'C2', code: 'C2', checkType: 'LLM', text: 'Use merge sort.', deduction: 4 },
        ],
      })
      .expect(201);
    const labId = labRes.body.id as string;

    const sub1Res = await request(app.getHttpServer())
      .post(`/labs/${labId}/submissions`)
      .set('Authorization', `Bearer ${student1Token}`)
      .set('Idempotency-Key', randomUUID())
      .set('Content-Type', 'application/json')
      .send({ code: '#include <algorithm>\nint main() { std::sort(a, a+n); return 0; }' })
      .expect(201);
    const sub1Id = sub1Res.body.id as string;

    const sub2Res = await request(app.getHttpServer())
      .post(`/labs/${labId}/submissions`)
      .set('Authorization', `Bearer ${student2Token}`)
      .set('Idempotency-Key', randomUUID())
      .set('Content-Type', 'application/json')
      .send({ code: 'int main() { /* bubble sort */ return 0; }' })
      .expect(201);
    const sub2Id = sub2Res.body.id as string;

    for (const subId of [sub1Id, sub2Id]) {
      await submissionStore.recordJudgeResultAsync({
        submissionId: subId,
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
          verdict: 'violation',
          unsureReason: null,
          evidence: [{ line: 2, text: 'int main() { std::sort(a, a+n); return 0; }' }],
          reason: 'AST found std::sort.',
        },
        {
          constraintCode: 'C2',
          source: 'LLM',
          verdict: 'unsure',
          unsureReason: 'TIMEOUT',
          evidence: [],
          reason: 'Model timeout.',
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
          verdict: 'pass',
          unsureReason: null,
          evidence: [],
          reason: null,
        },
        {
          constraintCode: 'C2',
          source: 'LLM',
          verdict: 'violation',
          unsureReason: null,
          evidence: [{ line: 1, text: 'int main() { /* bubble sort */ return 0; }' }],
          reason: 'LLM thinks bubble sort.',
        },
      ],
      callLogs: [],
    });

    // 1. Bulk-approve HARD_RULE violations -> MUST approve ONLY sub1 C1 (HARD_RULE violation), NEVER sub1 C2 (unsure) or sub2 C2 (LLM violation)!
    const bulkRes = await request(app.getHttpServer())
      .post(`/labs/${labId}/review-queue/bulk-approve-hard-rule`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({ reason: 'Confirmed deterministic AST std::sort violations.' })
      .expect(200);

    expect(bulkRes.body.approvedCount).toBe(1);
    expect(bulkRes.body.findingIds).toHaveLength(1);

    const sub1Detail = await request(app.getHttpServer())
      .get(`/submissions/${sub1Id}`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .expect(200);
    const sub1C1 = sub1Detail.body.findings.find(
      (f: { constraintCode: string }) => f.constraintCode === 'C1',
    );
    const sub1C2 = sub1Detail.body.findings.find(
      (f: { constraintCode: string }) => f.constraintCode === 'C2',
    );
    expect(sub1C1.reviewStatus).toBe('APPROVED_VIOLATION');
    expect(sub1C1.taDeduction).toBe(3);
    expect(sub1C2.reviewStatus).toBe('PENDING_REVIEW');

    const sub2Detail = await request(app.getHttpServer())
      .get(`/submissions/${sub2Id}`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .expect(200);
    const sub2C2 = sub2Detail.body.findings.find(
      (f: { constraintCode: string }) => f.constraintCode === 'C2',
    );
    expect(sub2C2.reviewStatus).toBe('PENDING_REVIEW');

    // 2. FAQ-11: Changing deduction (4 -> 2) WITHOUT reason MUST fail with 400
    await request(app.getHttpServer())
      .patch(`/labs/${labId}/submissions/${sub2Id}/findings/${sub2C2.findingId as string}`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({
        decision: 'VIOLATION',
        deduction: 2,
        evidence: [{ line: 1, text: 'int main() { /* bubble sort */ return 0; }' }],
        reason: '   ',
      })
      .expect(400);

    // 3. FAQ-11: Changing deduction (4 -> 2) WITH non-empty reason succeeds (200)
    const updated = await request(app.getHttpServer())
      .patch(`/labs/${labId}/submissions/${sub2Id}/findings/${sub2C2.findingId as string}`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({
        decision: 'VIOLATION',
        deduction: 2,
        evidence: [{ line: 1, text: 'int main() { /* bubble sort */ return 0; }' }],
        reason: 'Partial credit for iterative attempt.',
      })
      .expect(200);

    expect(updated.body.taDeduction).toBe(2);
    expect(updated.body.taReason).toBe('Partial credit for iterative attempt.');
  });
});
