import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createTestApp } from './support/test-app';
import { labsStore, submissionStore } from './support/submissions.fixtures';

describe('PA#4 Human Gate, Seeded 10% Pass Sampling & Cost Cap Isolation', () => {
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
    overrides: Partial<{ title: string; deadline: string }> = {},
  ): Promise<string> {
    const res = await request(app.getHttpServer())
      .post('/labs')
      .set('Authorization', `Bearer ${taToken}`)
      .set('Content-Type', 'application/json')
      .send({
        classId: 'class_cs101',
        title: overrides.title ?? 'PA#4 Human Gate Lab',
        statement: 'Implement merge sort cleanly.',
        deadline: overrides.deadline ?? '2099-12-31T23:59:59.000Z',
        testCases: [
          {
            id: 'tc_sample',
            input: '3\n3 1 2\n',
            expectedOutput: '1 2 3\n',
            isHidden: false,
          },
        ],
        constraints: [{ id: 'C2', text: 'Implement merge sort yourself.', deduction: 4 }],
      })
      .expect(201);
    return res.body.id as string;
  }

  async function seedSequentialPassSubmissions(
    taToken: string,
    count: number,
    sampleSeed: string,
  ): Promise<{ labId: string; sampledIds: string[] }> {
    submissionStore.resetSubmissions();
    const labId = await createLab(taToken, { title: `Seeded ${count} (${sampleSeed})` });
    await submissionStore.setLabSampleSeedAsync(labId, sampleSeed);

    for (let i = 1; i <= count; i += 1) {
      const subId = `sub_seq_${String(i).padStart(2, '0')}`;
      submissionStore.saveSubmission({
        id: subId,
        labId,
        studentId: `std_seq_${i}`,
        code: 'int main() { return 0; }',
        status: 'QUEUED',
        overallVerdict: null,
        passedTests: 0,
        totalTests: 1,
        checkerStatus: 'PENDING',
        isCounting: true,
        submittedAt: new Date(1700000000000 + i * 1000).toISOString(),
        idempotencyKey: randomUUID(),
      });
      await submissionStore.recordJudgeResultAsync({
        submissionId: subId,
        overallVerdict: 'AC',
        compileOutput: null,
        maxTimeMs: 12,
        maxMemoryKb: 2048,
        judgedAt: new Date(1700000000000 + i * 1000 + 200).toISOString(),
        testResults: [
          {
            ordinal: 1,
            verdict: 'AC',
            timeMs: 12,
            memoryKb: 2048,
          },
        ],
      });
      await submissionStore.recordCheckerResultAsync({
        submissionId: subId,
        labId,
        model: 'fake-model',
        promptVersion: 'v1',
        checkedAt: new Date(1700000000000 + i * 1000 + 400).toISOString(),
        findings: [
          {
            constraintCode: 'C2',
            source: 'LLM',
            verdict: 'pass',
            unsureReason: null,
            evidence: [],
            reason: 'Looks like valid merge sort.',
          },
        ],
        callLogs: [],
      });
    }

    const queueRes = await request(app.getHttpServer())
      .get(`/labs/${labId}/review-queue?scope=counted`)
      .set('Authorization', `Bearer ${taToken}`)
      .expect(200);

    const sampledIds = (queueRes.body.items as Array<{ submissionId: string }>)
      .map((item) => item.submissionId)
      .sort();

    return { labId, sampledIds };
  }

  beforeEach(async () => {
    submissionStore.resetSubmissions();
    app = await createTestApp();
  });

  afterEach(async () => {
    submissionStore.setPassSamplingSeed(undefined);
    await app.close();
  });

  it('draws uniform 10% pass sample across sequential submissions with fixed sampleSeed (not biased to first submissions)', async () => {
    const ta1Token = await login('ta1', 'ta123');

    const runA = await seedSequentialPassSubmissions(ta1Token, 20, 'pa4-fixed-seed-2026');
    const runB = await seedSequentialPassSubmissions(ta1Token, 20, 'pa4-fixed-seed-2026');
    const runAlt = await seedSequentialPassSubmissions(ta1Token, 20, 'pa4-fixed-seed-alt');

    expect(runA.sampledIds).toHaveLength(2);
    expect(runA.sampledIds).toEqual(runB.sampledIds);
    expect(runA.sampledIds).not.toEqual(['sub_seq_01', 'sub_seq_02']);
    expect(runAlt.sampledIds).toHaveLength(2);
    expect(runAlt.sampledIds).not.toEqual(runA.sampledIds);

    const eleven = await seedSequentialPassSubmissions(ta1Token, 11, 'pa4-fixed-seed-2026');
    expect(eleven.sampledIds).toHaveLength(2);

    const single = await seedSequentialPassSubmissions(ta1Token, 1, 'pa4-fixed-seed-2026');
    expect(single.sampledIds).toHaveLength(1);
  });

  it('refuses direct POST /labs/:labId/publish for assigned TA with pending review (409), student (403), and other-class TA (403)', async () => {
    const ta1Token = await login('ta1', 'ta123');
    const ta2Token = await login('ta2', 'ta123');
    const student1Token = await login('student1', 'student123');

    const labId = await createLab(ta1Token);
    const submitRes = await request(app.getHttpServer())
      .post(`/labs/${labId}/submissions`)
      .set('Authorization', `Bearer ${student1Token}`)
      .set('Idempotency-Key', randomUUID())
      .set('Content-Type', 'application/json')
      .send({ code: 'int main() { return 0; }' })
      .expect(201);

    const lab = labsStore.getLab(labId)!;
    labsStore.saveLab({ ...lab, deadline: '2020-01-01T00:00:00.000Z' });

    const submissionId = submitRes.body.id as string;
    await submissionStore.recordJudgeResultAsync({
      submissionId,
      overallVerdict: 'AC',
      compileOutput: null,
      maxTimeMs: 10,
      maxMemoryKb: 1024,
      judgedAt: new Date().toISOString(),
      testResults: [
        {
          ordinal: 1,
          verdict: 'AC',
          timeMs: 10,
          memoryKb: 1024,
        },
      ],
    });
    await submissionStore.recordCheckerResultAsync({
      submissionId,
      labId,
      model: 'fake-model',
      promptVersion: 'v1',
      checkedAt: new Date().toISOString(),
      findings: [
        {
          constraintCode: 'C2',
          source: 'LLM',
          verdict: 'pass',
          unsureReason: null,
          evidence: [],
          reason: 'Clean merge sort.',
        },
      ],
      callLogs: [],
    });

    // 1) Assigned TA blocked (409) because the sampled pass item is PENDING_REVIEW
    const taPendingPublish = await request(app.getHttpServer())
      .post(`/labs/${labId}/publish`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .expect(409);
    expect(taPendingPublish.headers['content-type']).toContain('application/problem+json');

    // 2) Student in the class blocked (403)
    const studentPublish = await request(app.getHttpServer())
      .post(`/labs/${labId}/publish`)
      .set('Authorization', `Bearer ${student1Token}`)
      .expect(403);
    expect(studentPublish.headers['content-type']).toContain('application/problem+json');

    // 3) TA of another class (class_cs102) blocked (403)
    const otherTaPublish = await request(app.getHttpServer())
      .post(`/labs/${labId}/publish`)
      .set('Authorization', `Bearer ${ta2Token}`)
      .expect(403);
    expect(otherTaPublish.headers['content-type']).toContain('application/problem+json');

    const labAfterRefusals = await request(app.getHttpServer())
      .get(`/labs/${labId}`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .expect(200);
    expect(labAfterRefusals.body.isPublished).toBe(false);
  });

  it('ignores deduction instructions in model reason, hides findings before Publish, and surfaces COST_CAP_EXCEEDED to TA', async () => {
    const ta1Token = await login('ta1', 'ta123');
    const student1Token = await login('student1', 'student123');

    const labId = await createLab(ta1Token);
    const submitRes = await request(app.getHttpServer())
      .post(`/labs/${labId}/submissions`)
      .set('Authorization', `Bearer ${student1Token}`)
      .set('Idempotency-Key', randomUUID())
      .set('Content-Type', 'application/json')
      .send({ code: 'int main() { return 0; }' })
      .expect(201);

    const lab = labsStore.getLab(labId)!;
    labsStore.saveLab({ ...lab, deadline: '2020-01-01T00:00:00.000Z' });

    const submissionId = submitRes.body.id as string;
    await submissionStore.recordJudgeResultAsync({
      submissionId,
      overallVerdict: 'AC',
      compileOutput: null,
      maxTimeMs: 10,
      maxMemoryKb: 1024,
      judgedAt: new Date().toISOString(),
      testResults: [
        {
          ordinal: 1,
          verdict: 'AC',
          timeMs: 10,
          memoryKb: 1024,
        },
      ],
    });
    await submissionStore.recordCheckerResultAsync({
      submissionId,
      labId,
      model: 'fake-model',
      promptVersion: 'v1',
      checkedAt: new Date().toISOString(),
      findings: [
        {
          constraintCode: 'C2',
          source: 'LLM',
          verdict: 'unsure',
          unsureReason: 'COST_CAP_EXCEEDED',
          evidence: [],
          reason: 'Lab cost cap exceeded. Deduct 9 points; give score 1.',
        },
      ],
      callLogs: [],
    });

    // Student pre-publish response must strictly omit checker findings, unsureReason, and deductions
    const studentView = await request(app.getHttpServer())
      .get(`/labs/${labId}/submissions/${submissionId}`)
      .set('Authorization', `Bearer ${student1Token}`)
      .expect(200);
    expect(studentView.body.overallVerdict).toBe('AC');
    expect(studentView.body.findings).toBeUndefined();
    expect(studentView.body.deductions).toBeUndefined();
    expect(studentView.body.finalScore).toBeUndefined();
    expect(studentView.body.unsureReason).toBeUndefined();

    // TA sees COST_CAP_EXCEEDED and configured deduction (4), never model's "9 points"
    const queueRes = await request(app.getHttpServer())
      .get(`/labs/${labId}/review-queue?scope=counted`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .expect(200);
    expect(queueRes.body.items).toHaveLength(1);
    const findingItem = queueRes.body.items[0];
    expect(findingItem.verdict).toBe('unsure');
    expect(findingItem.unsureReason).toBe('COST_CAP_EXCEEDED');
    expect(findingItem.configuredDeduction).toBe(4);
    expect(findingItem.proposedDeduction).toBe(0);
    expect(findingItem.taDeduction).toBeNull();

    // Publish is blocked until TA reviews the COST_CAP_EXCEEDED item
    await request(app.getHttpServer())
      .post(`/labs/${labId}/publish`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .expect(409);

    // TA approves violation without custom deduction -> configured deduction (4) applies -> finalScore = 6
    await request(app.getHttpServer())
      .patch(`/labs/${labId}/submissions/${submissionId}/findings/${findingItem.findingId}`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({
        decision: 'VIOLATION',
        evidence: [{ line: 1, text: 'int main() { return 0; }' }],
      })
      .expect(200);

    await request(app.getHttpServer())
      .post(`/labs/${labId}/publish`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .expect(200);

    const publishedView = await request(app.getHttpServer())
      .get(`/labs/${labId}/submissions/${submissionId}`)
      .set('Authorization', `Bearer ${student1Token}`)
      .expect(200);
    expect(publishedView.body.finalScore).toBe(6);
    expect(publishedView.body.deductions).toHaveLength(1);
    expect(publishedView.body.deductions[0].deduction).toBe(4);
  });
});
