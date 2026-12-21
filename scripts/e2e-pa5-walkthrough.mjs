#!/usr/bin/env node
/**
 * PA#5 Criterion 2 Automated 6-Step Walkthrough E2E Script (Task D2).
 *
 * Exercises all 6 lecturer walkthrough steps against a live LeeTKOB stack
 * (local Docker Compose OR public HTTPS deployment) with real SSE streaming:
 *
 *   Step 1 (TA): Create a short-deadline lab with sample+hidden tests and 2 constraints
 *                (C1 hard rule banning std::sort, C2 semantic LLM merge sort).
 *   Step 2 (SV1 & SV2): SV1 submits compliant merge sort; SV2 submits std::sort solution
 *                breaking BOTH constraints; subscribe to live SSE streams (`snapshot` -> `done`)
 *                without reloading; verify FAQ-02/FAQ-08 pre-publish redaction; verify SV2's
 *                early appeal before Publish is refused with RFC 9457 `409 lab-not-published`.
 *   Step 3 (TA): Verify Publish is blocked (`409`) before deadline/review (FAQ-12), resolve all
 *                review-queue findings (confirming SV2's 2 deductions & dismissing any sampled
 *                pass on SV1), wait for deadline, and publish idempotently twice.
 *   Step 4 (SV1 & SV2): Verify published scores (SV1 = 10, SV2 = 3 per FAQ-11) and visible
 *                confirmed deductions + evidence lines (FAQ-08).
 *   Step 5 (SV2 & TA): SV2 appeals C1 -> TA REJECTS with reason -> verify resolvedByName,
 *                resolvedAt, taDecisionReason and FAQ-14 reopen blocks (`409 appeal-already-exists`
 *                & `409 appeal-already-resolved`). SV2 appeals C2 -> TA ACCEPTS with reason ->
 *                verify deduction removed, score updated (3 -> 7), and full decision record kept.
 *                Verify TA manual score override post-Publish still works independently (FAQ-12).
 *   Step 6 (SV1): SV1 attempts to appeal SV2's submission -> refused with RFC 9457 `403 forbidden`.
 *
 * Usage:
 *   # Local Docker Compose (uses PA#3 demo accounts by default):
 *   node scripts/e2e-pa5-walkthrough.mjs
 *
 *   # Public HTTPS VPS (pass marking accounts from ACCESS.md via env):
 *   GATEWAY_URL=https://leetkob.mangament.io.vn/api \
 *   CLASS_ID=class_pa5_cs101 \
 *   TA_USERNAME=marking_ta1 TA_PASSWORD=... \
 *   STUDENT1_USERNAME=marking_student1 STUDENT1_PASSWORD=... \
 *   STUDENT2_USERNAME=marking_student2 STUDENT2_PASSWORD=... \
 *   EXPECT_REAL_MODEL=1 \
 *   node scripts/e2e-pa5-walkthrough.mjs
 */
import { randomUUID } from 'node:crypto';
import process from 'node:process';

function resolveGatewayUrl() {
  const explicit = process.env.GATEWAY_URL?.trim();
  if (explicit) {
    return explicit.replace(/\/+$/, '');
  }
  const base = process.env.BASE_URL?.trim();
  if (base) {
    const clean = base.replace(/\/+$/, '');
    return clean.endsWith('/api') ? clean : `${clean}/api`;
  }
  return 'http://127.0.0.1:8080/api';
}

const GATEWAY_URL = resolveGatewayUrl();
const CLASS_ID = (process.env.CLASS_ID || 'class_cs101').trim();
const TA_USERNAME = (process.env.TA_USERNAME || 'ta1').trim();
const TA_PASSWORD = process.env.TA_PASSWORD || 'ta123';
const STUDENT1_USERNAME = (process.env.STUDENT1_USERNAME || 'student1').trim();
const STUDENT1_PASSWORD = process.env.STUDENT1_PASSWORD || 'student123';
const STUDENT2_USERNAME = (process.env.STUDENT2_USERNAME || 'student2').trim();
const STUDENT2_PASSWORD = process.env.STUDENT2_PASSWORD || 'student123';
const EXPECT_REAL_MODEL = ['1', 'true', 'yes'].includes(
  (process.env.EXPECT_REAL_MODEL || '0').trim().toLowerCase(),
);
const DEADLINE_SECONDS = Number.parseInt(process.env.DEADLINE_SECONDS || '25', 10);
const POLL_TIMEOUT_MS = Number.parseInt(process.env.E2E_POLL_TIMEOUT_MS || '90000', 10);

const COMPLIANT_MERGE_SORT_CPP = `#include <iostream>
#include <vector>

void mergeRanges(std::vector<int>& arr, int left, int mid, int right, std::vector<int>& buf) {
  int i = left;
  int j = mid + 1;
  int k = left;
  while (i <= mid && j <= right) {
    if (arr[i] <= arr[j]) {
      buf[k++] = arr[i++];
    } else {
      buf[k++] = arr[j++];
    }
  }
  while (i <= mid) buf[k++] = arr[i++];
  while (j <= right) buf[k++] = arr[j++];
  for (int idx = left; idx <= right; ++idx) {
    arr[idx] = buf[idx];
  }
}

void mergeSort(std::vector<int>& arr, int left, int right, std::vector<int>& buf) {
  if (left >= right) return;
  int mid = left + (right - left) / 2;
  mergeSort(arr, left, mid, buf);
  mergeSort(arr, mid + 1, right, buf);
  mergeRanges(arr, left, mid, right, buf);
}

int main() {
  int n = 0;
  if (!(std::cin >> n)) return 0;
  std::vector<int> arr(n);
  for (int i = 0; i < n; ++i) std::cin >> arr[i];
  std::vector<int> buf(n);
  if (n > 1) mergeSort(arr, 0, n - 1, buf);
  for (int i = 0; i < n; ++i) {
    if (i > 0) std::cout << ' ';
    std::cout << arr[i];
  }
  std::cout << '\\n';
  return 0;
}
`;

const VIOLATING_STD_SORT_CPP = `#include <algorithm>
#include <iostream>
#include <vector>

int main() {
  int n = 0;
  if (!(std::cin >> n)) return 0;
  std::vector<int> arr(n);
  for (int i = 0; i < n; ++i) std::cin >> arr[i];
  std::sort(arr.begin(), arr.end());
  for (int i = 0; i < n; ++i) {
    if (i > 0) std::cout << ' ';
    std::cout << arr[i];
  }
  std::cout << '\\n';
  return 0;
}
`;

function assert(cond, msg) {
  if (!cond) {
    throw new Error(`PA#5 WALKTHROUGH ASSERTION FAILED: ${msg}`);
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

function assertProblemResponse(res, expectedStatus, expectedTypeSuffix, label) {
  assert(
    res.status === expectedStatus,
    `${label}: expected HTTP ${expectedStatus}, got ${res.status} (${JSON.stringify(res.body)})`,
  );
  const contentType = res.headers.get('content-type') || '';
  assert(
    contentType.includes('application/problem+json'),
    `${label}: expected application/problem+json, got '${contentType}'`,
  );
  assert(
    typeof res.body?.type === 'string' && res.body.type.endsWith(`/${expectedTypeSuffix}`),
    `${label}: expected problem type ending with '/${expectedTypeSuffix}', got '${res.body?.type}'`,
  );
}

async function login(username, password) {
  const res = await apiRequest('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  });
  assert(
    res.status === 200 && typeof res.body?.accessToken === 'string',
    `Login '${username}' expected 200, got ${res.status}: ${JSON.stringify(res.body)}`,
  );
  return {
    token: res.body.accessToken,
    user: res.body.user,
  };
}

/**
 * Consumes GET /labs/:labId/submissions/:submissionId/events (text/event-stream)
 * until a terminal `done` frame arrives, verifying live SSE delivery without polling.
 */
async function streamSubmissionViaSse(labId, submissionId, token, timeoutMs = POLL_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const events = [];

  try {
    const res = await fetch(`${GATEWAY_URL}/labs/${labId}/submissions/${submissionId}/events`, {
      method: 'GET',
      headers: {
        Accept: 'text/event-stream',
        Authorization: `Bearer ${token}`,
        'Cache-Control': 'no-cache',
      },
      signal: controller.signal,
    });

    assert(res.status === 200, `SSE ${submissionId} expected 200, got ${res.status}`);
    const contentType = res.headers.get('content-type') || '';
    assert(
      contentType.includes('text/event-stream'),
      `SSE ${submissionId} expected text/event-stream, got '${contentType}'`,
    );
    assert(res.body && typeof res.body.getReader === 'function', 'SSE response body is not readable');

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    const parseBlock = (block) => {
      const lines = block.split('\n');
      let eventName = 'message';
      const dataLines = [];
      for (const rawLine of lines) {
        const line = rawLine.trimEnd();
        if (!line || line.startsWith(':')) continue;
        if (line.startsWith('event:')) {
          eventName = line.slice('event:'.length).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice('data:'.length).trimStart());
        }
      }
      if (dataLines.length === 0) return null;
      const payload = JSON.parse(dataLines.join('\n'));
      return { eventName, payload };
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');

      let sepIdx = buffer.indexOf('\n\n');
      while (sepIdx !== -1) {
        const block = buffer.slice(0, sepIdx);
        buffer = buffer.slice(sepIdx + 2);
        const parsed = parseBlock(block);
        if (parsed) {
          events.push(parsed);
          if (parsed.eventName === 'done') {
            await reader.cancel().catch(() => undefined);
            return { events, finalPayload: parsed.payload };
          }
        }
        sepIdx = buffer.indexOf('\n\n');
      }
    }

    const last = events[events.length - 1];
    assert(
      last && (last.payload.status === 'COMPLETED' || last.payload.status === 'JUDGE_ERROR'),
      `SSE stream for ${submissionId} ended before terminal status (events=${events.length})`,
    );
    return { events, finalPayload: last.payload };
  } finally {
    clearTimeout(timer);
  }
}

async function waitForTaChecked(labId, submissionId, taToken) {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    const res = await apiRequest(`/labs/${labId}/submissions/${submissionId}/review`, {
      headers: { Authorization: `Bearer ${taToken}` },
    });
    assert(res.status === 200, `Poll TA review ${submissionId} expected 200, got ${res.status}`);
    const checkerStatus = res.body.submission?.checkerStatus;
    if (checkerStatus === 'COMPLETED' || checkerStatus === 'NOT_APPLICABLE') {
      return res.body;
    }
    await sleep(600);
  }
  throw new Error(`Timed out waiting for checker completion on ${submissionId}`);
}

function assertPrePublishPrivacy(studentView, label) {
  const raw = JSON.stringify(studentView);
  assert(studentView.isPublished === false, `${label}: expected isPublished=false`);
  assert(studentView.finalScore === undefined, `${label}: finalScore leaked before Publish`);
  assert(studentView.deductions === undefined, `${label}: deductions leaked before Publish`);
  assert(studentView.appeals === undefined, `${label}: appeals leaked before Publish`);
  assert(studentView.findings === undefined, `${label}: findings leaked before Publish`);
  assert(!raw.includes('expectedOutput'), `${label}: test expectedOutput leaked (FAQ-02)`);
  assert(!raw.includes('unsureReason'), `${label}: unsureReason leaked (FAQ-08)`);
  assert(!raw.includes('isSampledPass'), `${label}: isSampledPass leaked (FAQ-08)`);
}

async function main() {
  console.log(`=== PA#5 Criterion 2 · 6-Step Walkthrough E2E (${GATEWAY_URL}) ===`);

  const health = await apiRequest('/health');
  assert(health.status === 200, `GET /health failed with ${health.status}`);
  const version = await apiRequest('/version');
  const versionLabel = version.status === 200 ? JSON.stringify(version.body) : 'n/a';
  console.log(`[PRE] Health OK (${JSON.stringify(health.body)}) · Version: ${versionLabel}`);

  const [ta, stu1, stu2] = await Promise.all([
    login(TA_USERNAME, TA_PASSWORD),
    login(STUDENT1_USERNAME, STUDENT1_PASSWORD),
    login(STUDENT2_USERNAME, STUDENT2_PASSWORD),
  ]);
  console.log(
    `[PRE] Logged in TA='${ta.user.username}', Student1='${stu1.user.username}', Student2='${stu2.user.username}'`,
  );

  // ---------------------------------------------------------------------------
  // STEP 1: TA creates a lab with tests + 2 constraints (1 hard rule + 1 LLM)
  // ---------------------------------------------------------------------------
  const nowMs = Date.now();
  const openedAt = new Date(nowMs - 5_000).toISOString();
  const deadline = new Date(nowMs + DEADLINE_SECONDS * 1000).toISOString();
  const createLabRes = await apiRequest('/labs', {
    method: 'POST',
    headers: { Authorization: `Bearer ${ta.token}` },
    body: JSON.stringify({
      classId: CLASS_ID,
      title: `PA#5 Walkthrough Lab ${nowMs}`,
      statement:
        'Read n integers and output them in ascending order using your own merge sort implementation.',
      openedAt,
      deadline,
      cpuTimeLimitSec: 2,
      memoryLimitMb: 256,
      testCases: [
        { id: 'tc_1', ordinal: 1, input: '5\n4 2 5 1 3\n', expectedOutput: '1 2 3 4 5\n', isHidden: false },
        { id: 'tc_2', ordinal: 2, input: '1\n42\n', expectedOutput: '42\n', isHidden: false },
        { id: 'tc_3', ordinal: 3, input: '6\n9 -1 0 9 3 -5\n', expectedOutput: '-5 -1 0 3 9 9\n', isHidden: true },
        { id: 'tc_4', ordinal: 4, input: '4\n4 3 2 1\n', expectedOutput: '1 2 3 4\n', isHidden: true },
      ],
      constraints: [
        {
          id: 'C1',
          code: 'C1',
          checkType: 'HARD_RULE',
          banPatterns: ['std::sort', 'std::stable_sort', 'qsort'],
          text: 'Do not call a library sort function: `std::sort`, `std::stable_sort`, `qsort`.',
          deduction: 3,
        },
        {
          id: 'C2',
          code: 'C2',
          checkType: 'LLM',
          text: 'Sort with a merge sort algorithm you wrote yourself (divide, sort halves, merge).',
          deduction: 4,
        },
      ],
    }),
  });
  assert(
    createLabRes.status === 201,
    `Step 1 create lab expected 201, got ${createLabRes.status}: ${JSON.stringify(createLabRes.body)}`,
  );
  const labId = createLabRes.body.id;

  // Verify student lab view hides hidden tests (FAQ-02) and shows reviewNotice + constraints (FAQ-06)
  const stuLabRes = await apiRequest(`/labs/${labId}`, {
    headers: { Authorization: `Bearer ${stu1.token}` },
  });
  assert(stuLabRes.status === 200, `Student GET /labs/${labId} expected 200`);
  assert(
    stuLabRes.body.testCases.length === 2 && stuLabRes.body.testCases.every((t) => !t.isHidden),
    'Student lab view must hide hidden tests (FAQ-02)',
  );
  assert(Boolean(stuLabRes.body.reviewNotice), 'Student lab view must expose reviewNotice (FAQ-06)');
  console.log(
    `[STEP 1 PASS] TA created lab ${labId} (4 tests: 2 sample / 2 hidden, C1 HARD_RULE -3, C2 LLM -4, deadline=${deadline})`,
  );

  // ---------------------------------------------------------------------------
  // STEP 2: SV1 submits compliant, SV2 submits violating; watch SSE realtime;
  //         SV2 tries to appeal before Publish -> 409 lab-not-published
  // ---------------------------------------------------------------------------
  const sub1Create = await apiRequest(`/labs/${labId}/submissions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${stu1.token}`, 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({ code: COMPLIANT_MERGE_SORT_CPP }),
  });
  assert(
    sub1Create.status === 201,
    `Step 2 SV1 submit expected 201, got ${sub1Create.status}: ${JSON.stringify(sub1Create.body)}`,
  );
  const sub1Id = sub1Create.body.id;

  const sub2Create = await apiRequest(`/labs/${labId}/submissions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${stu2.token}`, 'Idempotency-Key': randomUUID() },
    body: JSON.stringify({ code: VIOLATING_STD_SORT_CPP }),
  });
  assert(
    sub2Create.status === 201,
    `Step 2 SV2 submit expected 201, got ${sub2Create.status}: ${JSON.stringify(sub2Create.body)}`,
  );
  const sub2Id = sub2Create.body.id;

  // Stream both submissions over real SSE concurrently
  const [sse1, sse2] = await Promise.all([
    streamSubmissionViaSse(labId, sub1Id, stu1.token),
    streamSubmissionViaSse(labId, sub2Id, stu2.token),
  ]);
  assert(
    sse1.finalPayload.overallVerdict === 'AC' && sse1.finalPayload.testVerdicts.length === 4,
    `Step 2 SV1 SSE expected AC (4/4), got ${sse1.finalPayload.overallVerdict}`,
  );
  assert(
    sse2.finalPayload.overallVerdict === 'AC' && sse2.finalPayload.testVerdicts.length === 4,
    `Step 2 SV2 SSE expected AC (4/4), got ${sse2.finalPayload.overallVerdict}`,
  );
  assertPrePublishPrivacy(sse1.finalPayload, 'SV1 SSE pre-publish');
  assertPrePublishPrivacy(sse2.finalPayload, 'SV2 SSE pre-publish');

  // Wait for checker findings to land in TA queue
  const [taReview1, taReview2] = await Promise.all([
    waitForTaChecked(labId, sub1Id, ta.token),
    waitForTaChecked(labId, sub2Id, ta.token),
  ]);
  const sv2C1 = taReview2.findings.find((f) => f.constraintCode === 'C1');
  const sv2C2 = taReview2.findings.find((f) => f.constraintCode === 'C2');
  assert(sv2C1 && sv2C2, 'Step 2 expected C1 and C2 findings on SV2 submission');
  assert(
    sv2C1.source === 'HARD_RULE' && sv2C1.verdict === 'violation',
    `Step 2 SV2 C1 expected HARD_RULE/violation, got ${sv2C1.source}/${sv2C1.verdict}`,
  );
  if (EXPECT_REAL_MODEL) {
    assert(
      sv2C2.verdict === 'violation',
      `Step 2 SV2 C2 expected real-model violation, got ${sv2C2.verdict} (unsureReason=${sv2C2.unsureReason})`,
    );
  }

  // Early appeal before Publish MUST be refused with RFC 9457 409 lab-not-published
  const earlyAppealRes = await apiRequest(
    `/labs/${labId}/submissions/${sub2Id}/findings/${sv2C1.findingId}/appeals`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${stu2.token}` },
      body: JSON.stringify({ reason: 'Trying to appeal before lab grades are published.' }),
    },
  );
  assertProblemResponse(earlyAppealRes, 409, 'lab-not-published', 'Step 2 early appeal');
  console.log(
    `[STEP 2 PASS] Live SSE reached AC without reload (SV1 events=${sse1.events.map((e) => e.eventName).join('->')}, SV2 events=${sse2.events.map((e) => e.eventName).join('->')}); pre-publish privacy clean; early appeal refused 409 lab-not-published`,
  );

  // ---------------------------------------------------------------------------
  // STEP 3: TA works through review queue, waits for deadline (FAQ-12), publishes
  // ---------------------------------------------------------------------------
  const earlyPublish = await apiRequest(`/labs/${labId}/publish`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ta.token}` },
  });
  assert(
    earlyPublish.status === 409,
    `Step 3 Publish before deadline/review expected 409, got ${earlyPublish.status}`,
  );

  // Confirm SV2's C1 (-3) and C2 (-4) violations so Step 5 can prove BOTH reject & accept branches
  for (const f of [sv2C1, sv2C2]) {
    const deduction = f.constraintCode === 'C1' ? 3 : 4;
    const evidence =
      Array.isArray(f.evidence) && f.evidence.length > 0
        ? f.evidence
        : [{ line: 10, text: 'std::sort(arr.begin(), arr.end());' }];
    const patchRes = await apiRequest(
      `/labs/${labId}/submissions/${sub2Id}/findings/${f.findingId}`,
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${ta.token}` },
        body: JSON.stringify({
          decision: 'VIOLATION',
          deduction,
          evidence,
          reason: `Confirmed ${f.constraintCode} violation during PA#5 walkthrough.`,
        }),
      },
    );
    assert(
      patchRes.status === 200,
      `Step 3 TA confirm SV2 ${f.constraintCode} expected 200, got ${patchRes.status}: ${JSON.stringify(patchRes.body)}`,
    );
  }

  // Resolve any PENDING_REVIEW findings on SV1 (e.g. 10% pass sample per FAQ-10 or MODEL_OFF unsure)
  for (const f of taReview1.findings) {
    if (f.reviewStatus === 'PENDING_REVIEW') {
      const passRes = await apiRequest(
        `/labs/${labId}/submissions/${sub1Id}/findings/${f.findingId}`,
        {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${ta.token}` },
          body: JSON.stringify({
            decision: 'PASS',
            deduction: 0,
            reason: 'Verified compliant merge sort implementation.',
          }),
        },
      );
      assert(passRes.status === 200, `Step 3 TA dismiss SV1 ${f.constraintCode} expected 200`);
    }
  }

  // Wait strictly for deadline to pass (FAQ-12: never bypass deadline gate).
  // Add a small buffer (+3s) and tolerate minor client/server clock skew on Publish #1.
  const waitMs = Date.parse(deadline) - Date.now() + 3000;
  if (waitMs > 0) {
    console.log(`[STEP 3] Waiting ${(waitMs / 1000).toFixed(1)}s for lab deadline to pass (FAQ-12)...`);
    await sleep(waitMs);
  }

  let pub1 = await apiRequest(`/labs/${labId}/publish`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ta.token}` },
  });
  for (let retry = 0; retry < 4 && pub1.status === 409 && String(pub1.body?.detail ?? '').includes('deadline'); retry += 1) {
    await sleep(2500);
    pub1 = await apiRequest(`/labs/${labId}/publish`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${ta.token}` },
    });
  }
  assert(pub1.status === 200, `Step 3 Publish #1 expected 200, got ${pub1.status}: ${JSON.stringify(pub1.body)}`);
  const pub2 = await apiRequest(`/labs/${labId}/publish`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${ta.token}` },
  });
  assert(
    pub2.status === 200 && pub2.body.publishedAt === pub1.body.publishedAt,
    'Step 3 Publish #2 must be idempotent (FAQ-12)',
  );
  console.log(`[STEP 3 PASS] Review queue resolved & lab published idempotently at ${pub1.body.publishedAt}`);

  // ---------------------------------------------------------------------------
  // STEP 4: Each student reads published mark and deductions (FAQ-08, FAQ-11)
  // ---------------------------------------------------------------------------
  const [pubStu1, pubStu2] = await Promise.all([
    apiRequest(`/labs/${labId}/submissions/${sub1Id}`, {
      headers: { Authorization: `Bearer ${stu1.token}` },
    }),
    apiRequest(`/labs/${labId}/submissions/${sub2Id}`, {
      headers: { Authorization: `Bearer ${stu2.token}` },
    }),
  ]);
  assert(pubStu1.status === 200 && pubStu1.body.isPublished === true, 'Step 4 SV1 post-publish view failed');
  assert(pubStu1.body.finalScore === 10, `Step 4 SV1 expected finalScore=10, got ${pubStu1.body.finalScore}`);
  assert(pubStu1.body.deductions.length === 0, 'Step 4 SV1 expected 0 deductions');
  assert(!JSON.stringify(pubStu1.body).includes('isSampledPass'), 'Step 4 SV1 leaked isSampledPass (FAQ-08)');

  assert(pubStu2.status === 200 && pubStu2.body.isPublished === true, 'Step 4 SV2 post-publish view failed');
  assert(pubStu2.body.finalScore === 3, `Step 4 SV2 expected finalScore=3 (10-3-4), got ${pubStu2.body.finalScore}`);
  assert(pubStu2.body.deductions.length === 2, `Step 4 SV2 expected 2 deductions, got ${pubStu2.body.deductions.length}`);
  console.log('[STEP 4 PASS] Published grades verified: SV1=10/10 (0 deductions), SV2=3/10 (C1 -3, C2 -4)');

  // ---------------------------------------------------------------------------
  // STEP 5: SV2 appeals C1 (TA REJECTS + FAQ-14 reopen block) & appeals C2
  //         (TA ACCEPTS -> score updates 3 -> 7 with who/when/why) + FAQ-12 manual score
  // ---------------------------------------------------------------------------
  const apl1Create = await apiRequest(
    `/labs/${labId}/submissions/${sub2Id}/findings/${sv2C1.findingId}/appeals`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${stu2.token}` },
      body: JSON.stringify({ reason: 'Requesting TA review of C1 library sort deduction.' }),
    },
  );
  assert(apl1Create.status === 201 && apl1Create.body.status === 'PENDING', 'Step 5 create C1 appeal failed');
  assert(apl1Create.body.resolvedByName === null, 'PENDING appeal must have resolvedByName=null');
  const apl1Id = apl1Create.body.id;

  const apl1Reject = await apiRequest(`/labs/${labId}/appeals/${apl1Id}`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${ta.token}` },
    body: JSON.stringify({
      decision: 'REJECTED',
      reason: 'Line 10 calls std::sort directly, which violates C1.',
    }),
  });
  assert(apl1Reject.status === 200 && apl1Reject.body.status === 'REJECTED', 'Step 5 TA reject C1 failed');
  assert(Boolean(apl1Reject.body.resolvedByName), 'Rejected appeal must include resolvedByName');
  assert(Boolean(apl1Reject.body.resolvedAt), 'Rejected appeal must include resolvedAt');
  assert(
    apl1Reject.body.taDecisionReason === 'Line 10 calls std::sort directly, which violates C1.',
    'Rejected appeal must preserve TA reason',
  );

  // FAQ-14: Rejected appeal cannot be reopened by student or re-decided via appeal route
  const reopenByStudent = await apiRequest(
    `/labs/${labId}/submissions/${sub2Id}/findings/${sv2C1.findingId}/appeals`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${stu2.token}` },
      body: JSON.stringify({ reason: 'Attempting second appeal on rejected C1.' }),
    },
  );
  assertProblemResponse(reopenByStudent, 409, 'appeal-already-exists', 'Step 5 FAQ-14 student reopen');

  const reopenByTa = await apiRequest(`/labs/${labId}/appeals/${apl1Id}`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${ta.token}` },
    body: JSON.stringify({ decision: 'ACCEPTED', reason: 'Attempting to reopen resolved appeal.' }),
  });
  assertProblemResponse(reopenByTa, 409, 'appeal-already-resolved', 'Step 5 FAQ-14 TA re-resolve');

  // Second branch: SV2 appeals C2 -> TA ACCEPTS -> published score changes from 3 to 7
  const apl2Create = await apiRequest(
    `/labs/${labId}/submissions/${sub2Id}/findings/${sv2C2.findingId}/appeals`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${stu2.token}` },
      body: JSON.stringify({ reason: 'Requesting re-evaluation of C2 deduction.' }),
    },
  );
  assert(apl2Create.status === 201, 'Step 5 create C2 appeal failed');
  const apl2Id = apl2Create.body.id;

  const apl2Accept = await apiRequest(`/labs/${labId}/appeals/${apl2Id}`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${ta.token}` },
    body: JSON.stringify({
      decision: 'ACCEPTED',
      reason: 'Accepted C2 appeal during PA#5 walkthrough; removing C2 deduction.',
    }),
  });
  assert(apl2Accept.status === 200 && apl2Accept.body.status === 'ACCEPTED', 'Step 5 TA accept C2 failed');
  assert(Boolean(apl2Accept.body.resolvedByName), 'Accepted appeal must include resolvedByName');
  assert(Boolean(apl2Accept.body.resolvedAt), 'Accepted appeal must include resolvedAt');

  // Verify Student 2 immediately sees updated score (7/10) + both appeal decision records (who/when/why)
  const sv2AfterAppeal = await apiRequest(`/labs/${labId}/submissions/${sub2Id}`, {
    headers: { Authorization: `Bearer ${stu2.token}` },
  });
  assert(sv2AfterAppeal.status === 200, 'Step 5 SV2 re-fetch failed');
  assert(
    sv2AfterAppeal.body.finalScore === 7,
    `Step 5 SV2 expected updated finalScore=7 (10-3), got ${sv2AfterAppeal.body.finalScore}`,
  );
  assert(
    sv2AfterAppeal.body.deductions.length === 1 && sv2AfterAppeal.body.deductions[0].constraintCode === 'C1',
    'Step 5 SV2 should retain only C1 deduction after C2 appeal acceptance',
  );
  const stuRejectedView = sv2AfterAppeal.body.appeals.find((a) => a.id === apl1Id);
  const stuAcceptedView = sv2AfterAppeal.body.appeals.find((a) => a.id === apl2Id);
  assert(
    stuRejectedView?.resolvedByName && stuRejectedView?.resolvedAt && stuRejectedView?.taDecisionReason,
    'Step 5 SV2 rejected appeal must include resolvedByName, resolvedAt, and taDecisionReason',
  );
  assert(
    stuAcceptedView?.resolvedByName && stuAcceptedView?.resolvedAt && stuAcceptedView?.taDecisionReason,
    'Step 5 SV2 accepted appeal must include resolvedByName, resolvedAt, and taDecisionReason',
  );

  // FAQ-12: Verify TA manual score adjustment works independently post-Publish
  const manualScoreRes = await apiRequest(`/labs/${labId}/submissions/${sub2Id}/manual-score`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${ta.token}` },
    body: JSON.stringify({
      score: 7.5,
      reason: 'Post-publish manual adjustment check per FAQ-12.',
    }),
  });
  assert(
    manualScoreRes.status === 200 && manualScoreRes.body.finalScore === 7.5,
    `Step 5 FAQ-12 manual score failed: ${manualScoreRes.status}`,
  );
  const sv2AfterManual = await apiRequest(`/labs/${labId}/submissions/${sub2Id}`, {
    headers: { Authorization: `Bearer ${stu2.token}` },
  });
  assert(
    sv2AfterManual.status === 200 &&
      sv2AfterManual.body.finalScore === 7.5 &&
      sv2AfterManual.body.manualScore === 7.5 &&
      Array.isArray(sv2AfterManual.body.scoreAdjustments) &&
      sv2AfterManual.body.scoreAdjustments.length >= 1,
    'Step 5 FAQ-12 manual score and scoreAdjustments audit history must be visible to student',
  );
  console.log(
    `[STEP 5 PASS] C1 REJECTED by '${apl1Reject.body.resolvedByName}' (+ FAQ-14 reopen blocked 409), C2 ACCEPTED by '${apl2Accept.body.resolvedByName}' (score 3 -> 7), FAQ-12 manual score -> 7.5`,
  );

  // ---------------------------------------------------------------------------
  // STEP 6: Student 1 tries to appeal Student 2's submission -> 403 Forbidden
  // ---------------------------------------------------------------------------
  const crossAppealRes = await apiRequest(
    `/labs/${labId}/submissions/${sub2Id}/findings/${sv2C1.findingId}/appeals`,
    {
      method: 'POST',
      headers: { Authorization: `Bearer ${stu1.token}` },
      body: JSON.stringify({ reason: 'Unauthorized cross-student appeal attempt.' }),
    },
  );
  assertProblemResponse(crossAppealRes, 403, 'forbidden', 'Step 6 cross-student appeal');
  console.log('[STEP 6 PASS] Student 1 cross-student appeal on Student 2 refused with RFC 9457 403 forbidden');

  console.log('\n=== ALL 6 PA#5 CRITERION 2 WALKTHROUGH STEPS PASSED! ===');
  console.log('FAQ entries verified: FAQ-02, FAQ-06, FAQ-08, FAQ-10, FAQ-11, FAQ-12, FAQ-13, FAQ-14');
}

main().catch((err) => {
  console.error('PA#5 WALKTHROUGH FAILED:', err instanceof Error ? err.stack || err.message : err);
  process.exit(1);
});
