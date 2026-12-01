import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createTestApp } from './support/test-app';
import { labsStore, submissionStore } from './support/submissions.fixtures';

describe('PA#3 Rubric Invariants: Syllabus Rule, FAQ-02/08/10/11/12 & Score Floor', () => {
  let app: INestApplication;

  async function login(username: string, password: string): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/auth/login')
      .set('Content-Type', 'application/json')
      .send({ username, password })
      .expect(200);
    return res.body.accessToken as string;
  }

  async function createLab(
    taToken: string,
    overrides: Partial<{
      title: string;
      deadline: string;
      constraints: Array<{ id: string; text: string; deduction: number }>;
    }> = {},
  ): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/labs')
      .set('Authorization', `Bearer ${taToken}`)
      .set('Content-Type', 'application/json')
      .send({
        classId: 'class_cs101',
        title: overrides.title ?? 'PA#3 Invariant Lab',
        statement: 'Implement merge sort cleanly.',
        deadline: overrides.deadline ?? '2099-12-31T23:59:59.000Z',
        testCases: [
          {
            id: 'tc_sample',
            input: 'SAMPLE_SECRET_IN_123\n',
            expectedOutput: 'SAMPLE_SECRET_OUT_456\n',
            isHidden: false,
          },
          {
            id: 'tc_hidden',
            input: 'HIDDEN_INPUT_SENTINEL_789\n',
            expectedOutput: 'HIDDEN_OUTPUT_SENTINEL_999\n',
            isHidden: true,
          },
        ],
        constraints: overrides.constraints ?? [
          { id: 'C1', text: 'Do not call `std::sort`.', deduction: 3 },
          { id: 'C2', text: 'Implement merge sort yourself.', deduction: 4 },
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

  it('UT-GW-01: Syllabus Rule negative JSON sweep across all Student read endpoints before Publish (FAQ-02, FAQ-08)', async () => {
    const ta1Token = await login('ta1', 'ta123');
    const student1Token = await login('student1', 'student123');

    const labId = await createLab(ta1Token);
    const subId = await submitCode(
      labId,
      student1Token,
      '#include <algorithm>\nint main() { std::sort(a, a+n); return 0; }',
    );

    await submissionStore.recordJudgeResultAsync({
      submissionId: subId,
      overallVerdict: 'AC',
      compileOutput: null,
      testResults: [
        { ordinal: 1, verdict: 'AC', timeMs: 10, memoryKb: 2048 },
        { ordinal: 2, verdict: 'AC', timeMs: 11, memoryKb: 2100 },
      ],
      maxTimeMs: 11,
      maxMemoryKb: 2100,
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
          evidence: [{ line: 2, text: 'EVIDENCE_SENTINEL_STD_SORT' }],
          reason: 'REASON_SENTINEL_HARD_RULE',
        },
        {
          constraintCode: 'C2',
          source: 'LLM',
          verdict: 'unsure',
          unsureReason: 'TIMEOUT',
          evidence: [],
          reason: 'REASON_SENTINEL_TIMEOUT',
        },
      ],
      callLogs: [],
    });

    const labView = await request(app.getHttpServer())
      .get(`/labs/${labId}`)
      .set('Authorization', `Bearer ${student1Token}`)
      .expect(200);
    const labJson = JSON.stringify(labView.body);
    expect(labJson).not.toContain('HIDDEN_INPUT_SENTINEL_789');
    expect(labJson).not.toContain('HIDDEN_OUTPUT_SENTINEL_999');
    expect(labJson).not.toContain('banPatterns');

    const subDetail = await request(app.getHttpServer())
      .get(`/labs/${labId}/submissions/${subId}`)
      .set('Authorization', `Bearer ${student1Token}`)
      .expect(200);
    const listMine = await request(app.getHttpServer())
      .get(`/labs/${labId}/submissions`)
      .set('Authorization', `Bearer ${student1Token}`)
      .expect(200);

    for (const payload of [subDetail.body, listMine.body]) {
      const serialized = JSON.stringify(payload);
      expect(serialized).not.toContain('SAMPLE_SECRET_IN_123');
      expect(serialized).not.toContain('SAMPLE_SECRET_OUT_456');
      expect(serialized).not.toContain('HIDDEN_INPUT_SENTINEL_789');
      expect(serialized).not.toContain('HIDDEN_OUTPUT_SENTINEL_999');
      expect(serialized).not.toContain('EVIDENCE_SENTINEL_STD_SORT');
      expect(serialized).not.toContain('REASON_SENTINEL_HARD_RULE');
      expect(serialized).not.toContain('REASON_SENTINEL_TIMEOUT');
      expect(serialized).not.toContain('unsureReason');
      expect(serialized).not.toContain('HARD_RULE');
      expect(serialized).not.toContain('isSampledPass');
      expect(serialized).not.toContain('finalScore');
    }
  });

  it('UT-GW-02: FAQ-02 counting submission AC -> WA -> AC updates TA counted queue and rebalances 10% pass sample (FAQ-10)', async () => {
    const ta1Token = await login('ta1', 'ta123');
    const student1Token = await login('student1', 'student123');
    const student2Token = await login('student2', 'student123');

    const labId = await createLab(ta1Token, {
      constraints: [{ id: 'C1', text: 'Do not call `std::sort`.', deduction: 3 }],
    });

    // Student 1 submits AC #1 (pass -> enters 10% pass sample since it's the only pass)
    const sub1Ac = await submitCode(labId, student1Token, 'int main() { /* v1 */ return 0; }');
    await submissionStore.recordJudgeResultAsync({
      submissionId: sub1Ac,
      overallVerdict: 'AC',
      compileOutput: null,
      testResults: [{ ordinal: 1, verdict: 'AC', timeMs: 5, memoryKb: 1024 }],
      maxTimeMs: 5,
      maxMemoryKb: 1024,
      judgedAt: new Date().toISOString(),
    });
    await submissionStore.recordCheckerResultAsync({
      submissionId: sub1Ac,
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
      ],
      callLogs: [],
    });

    // Student 2 submits AC (pass)
    const sub2Ac = await submitCode(labId, student2Token, 'int main() { /* s2 */ return 0; }');
    await submissionStore.recordJudgeResultAsync({
      submissionId: sub2Ac,
      overallVerdict: 'AC',
      compileOutput: null,
      testResults: [{ ordinal: 1, verdict: 'AC', timeMs: 5, memoryKb: 1024 }],
      maxTimeMs: 5,
      maxMemoryKb: 1024,
      judgedAt: new Date().toISOString(),
    });
    await submissionStore.recordCheckerResultAsync({
      submissionId: sub2Ac,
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
      ],
      callLogs: [],
    });

    // Student 1 resubmits WA #2 -> supersedes AC #1 as counting submission (FAQ-02)
    const sub1Wa = await submitCode(labId, student1Token, 'int main() { /* wa */ return 0; }');
    await submissionStore.recordJudgeResultAsync({
      submissionId: sub1Wa,
      overallVerdict: 'WA',
      compileOutput: null,
      testResults: [{ ordinal: 1, verdict: 'WA', timeMs: 5, memoryKb: 1024 }],
      maxTimeMs: 5,
      maxMemoryKb: 1024,
      judgedAt: new Date().toISOString(),
    });

    const queueAfterWa = await request(app.getHttpServer())
      .get(`/labs/${labId}/review-queue?scope=counted`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .expect(200);

    // AC #1 is no longer counting; WA #2 is not checked; Student 2's AC pass is now sampled (ceil(0.1 * 1) = 1)
    expect(queueAfterWa.body.items).toHaveLength(1);
    expect(queueAfterWa.body.items[0].submissionId).toBe(sub2Ac);
    expect(queueAfterWa.body.items[0].isSampledPass).toBe(true);

    // Student 1 resubmits AC #3 with violation -> enters counted queue immediately
    const sub1Ac3 = await submitCode(labId, student1Token, 'int main() { std::sort(); return 0; }');
    await submissionStore.recordJudgeResultAsync({
      submissionId: sub1Ac3,
      overallVerdict: 'AC',
      compileOutput: null,
      testResults: [{ ordinal: 1, verdict: 'AC', timeMs: 5, memoryKb: 1024 }],
      maxTimeMs: 5,
      maxMemoryKb: 1024,
      judgedAt: new Date().toISOString(),
    });
    await submissionStore.recordCheckerResultAsync({
      submissionId: sub1Ac3,
      labId,
      findings: [
        {
          constraintCode: 'C1',
          source: 'HARD_RULE',
          verdict: 'violation',
          unsureReason: null,
          evidence: [{ line: 1, text: 'int main() { std::sort(); return 0; }' }],
          reason: 'Banned std::sort',
        },
      ],
      callLogs: [],
    });

    const queueAfterAc3 = await request(app.getHttpServer())
      .get(`/labs/${labId}/review-queue?scope=counted`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .expect(200);

    const queuedIds = (queueAfterAc3.body.items as Array<{ submissionId: string }>).map(
      (i) => i.submissionId,
    );
    expect(queuedIds).toContain(sub1Ac3);
    expect(queuedIds).not.toContain(sub1Ac);
    expect(queuedIds).not.toContain(sub1Wa);
  });

  it('UT-GW-03 & UT-GW-04: FAQ-11 score floor at 0, dismissed findings hidden post-publish, and idempotent Publish (FAQ-12)', async () => {
    const ta1Token = await login('ta1', 'ta123');
    const student1Token = await login('student1', 'student123');
    const student2Token = await login('student2', 'student123');

    const labId = await createLab(ta1Token, {
      constraints: [
        { id: 'C1', text: 'Do not call `std::sort`.', deduction: 6 },
        { id: 'C2', text: 'Implement merge sort yourself.', deduction: 6 },
      ],
    });

    // Student 1: violates BOTH C1 (6) + C2 (6) -> total 12 -> score floored at 0 (FAQ-11)
    const sub1 = await submitCode(labId, student1Token, 'int main() { std::sort(); return 0; }');
    // Student 2: C1 violation (6) approved, C2 violation dismissed (PASS) -> score = 4, dismissed C2 hidden post-publish
    const sub2 = await submitCode(labId, student2Token, 'int main() { std::sort(); return 0; }');

    for (const subId of [sub1, sub2]) {
      await submissionStore.recordJudgeResultAsync({
        submissionId: subId,
        overallVerdict: 'AC',
        compileOutput: null,
        testResults: [{ ordinal: 1, verdict: 'AC', timeMs: 6, memoryKb: 1024 }],
        maxTimeMs: 6,
        maxMemoryKb: 1024,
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
            evidence: [
              { line: 1, text: 'int main() { std::sort(); return 0; }' },
              { line: 1, text: 'std::sort();' },
            ],
            reason: 'Called std::sort.',
          },
          {
            constraintCode: 'C2',
            source: 'LLM',
            verdict: 'violation',
            unsureReason: null,
            evidence: [{ line: 1, text: 'int main() { std::sort(); return 0; }' }],
            reason: 'No merge sort.',
          },
        ],
        callLogs: [],
      });
    }

    // Move deadline into the past so Publish is gated solely on PENDING_REVIEW
    const lab = labsStore.getLab(labId)!;
    labsStore.saveLab({ ...lab, deadline: '2020-01-01T00:00:00.000Z' });

    // Publish MUST fail 409 while pending review items exist (FAQ-12)
    await request(app.getHttpServer())
      .post(`/labs/${labId}/publish`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .expect(409);
    expect(labsStore.getLab(labId)?.isPublished).toBe(false);

    // Review all 4 findings
    const s1Review = await request(app.getHttpServer())
      .get(`/labs/${labId}/submissions/${sub1}/review`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .expect(200);
    for (const f of s1Review.body.findings as Array<{
      findingId: string;
      constraintCode: string;
    }>) {
      await request(app.getHttpServer())
        .patch(`/labs/${labId}/submissions/${sub1}/findings/${f.findingId}`)
        .set('Authorization', `Bearer ${ta1Token}`)
        .set('Content-Type', 'application/json')
        .send({
          decision: 'VIOLATION',
          deduction: 6,
          evidence: [{ line: 1, text: 'int main() { std::sort(); return 0; }' }],
          reason: `Confirmed ${f.constraintCode}`,
        })
        .expect(200);
    }

    const s2Review = await request(app.getHttpServer())
      .get(`/labs/${labId}/submissions/${sub2}/review`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .expect(200);
    for (const f of s2Review.body.findings as Array<{
      findingId: string;
      constraintCode: string;
    }>) {
      await request(app.getHttpServer())
        .patch(`/labs/${labId}/submissions/${sub2}/findings/${f.findingId}`)
        .set('Authorization', `Bearer ${ta1Token}`)
        .set('Content-Type', 'application/json')
        .send(
          f.constraintCode === 'C1'
            ? {
                decision: 'VIOLATION',
                deduction: 6,
                evidence: [{ line: 1, text: 'int main() { std::sort(); return 0; }' }],
                reason: 'Confirmed C1',
              }
            : {
                decision: 'PASS',
                reason: 'DISMISSED_SENTINEL_MUST_STAY_HIDDEN',
              },
        )
        .expect(200);
    }

    // Publish twice -> idempotent (FAQ-12)
    const pub1 = await request(app.getHttpServer())
      .post(`/labs/${labId}/publish`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .expect(200);
    const pub2 = await request(app.getHttpServer())
      .post(`/labs/${labId}/publish`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .expect(200);
    expect(pub1.body.isPublished).toBe(true);
    expect(pub1.body.publishedAt).toBe(pub2.body.publishedAt);

    // Student 1: 10 - (6 + 6) floored strictly at 0
    const s1Result = await request(app.getHttpServer())
      .get(`/labs/${labId}/submissions/${sub1}`)
      .set('Authorization', `Bearer ${student1Token}`)
      .expect(200);
    expect(s1Result.body.isPublished).toBe(true);
    expect(s1Result.body.finalScore).toBe(0);
    expect(s1Result.body.deductions).toHaveLength(2);

    // Student 2: 10 - 6 = 4, and dismissed C2 finding is NEVER revealed (FAQ-08)
    const s2Result = await request(app.getHttpServer())
      .get(`/labs/${labId}/submissions/${sub2}`)
      .set('Authorization', `Bearer ${student2Token}`)
      .expect(200);
    expect(s2Result.body.isPublished).toBe(true);
    expect(s2Result.body.finalScore).toBe(4);
    expect(s2Result.body.deductions).toHaveLength(1);
    expect(s2Result.body.deductions[0].constraintCode).toBe('C1');
    expect(JSON.stringify(s2Result.body)).not.toContain('DISMISSED_SENTINEL_MUST_STAY_HIDDEN');
  });

  it('UT-GW-PA4-01: draws a random 10% pass sample (not the first ones) reproducibly with a fixed seed (FAQ-10, PA#4 Criterion 4)', async () => {
    const ta1Token = await login('ta1', 'ta123');

    const runSampleWithSeed = async (seed: number): Promise<string[]> => {
      submissionStore.resetSubmissions();
      const labId = await createLab(ta1Token, { title: `Fixed Seed Lab (${seed})` });

      // Seed 15 counting AC submissions (each with 1 pass finding -> ceil(0.10 * 15) = 2 sampled)
      for (let i = 0; i < 15; i += 1) {
        const subId = `sub_seed_${String(i).padStart(2, '0')}`;
        submissionStore.saveSubmission({
          id: subId,
          labId,
          studentId: `std_batch_${i}`,
          code: 'int main() { return 0; }',
          status: 'COMPLETED',
          overallVerdict: 'AC',
          passedTests: 2,
          totalTests: 2,
          checkerStatus: 'COMPLETED',
          isCounting: true,
          submittedAt: new Date(1700000000000 + i * 1000).toISOString(),
          idempotencyKey: randomUUID(),
        });
        submissionStore.seedFindingsForTest(subId, [
          {
            id: `fnd_seed_${String(i).padStart(2, '0')}`,
            submissionId: subId,
            labId,
            constraintId: `con_${labId}_C1`,
            constraintCode: 'C1',
            source: 'HARD_RULE',
            verdict: 'pass',
            unsureReason: null,
            evidence: [],
            reason: null,
            isSampledPass: false,
            reviewStatus: 'NOT_QUEUED',
            taDecision: null,
            taDeduction: null,
            taEvidence: null,
            taReason: null,
            reviewedBy: null,
            reviewedAt: null,
          },
        ]);
      }

      submissionStore.setPassSamplingSeed(seed);
      submissionStore.rebalanceLabPassSampleInMemory(labId);

      const queueRes = await request(app.getHttpServer())
        .get(`/labs/${labId}/review-queue?scope=counted`)
        .set('Authorization', `Bearer ${ta1Token}`)
        .expect(200);

      expect(queueRes.body.items).toHaveLength(2);
      return (queueRes.body.items as Array<{ submissionId: string }>)
        .map((item) => item.submissionId)
        .sort();
    };

    const seed42RunA = await runSampleWithSeed(42);
    const seed42RunB = await runSampleWithSeed(42);
    const seed99Run = await runSampleWithSeed(99);

    // Same fixed seed is 100% reproducible
    expect(seed42RunA).toEqual(seed42RunB);
    // Does not deterministically pick the first two submissions [00, 01]
    expect(seed42RunA).not.toEqual(['sub_seed_00', 'sub_seed_01']);
    // Different seed produces a different random sample
    expect(seed99Run).not.toEqual(seed42RunA);
  });
});
