import { INestApplication } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import request from 'supertest';
import { createTestApp, bearerFor } from './support/test-app';
import { labsStore, submissionStore } from './support/submissions.fixtures';

describe('FAQ-07 Constraint Editing & Revision History (C4 / E6 Contract)', () => {
  let app: INestApplication;

  beforeEach(async () => {
    app = await createTestApp();
  });

  afterEach(async () => {
    await app.close();
  });

  it('allows free add, deduction increase, and delete BEFORE openedAt and records revisions', async () => {
    const ta1Bearer = bearerFor('usr_ta_01', 'TA');
    const futureOpen = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString();
    const futureDeadline = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    const createRes = await request(app.getHttpServer())
      .post('/classes/class_cs101/labs')
      .set('Authorization', ta1Bearer)
      .set('Content-Type', 'application/json')
      .send({
        title: 'Pre-Open FAQ-07 Lab',
        statement: '# Statement',
        openedAt: futureOpen,
        deadline: futureDeadline,
        testCases: [{ id: 'tc1', input: '1\n', expectedOutput: '1\n', isHidden: false }],
        constraints: [
          {
            id: 'C1',
            code: 'C1',
            checkType: 'HARD_RULE',
            text: 'Do not call `std::sort`.',
            banPatterns: ['std::sort'],
            deduction: 2,
          },
        ],
      })
      .expect(201);

    const labId = createRes.body.id as string;

    // Before openedAt: raise C1 deduction (2 -> 3) AND add new constraint C2
    const patchRes = await request(app.getHttpServer())
      .patch(`/labs/${labId}/constraints`)
      .set('Authorization', ta1Bearer)
      .set('Content-Type', 'application/json')
      .send({
        constraints: [
          {
            id: 'C1',
            code: 'C1',
            checkType: 'HARD_RULE',
            text: 'Do not call `std::sort` or `qsort`.',
            banPatterns: ['std::sort', 'qsort'],
            deduction: 3,
          },
          {
            code: 'C2',
            checkType: 'LLM',
            text: 'Implement merge sort recursively.',
            deduction: 4,
          },
        ],
        reason: 'Finalize rubric before opening lab.',
      })
      .expect(200);

    expect(patchRes.body.lab.constraints).toHaveLength(2);
    expect(patchRes.body.revisions).toHaveLength(2);
    expect(patchRes.body.revisions.map((r: { action: string }) => r.action)).toEqual([
      'UPDATE',
      'CREATE',
    ]);
    expect(patchRes.body.revisions.every((r: { isPostOpen: boolean }) => !r.isPostOpen)).toBe(true);
  });

  it('enforces FAQ-07 AFTER openedAt: blocks add/increase, allows clarify/lower/delete, preserves deleted history, and queues AC recheck', async () => {
    const ta1Bearer = bearerFor('usr_ta_01', 'TA');
    const ta2Bearer = bearerFor('usr_ta_02', 'TA');
    const studentBearer = bearerFor('std_23120244', 'STUDENT');
    const labId = 'lab_018f2d5e-7a91-7f3c-b26a-98124d63e001';

    // Ensure lab is open (openedAt in the past) and unpublished
    const lab = labsStore.getLab(labId)!;
    labsStore.saveLab({
      ...lab,
      openedAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
      publishedAt: null,
      isPublished: false,
      constraints: [
        {
          id: 'C1',
          code: 'C1',
          checkType: 'HARD_RULE',
          text: 'Do not call `std::sort`.',
          banPatterns: ['std::sort'],
          deduction: 3,
        },
        {
          id: 'C2',
          code: 'C2',
          checkType: 'LLM',
          text: 'Sort with a merge sort you wrote yourself.',
          deduction: 4,
        },
      ],
    });

    // Create a counted AC submission with existing findings so we verify stale finding invalidation & recheck
    const subRes = await request(app.getHttpServer())
      .post(`/labs/${labId}/submissions`)
      .set('Authorization', studentBearer)
      .set('Idempotency-Key', randomUUID())
      .set('Content-Type', 'application/json')
      .send({ code: 'int main() { return 0; }' })
      .expect(201);
    const subId = subRes.body.id as string;

    await submissionStore.recordJudgeResultAsync({
      submissionId: subId,
      overallVerdict: 'AC',
      compileOutput: null,
      testResults: [{ ordinal: 1, verdict: 'AC', timeMs: 10, memoryKb: 1024 }],
      maxTimeMs: 10,
      maxMemoryKb: 1024,
      judgedAt: new Date().toISOString(),
    });
    await submissionStore.recordCheckerResultAsync({
      submissionId: subId,
      labId,
      model: 'gemini-3.1-flash-lite',
      promptVersion: 'v1',
      checkedAt: new Date().toISOString(),
      callLogs: [],
      findings: [
        {
          constraintCode: 'C1',
          source: 'HARD_RULE',
          verdict: 'violation',
          unsureReason: null,
          evidence: [{ line: 1, text: 'int main() { return 0; }' }],
          reason: 'Old C1 finding',
        },
        {
          constraintCode: 'C2',
          source: 'LLM',
          verdict: 'pass',
          unsureReason: null,
          evidence: [],
          reason: 'Old C2 finding',
        },
      ],
    });

    // 1. Cross-class TA, STUDENT, and ADMIN are rejected with 403 on PATCH /constraints (Proposal §1.1 & FAQ-07)
    const adminBearer = bearerFor('usr_admin_01', 'ADMIN');
    await request(app.getHttpServer())
      .patch(`/labs/${labId}/constraints`)
      .set('Authorization', studentBearer)
      .set('Content-Type', 'application/json')
      .send({ constraints: [] })
      .expect(403);

    await request(app.getHttpServer())
      .patch(`/labs/${labId}/constraints`)
      .set('Authorization', adminBearer)
      .set('Content-Type', 'application/json')
      .send({ constraints: [] })
      .expect(403);

    await request(app.getHttpServer())
      .patch(`/labs/${labId}/constraints`)
      .set('Authorization', ta2Bearer)
      .set('Content-Type', 'application/json')
      .send({ constraints: [] })
      .expect(403);

    await request(app.getHttpServer())
      .get(`/labs/${labId}/constraints/revisions`)
      .set('Authorization', adminBearer)
      .expect(200);

    await request(app.getHttpServer())
      .get(`/labs/${labId}/constraints/revisions`)
      .set('Authorization', ta2Bearer)
      .expect(403);

    // 2. Adding a new constraint C3 after openedAt -> 409 constraint-add-forbidden-after-open
    const addRes = await request(app.getHttpServer())
      .patch(`/labs/${labId}/constraints`)
      .set('Authorization', ta1Bearer)
      .set('Content-Type', 'application/json')
      .send({
        constraints: [
          { id: 'C1', code: 'C1', text: 'Do not call `std::sort`.', deduction: 3 },
          {
            id: 'C2',
            code: 'C2',
            text: 'Sort with a merge sort you wrote yourself.',
            deduction: 4,
          },
          { code: 'C3', text: 'Do not use global arrays.', deduction: 1 },
        ],
      })
      .expect(409);
    expect(addRes.body.type).toBe(
      'https://leetkob.edu.vn/errors/constraint-add-forbidden-after-open',
    );

    // 3. Increasing C1 deduction (3 -> 4) after openedAt -> 409 constraint-deduction-increase-forbidden
    const raiseRes = await request(app.getHttpServer())
      .patch(`/labs/${labId}/constraints`)
      .set('Authorization', ta1Bearer)
      .set('Content-Type', 'application/json')
      .send({
        constraints: [
          { id: 'C1', code: 'C1', text: 'Do not call `std::sort`.', deduction: 4 },
          {
            id: 'C2',
            code: 'C2',
            text: 'Sort with a merge sort you wrote yourself.',
            deduction: 4,
          },
        ],
      })
      .expect(409);
    expect(raiseRes.body.type).toBe(
      'https://leetkob.edu.vn/errors/constraint-deduction-increase-forbidden',
    );

    // 4. Lower C1 deduction (3 -> 2) & clarify wording, AND delete C2 completely -> 200
    const editRes = await request(app.getHttpServer())
      .patch(`/v1/labs/${labId}/constraints`)
      .set('Authorization', ta1Bearer)
      .set('Content-Type', 'application/json')
      .send({
        constraints: [
          {
            id: 'C1',
            code: 'C1',
            checkType: 'HARD_RULE',
            text: 'Do not call library sort `std::sort` (clarified).',
            banPatterns: ['std::sort'],
            deduction: 2,
          },
        ],
        reason: 'Lowered C1 penalty and removed C2 per class announcement.',
      })
      .expect(200);

    expect(editRes.body.lab.constraints).toHaveLength(1);
    expect(editRes.body.lab.constraints[0].deduction).toBe(2);
    expect(editRes.body.lab.constraintsUpdatedAt).toBeTruthy();
    expect(editRes.body.recheckQueuedCount).toBe(1);
    expect(editRes.body.revisions).toHaveLength(2);
    expect(editRes.body.revisions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          constraintCode: 'C1',
          action: 'UPDATE',
          isPostOpen: true,
          previousDeduction: 3,
          newDeduction: 2,
        }),
        expect.objectContaining({
          constraintCode: 'C2',
          constraintId: null,
          action: 'DELETE',
          isPostOpen: true,
          previousDeduction: 4,
          newDeduction: 0,
        }),
      ]),
    );

    // Stale findings for C1 and deleted C2 were invalidated and counted AC submission queued for re-check
    const refreshedSub = await submissionStore.getSubmissionAsync(subId);
    expect(refreshedSub?.checkerStatus).toBe('PENDING');
    const remainingFindings = await submissionStore.getSubmissionFindingsAsync(subId);
    expect(remainingFindings).toHaveLength(0);

    // Enrolled student sees constraintsUpdatedAt on GET /labs/:labId AND revision history via /v1
    const studentLabRes = await request(app.getHttpServer())
      .get(`/labs/${labId}`)
      .set('Authorization', studentBearer)
      .expect(200);
    expect(studentLabRes.body.constraintsUpdatedAt).toBe(editRes.body.lab.constraintsUpdatedAt);

    const revRes = await request(app.getHttpServer())
      .get(`/v1/labs/${labId}/constraints/revisions`)
      .set('Authorization', studentBearer)
      .expect(200);
    expect(revRes.body.revisions).toHaveLength(2);
    expect(revRes.body.constraintsUpdatedAt).toBe(editRes.body.lab.constraintsUpdatedAt);

    // 5. After Publish, editing constraints is forbidden -> 409 lab-already-published
    const latestLab = labsStore.getLab(labId)!;
    labsStore.saveLab({
      ...latestLab,
      isPublished: true,
      publishedAt: new Date().toISOString(),
    });
    const postPublishRes = await request(app.getHttpServer())
      .patch(`/labs/${labId}/constraints`)
      .set('Authorization', ta1Bearer)
      .set('Content-Type', 'application/json')
      .send({ constraints: [] })
      .expect(409);
    expect(postPublishRes.body.type).toBe('https://leetkob.edu.vn/errors/lab-already-published');
  });

  it('Migration 0004_harden_constraint_revisions SQL preserves deleted constraint history and enforces FAQ-07 post-open CHECK', () => {
    const migrationsDir = path.resolve(__dirname, '../migrations');
    const upSql = readFileSync(
      path.join(migrationsDir, '0004_harden_constraint_revisions.up.sql'),
      'utf8',
    );
    const downSql = readFileSync(
      path.join(migrationsDir, '0004_harden_constraint_revisions.down.sql'),
      'utf8',
    );

    expect(upSql).toMatch(/SET\s+lock_timeout\s*=\s*'2s'/i);
    expect(upSql).toMatch(/ALTER\s+COLUMN\s+constraint_id\s+DROP\s+NOT\s+NULL/i);
    expect(upSql).toMatch(/ON\s+DELETE\s+SET\s+NULL\s*\(constraint_id\)/i);
    expect(upSql).toMatch(/chk_constraint_revisions_faq07_deduction/i);
    expect(downSql).toMatch(/ON\s+DELETE\s+RESTRICT/i);
  });
});
