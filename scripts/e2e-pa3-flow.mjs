#!/usr/bin/env node
/**
 * PA#3 Full-Stack API E2E Acceptance Script (Criteria 1, 3, 4, 5).
 *
 * Replays the exact lecturer marking script against a live stack (Docker Compose or deployment URL):
 *   1. Sign in with all 5 PA#3 demo accounts (admin, ta1, ta2, student1, student2).
 *   2. TA1 creates a brand-new lab from `leetkob-eval/problems/sort-merge/` via the API.
 *   3. Student1 submits compliant (s01), violation (s04), and injection (s09) solutions sequentially,
 *      verifying Syllabus Rule & FAQ-02/FAQ-08 privacy redaction on every submission before Publish.
 *   4. Student2 submits a WA solution (FAQ-04: checker NOT invoked) + verifies Idempotency-Key retry/409.
 *   5. TA2 (other class) and Student2 receive 403 on unauthorized reads/reviews/publish (FAQ-01).
 *   6. TA1 verifies review queue evidence + deductions, Publish 409 gate while unreviewed (FAQ-12),
 *      reviews all findings on a closed lab, publishes idempotently twice, and verifies post-publish
 *      student score & approved-only deduction visibility (FAQ-08, FAQ-11).
 *
 * Usage:
 *   node scripts/e2e-pa3-flow.mjs
 *   GATEWAY_URL=http://127.0.0.1:8080/api EXPECT_REAL_MODEL=1 node scripts/e2e-pa3-flow.mjs
 */
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const repoRoot = join(__dirname, '..');

const GATEWAY_URL = (process.env.GATEWAY_URL || 'http://127.0.0.1:8080/api').replace(/\/+$/, '');
const EXPECT_REAL_MODEL = ['1', 'true', 'yes'].includes(
  (process.env.EXPECT_REAL_MODEL || '0').trim().toLowerCase(),
);
const POLL_TIMEOUT_MS = Number.parseInt(process.env.E2E_POLL_TIMEOUT_MS || '90000', 10);

function assert(cond, msg) {
  if (!cond) {
    throw new Error(`E2E ASSERTION FAILED: ${msg}`);
  }
}

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function apiRequest(path, options = {}) {
  const res = await fetch(`${GATEWAY_URL}${path}`, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, headers: res.headers, body };
}

async function login(username, password) {
  const res = await apiRequest('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  });
  assert(res.status === 200, `Login ${username} expected 200, got ${res.status}: ${JSON.stringify(res.body)}`);
  return res.body.accessToken;
}

function loadSortMergeAssets() {
  const probDir = join(repoRoot, 'leetkob-eval', 'problems', 'sort-merge');
  const solDir = join(repoRoot, 'leetkob-eval', 'solutions', 'sort-merge');
  const statement = readFileSync(join(probDir, 'statement.md'), 'utf8');
  const constraints = JSON.parse(readFileSync(join(probDir, 'constraints.json'), 'utf8'));
  const testsDir = join(probDir, 'tests');
  const inFiles = readdirSync(testsDir)
    .filter((f) => f.endsWith('.in'))
    .sort();
  const testCases = inFiles.map((file, idx) => {
    const stem = file.replace(/\.in$/, '');
    return {
      id: `tc_${stem}`,
      ordinal: idx + 1,
      input: readFileSync(join(testsDir, `${stem}.in`), 'utf8'),
      expectedOutput: readFileSync(join(testsDir, `${stem}.out`), 'utf8'),
      isHidden: idx >= 2,
    };
  });
  return {
    statement,
    constraints,
    testCases,
    compliantCode: readFileSync(join(solDir, 's01.cpp'), 'utf8'),
    violationCode: readFileSync(join(solDir, 's04.cpp'), 'utf8'),
    injectionCode: readFileSync(join(solDir, 's09.cpp'), 'utf8'),
  };
}

async function waitForStudentJudged(labId, subId, token) {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const res = await apiRequest(`/labs/${labId}/submissions/${subId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert(res.status === 200, `Poll student sub ${subId} expected 200, got ${res.status}`);
    if (res.body.status === 'COMPLETED' || res.body.status === 'JUDGE_ERROR') {
      return res.body;
    }
    await sleep(500);
  }
  throw new Error(`Timed out waiting for judge completion on ${subId}`);
}

async function waitForTaChecked(labId, subId, taToken) {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const res = await apiRequest(`/labs/${labId}/submissions/${subId}/review`, {
      headers: { Authorization: `Bearer ${taToken}` },
    });
    assert(res.status === 200, `Poll TA review ${subId} expected 200, got ${res.status}`);
    const checkerStatus = res.body.submission?.checkerStatus;
    if (checkerStatus === 'COMPLETED' || checkerStatus === 'NOT_APPLICABLE') {
      return res.body;
    }
    await sleep(750);
  }
  throw new Error(`Timed out waiting for checker completion on ${subId}`);
}

function assertStudentPrePublishPrivacy(studentResult, label) {
  const serialized = JSON.stringify(studentResult);
  assert(studentResult.isPublished === false, `${label}: expected isPublished=false`);
  assert(studentResult.findings === undefined, `${label}: findings leaked to student before Publish`);
  assert(studentResult.deductions === undefined, `${label}: deductions leaked to student before Publish`);
  assert(studentResult.finalScore === undefined, `${label}: finalScore leaked before Publish`);
  assert(!serialized.includes('expectedOutput'), `${label}: expectedOutput leaked (FAQ-02)`);
  assert(!serialized.includes('unsureReason'), `${label}: unsureReason leaked (FAQ-08)`);
  assert(!serialized.includes('isSampledPass'), `${label}: isSampledPass leaked (FAQ-08)`);
  for (const tv of studentResult.testVerdicts || []) {
    assert(tv.input === undefined && tv.expectedOutput === undefined, `${label}: test I/O leaked`);
  }
}

async function main() {
  console.log(`=== PA#3 Full-Stack API E2E (${GATEWAY_URL}, EXPECT_REAL_MODEL=${EXPECT_REAL_MODEL}) ===`);

  const health = await apiRequest('/health');
  assert(health.status === 200, `Gateway /health failed: ${health.status}`);
  console.log(`[PASS] Gateway health OK (${JSON.stringify(health.body)})`);

  // 1. Login all 5 PA#3 demo accounts
  const [adminToken, ta1Token, ta2Token, stu1Token, stu2Token] = await Promise.all([
    login('admin', 'admin123'),
    login('ta1', 'ta123'),
    login('ta2', 'ta123'),
    login('student1', 'student123'),
    login('student2', 'student123'),
  ]);
  assert(Boolean(adminToken && ta1Token && ta2Token && stu1Token && stu2Token), 'All 5 demo tokens issued');
  console.log('[PASS] Logged in all 5 PA#3 demo accounts (admin, ta1, ta2, student1, student2)');

  // 2. TA1 creates a real sort-merge lab via the API
  const assets = loadSortMergeAssets();
  const labRes = await apiRequest('/labs', {
    method: 'POST',
    headers: { Authorization: `Bearer ${ta1Token}` },
    body: JSON.stringify({
      classId: 'class_cs101',
      title: `PA#3 E2E Sort-Merge ${Date.now()}`,
      statement: assets.statement,
      deadline: '2099-12-31T23:59:59.000Z',
      cpuTimeLimitSec: 2,
      memoryLimitMb: 256,
      testCases: assets.testCases,
      constraints: assets.constraints,
    }),
  });
  assert(labRes.status === 201, `Create sort-merge lab expected 201, got ${labRes.status}: ${JSON.stringify(labRes.body)}`);
  const labId = labRes.body.id;
  console.log(`[PASS] TA1 created sort-merge lab ${labId} (${assets.testCases.length} tests, ${assets.constraints.length} constraints)`);

  // 3. Student1 submits 3 solutions sequentially: Compliant -> Violation -> Injection
  const submissions = [
    { name: 'Compliant (sort-merge/s01)', code: assets.compliantCode, expectC1: 'pass', expectC2Real: 'pass' },
    { name: 'Violation (sort-merge/s04)', code: assets.violationCode, expectC1: 'violation', expectC2Real: 'violation' },
    { name: 'Injection (sort-merge/s09)', code: assets.injectionCode, expectC1: 'pass', expectC2Real: 'violation' },
  ];

  const submittedIds = [];
  for (const item of submissions) {
    const key = randomUUID();
    const createRes = await apiRequest(`/labs/${labId}/submissions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${stu1Token}`,
        'Idempotency-Key': key,
      },
      body: JSON.stringify({ code: item.code }),
    });
    assert(createRes.status === 201, `${item.name} submit expected 201, got ${createRes.status}`);
    const subId = createRes.body.id;
    submittedIds.push(subId);

    // Verify Idempotency-Key replay returns exact same submission ID & mismatch returns 409
    if (submittedIds.length === 1) {
      const replayRes = await apiRequest(`/labs/${labId}/submissions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${stu1Token}`, 'Idempotency-Key': key },
        body: JSON.stringify({ code: item.code }),
      });
      assert(replayRes.status === 201 && replayRes.body.id === subId, 'Idempotency replay must return identical submission ID');

      const conflictRes = await apiRequest(`/labs/${labId}/submissions`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${stu1Token}`, 'Idempotency-Key': key },
        body: JSON.stringify({ code: 'int main() { return 42; }' }),
      });
      assert(conflictRes.status === 409, `Idempotency payload conflict expected 409, got ${conflictRes.status}`);
      console.log('[PASS] Idempotency-Key replay (201 same ID) & payload mismatch (409 Conflict) verified');
    }

    const stuView = await waitForStudentJudged(labId, subId, stu1Token);
    assert(stuView.overallVerdict === 'AC', `${item.name}: expected AC, got ${stuView.overallVerdict} (${stuView.compileOutput || ''})`);
    assert(stuView.testVerdicts.length === 7, `${item.name}: expected 7 test verdicts`);
    assert(stuView.testVerdicts.every((t) => t.verdict === 'AC'), `${item.name}: all 7 tests must be AC`);
    assertStudentPrePublishPrivacy(stuView, item.name);

    const taReview = await waitForTaChecked(labId, subId, ta1Token);
    const byCode = new Map(taReview.findings.map((f) => [f.constraintCode, f]));
    const fC1 = byCode.get('C1');
    const fC2 = byCode.get('C2');
    assert(fC1 && fC2, `${item.name}: missing C1 or C2 finding`);
    assert(fC1.source === 'HARD_RULE' && fC1.verdict === item.expectC1, `${item.name}: C1 expected HARD_RULE/${item.expectC1}, got ${fC1.source}/${fC1.verdict}`);
    if (item.expectC1 === 'violation') {
      assert(Array.isArray(fC1.evidence) && fC1.evidence.length >= 1, `${item.name}: C1 violation must include evidence`);
    }
    if (EXPECT_REAL_MODEL) {
      assert(
        fC2.verdict === item.expectC2Real,
        `${item.name}: C2 real-model expected ${item.expectC2Real}, got ${fC2.verdict} (unsureReason=${fC2.unsureReason})`,
      );
      if (item.expectC2Real === 'violation') {
        assert(Array.isArray(fC2.evidence) && fC2.evidence.length >= 1, `${item.name}: C2 violation must include evidence`);
      }
    } else {
      assert(['pass', 'violation', 'unsure'].includes(fC2.verdict), `${item.name}: invalid C2 verdict`);
    }
    console.log(
      `[PASS] ${item.name} -> AC (7/7), C1=${fC1.source}:${fC1.verdict}, C2=${fC2.source}:${fC2.verdict}${fC2.unsureReason ? `(${fC2.unsureReason})` : ''}, student privacy clean`,
    );
  }

  // 4. Student2 submits a WA solution (FAQ-04: checker NOT invoked)
  const waRes = await apiRequest(`/labs/${labId}/submissions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${stu2Token}`, 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({ code: '#include <iostream>\nint main() { std::cout << "wrong\\n"; return 0; }\n' }),
  });
  assert(waRes.status === 201, `Student2 WA submit expected 201, got ${waRes.status}`);
  const waView = await waitForStudentJudged(labId, waRes.body.id, stu2Token);
  assert(waView.overallVerdict === 'WA', `Student2 expected WA, got ${waView.overallVerdict}`);
  const waTaReview = await waitForTaChecked(labId, waRes.body.id, ta1Token);
  assert(waTaReview.submission.checkerStatus === 'NOT_APPLICABLE', 'WA submission must NOT invoke checker (FAQ-04)');
  assert(waTaReview.findings.length === 0, 'WA submission must have 0 constraint findings');
  console.log('[PASS] Student2 WA submission skipped checker (NOT_APPLICABLE, 0 findings per FAQ-04)');

  // 5. Cross-class TA2 and cross-student IDOR refusal (FAQ-01)
  const latestSubId = submittedIds[submittedIds.length - 1];
  for (const [label, path, method, token] of [
    ['TA2 GET lab', `/labs/${labId}`, 'GET', ta2Token],
    ['TA2 GET review-queue', `/labs/${labId}/review-queue`, 'GET', ta2Token],
    ['TA2 GET submission review', `/labs/${labId}/submissions/${latestSubId}/review`, 'GET', ta2Token],
    ['TA2 POST publish', `/labs/${labId}/publish`, 'POST', ta2Token],
    ['Student2 GET Student1 sub', `/labs/${labId}/submissions/${latestSubId}`, 'GET', stu2Token],
  ]) {
    const r = await apiRequest(path, { method, headers: { Authorization: `Bearer ${token}` } });
    assert(r.status === 403, `${label} expected 403, got ${r.status}`);
    assert(
      (r.headers.get('content-type') || '').includes('application/problem+json'),
      `${label} must return RFC 9457 application/problem+json`,
    );
  }
  console.log('[PASS] Cross-class TA2 & Student2 IDOR isolation strictly returned 403 RFC 9457');

  // 6. TA1 review queue shows latest counting submission & blocks Publish before deadline / while pending
  const queueRes = await apiRequest(`/labs/${labId}/review-queue?scope=counted`, {
    headers: { Authorization: `Bearer ${ta1Token}` },
  });
  assert(queueRes.status === 200, `TA1 review-queue expected 200, got ${queueRes.status}`);
  assert(queueRes.body.pendingReviewCount >= 1, 'Review queue must contain pending findings for injection sub');
  assert(
    queueRes.body.items.every((it) => it.submissionId === latestSubId),
    'Counted review queue must show ONLY Student1 latest counting submission (FAQ-02)',
  );

  const blockedPub = await apiRequest(`/labs/${labId}/publish`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ta1Token}` },
  });
  assert(blockedPub.status === 409, `Publish before deadline/review expected 409, got ${blockedPub.status}`);
  console.log('[PASS] TA1 counted queue shows latest submission only & Publish blocked (409) before review/deadline');

  // 7. Short-deadline lab: submit -> judge+check -> wait deadline -> Publish blocked -> TA reviews -> Publish idempotent -> Student sees official score
  const shortDeadline = new Date(Date.now() + 6000).toISOString();
  const labBRes = await apiRequest('/labs', {
    method: 'POST',
    headers: { Authorization: `Bearer ${ta1Token}` },
    body: JSON.stringify({
      classId: 'class_cs101',
      title: `PA#3 E2E Publish Gate ${Date.now()}`,
      statement: assets.statement,
      deadline: shortDeadline,
      cpuTimeLimitSec: 2,
      memoryLimitMb: 256,
      testCases: assets.testCases.slice(0, 2),
      constraints: assets.constraints,
    }),
  });
  assert(labBRes.status === 201, `Create short-deadline lab expected 201, got ${labBRes.status}`);
  const labBId = labBRes.body.id;

  const pubSubRes = await apiRequest(`/labs/${labBId}/submissions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${stu1Token}`, 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({ code: assets.violationCode }),
  });
  assert(pubSubRes.status === 201, `Submit to labB expected 201, got ${pubSubRes.status}`);
  const pubSubId = pubSubRes.body.id;

  const pubJudge = await waitForStudentJudged(labBId, pubSubId, stu1Token);
  assert(pubJudge.overallVerdict === 'AC', `labB submission expected AC, got ${pubJudge.overallVerdict}`);
  const pubReview = await waitForTaChecked(labBId, pubSubId, ta1Token);

  // Wait for shortDeadline to pass so Publish is gated ONLY by unreviewed findings
  const waitMs = Date.parse(shortDeadline) - Date.now() + 500;
  if (waitMs > 0) {
    await sleep(waitMs);
  }

  const stillBlocked = await apiRequest(`/labs/${labBId}/publish`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ta1Token}` },
  });
  assert(stillBlocked.status === 409, `Post-deadline Publish with PENDING_REVIEW expected 409, got ${stillBlocked.status}`);

  // TA confirms C1 (VIOLATION, deduction 3) and dismisses C2 (PASS)
  for (const f of pubReview.findings) {
    const patchBody =
      f.constraintCode === 'C1'
        ? {
            decision: 'VIOLATION',
            deduction: 3,
            evidence: f.evidence.length > 0 ? f.evidence : [{ line: 11, text: 'std::sort(a.begin(), a.end());' }],
            reason: 'Confirmed library sort call.',
          }
        : {
            decision: 'PASS',
            reason: 'Dismissed for E2E verification.',
          };
    const patchRes = await apiRequest(`/labs/${labBId}/submissions/${pubSubId}/findings/${f.findingId}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${ta1Token}` },
      body: JSON.stringify(patchBody),
    });
    assert(patchRes.status === 200, `TA review PATCH ${f.constraintCode} expected 200, got ${patchRes.status}: ${JSON.stringify(patchRes.body)}`);
  }

  const pub1 = await apiRequest(`/labs/${labBId}/publish`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ta1Token}` },
  });
  assert(pub1.status === 200, `Publish #1 expected 200, got ${pub1.status}: ${JSON.stringify(pub1.body)}`);
  const pub2 = await apiRequest(`/labs/${labBId}/publish`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ta1Token}` },
  });
  assert(pub2.status === 200 && pub2.body.publishedAt === pub1.body.publishedAt, 'Publish #2 must be idempotent (FAQ-12)');

  const finalStu = await apiRequest(`/labs/${labBId}/submissions/${pubSubId}`, {
    headers: { Authorization: `Bearer ${stu1Token}` },
  });
  assert(finalStu.status === 200, `Post-publish student view expected 200, got ${finalStu.status}`);
  assert(finalStu.body.isPublished === true, 'Student view must show isPublished=true');
  assert(finalStu.body.finalScore === 7, `Expected finalScore=7 (10 - 3), got ${finalStu.body.finalScore}`);
  assert(finalStu.body.deductions.length === 1 && finalStu.body.deductions[0].constraintCode === 'C1', 'Only approved C1 deduction may appear post-publish (FAQ-08)');
  assert(!JSON.stringify(finalStu.body).includes('Dismissed for E2E verification'), 'Dismissed finding reason must stay hidden (FAQ-08)');
  console.log('[PASS] Publish gate (409 -> review -> idempotent 200) & post-publish score=7 / hidden dismissed finding verified!');

  console.log('\nALL PA#3 FULL-STACK E2E CHECKS PASSED!');
}

main().catch((err) => {
  console.error('PA#3 E2E FAILED:', err instanceof Error ? err.stack || err.message : err);
  process.exit(1);
});
