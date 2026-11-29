import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createTestApp } from './support/test-app';
import { labsStore, submissionStore } from './support/submissions.fixtures';

describe('Publish & TA Review Audit Log Metadata (actor, timestamp, promptVersion, model)', () => {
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

  it('snapshots reviewer, timestamp, checker model, and promptVersion on TA_REVIEW_FINDING and PUBLISH_LAB_GRADES with idempotent replay', async () => {
    const ta1Token = await login('ta1', 'ta123');
    const student1Token = await login('student1', 'student123');

    const labRes = await request(app.getHttpServer())
      .post('/labs')
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({
        classId: 'class_cs101',
        title: 'Audit Snapshot Lab',
        statement: 'Implement merge sort.',
        deadline: '2099-12-31T23:59:59.000Z',
        testCases: [{ id: 'tc1', input: '1\n', expectedOutput: '1\n', isHidden: true }],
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

    await submissionStore.recordJudgeResultAsync({
      submissionId: subId,
      overallVerdict: 'AC',
      compileOutput: null,
      testResults: [{ ordinal: 1, verdict: 'AC', timeMs: 8, memoryKb: 2560 }],
      maxTimeMs: 8,
      maxMemoryKb: 2560,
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
          reason: 'AST violation',
        },
        {
          constraintCode: 'C2',
          source: 'LLM',
          verdict: 'violation',
          unsureReason: null,
          evidence: [{ line: 2, text: 'int main() { return 0; }' }],
          reason: 'No merge sort found',
        },
      ],
      callLogs: [],
    });

    // Bulk approve C1 (HARD_RULE) -> TA_REVIEW_FINDING carries checkerModel & promptVersion
    await request(app.getHttpServer())
      .post(`/labs/${labId}/review-queue/bulk-approve-hard-rule`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({ reason: 'Bulk confirmed AST violation.' })
      .expect(200);

    // Manually review C2 (LLM) -> TA_REVIEW_FINDING carries checkerModel & promptVersion
    await request(app.getHttpServer())
      .patch(`/labs/${labId}/submissions/${subId}/findings/fnd_${subId}_C2`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .set('Content-Type', 'application/json')
      .send({
        decision: 'PASS',
        reason: 'Reviewed manually as pass.',
      })
      .expect(200);

    // Move deadline into the past so Publish passes FAQ-12 deadline check
    const lab = labsStore.getLab(labId)!;
    labsStore.saveLab({ ...lab, deadline: '2020-01-01T00:00:00.000Z' });

    const pub1 = await request(app.getHttpServer())
      .post(`/labs/${labId}/publish`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .expect(200);
    expect(pub1.body.isPublished).toBe(true);

    // Second Publish click MUST be idempotent (same publishedAt, 0 extra audit rows)
    const pub2 = await request(app.getHttpServer())
      .post(`/labs/${labId}/publish`)
      .set('Authorization', `Bearer ${ta1Token}`)
      .expect(200);
    expect(pub2.body.publishedAt).toBe(pub1.body.publishedAt);

    const logs = submissionStore.getAuditLogs().filter((entry) => entry.labId === labId);
    const reviewLogs = logs.filter((entry) => entry.action === 'TA_REVIEW_FINDING');
    expect(reviewLogs).toHaveLength(2);
    for (const entry of reviewLogs) {
      expect(entry.actorId).toBe('usr_ta_01');
      expect(typeof entry.createdAt).toBe('string');
      expect(entry.afterState?.reviewedBy).toBe('usr_ta_01');
      expect(typeof entry.afterState?.reviewedAt).toBe('string');
      expect(entry.afterState?.checkerModel).toBe('gemini-3.1-flash-lite');
      expect(entry.afterState?.promptVersion).toBe('v1');
    }

    const publishLogs = logs.filter((entry) => entry.action === 'PUBLISH_LAB_GRADES');
    expect(publishLogs).toHaveLength(1);
    expect(publishLogs[0].actorId).toBe('usr_ta_01');
    expect(publishLogs[0].afterState).toEqual({
      isPublished: true,
      publishedAt: pub1.body.publishedAt,
      publishedBy: 'usr_ta_01',
      reviewers: ['usr_ta_01'],
      models: ['gemini-3.1-flash-lite'],
      promptVersions: ['v1'],
    });
  });
});
