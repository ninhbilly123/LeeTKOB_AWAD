import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  computePercentile,
  formatReport,
  resolveApiBaseUrl,
  runLoadTest,
} from "./load-test.mjs";
import { buildLoadTestCppSolution } from "./solutions.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));

function makeResponse(status, body, extraHeaders = {}) {
  return {
    status,
    headers: new Headers({
      "content-type": "application/json",
      ...extraHeaders,
    }),
    text: async () =>
      body === null || body === undefined ? "" : JSON.stringify(body),
  };
}

/**
 * Deterministic in-process mock Gateway modeling PA#5 endpoints:
 *   /api/health, /api/version, /api/auth/login, /api/auth/register,
 *   /api/classes, /api/classes/join, /api/classes/:classId/labs,
 *   /api/labs/:labId/submissions (with cursor pagination + Idempotency-Key),
 *   and /api/admin/observability.
 */
function createMockGatewayFetch(options = {}) {
  const {
    rateLimitFirstAttemptSlots = new Set(),
    fail500Slot = null,
    duplicateStudentSlot = null,
    pageSize = 35,
    extraCheckDrainPolls = 1,
  } = options;

  const usersByToken = new Map();
  const enrolledByUserId = new Map();
  const labs = new Map();
  const submissionsByLab = new Map();
  const idempotencyCache = new Map();
  const submitAttemptsByUserId = new Map();

  let userSeq = 0;
  let subSeq = 0;
  let inFlightSubmits = 0;
  let maxInFlightSubmits = 0;
  let pollCounter = 0;
  let postJudgeObsPolls = 0;

  const taUser = {
    id: "usr_pa5_ta1",
    username: "marking_ta1",
    role: "TA",
    classIds: ["class_pa5_cs101"],
  };
  const obsUser = {
    id: "usr_pa5_observer",
    username: "marking_observer",
    role: "OBSERVER",
    classIds: [],
  };
  usersByToken.set("tok_ta", taUser);
  usersByToken.set("tok_obs", obsUser);

  const fetchImpl = async (rawUrl, init = {}) => {
    const url = new URL(rawUrl);
    const path = url.pathname;
    const method = (init.method || "GET").toUpperCase();
    const headers = init.headers || {};
    const authHeader = headers.Authorization || headers.authorization || "";
    const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
    const body = init.body ? JSON.parse(init.body) : null;

    if (method === "GET" && path === "/api/health") {
      return makeResponse(200, {
        status: "ok",
        persistence: "postgres",
        commit: "pa5abc123456",
      });
    }
    if (method === "GET" && path === "/api/version") {
      return makeResponse(200, {
        commit: "pa5abc123456",
        buildTime: "2026-12-17T00:00:00Z",
        service: "leetkob-gateway",
      });
    }
    if (method === "POST" && path === "/api/auth/login") {
      if (
        body?.username === "marking_ta1" &&
        body?.password === "TaSecretPass!123"
      ) {
        return makeResponse(200, { accessToken: "tok_ta", user: taUser });
      }
      if (
        body?.username === "marking_observer" &&
        body?.password === "ObsSecretPass!123"
      ) {
        return makeResponse(200, { accessToken: "tok_obs", user: obsUser });
      }
      return makeResponse(401, { status: 401, detail: "Invalid credentials" });
    }
    if (method === "GET" && path === "/api/classes") {
      return makeResponse(200, {
        items: [
          { id: "class_pa5_cs101", code: "PA5-CS101", inviteCode: "PA5-CS101" },
        ],
        nextCursor: null,
      });
    }
    if (method === "POST" && path === "/api/classes/class_pa5_cs101/labs") {
      assert.equal(bearer, "tok_ta");
      const labId = `lab_mock_${labs.size + 1}`;
      labs.set(labId, {
        id: labId,
        title: body.title,
        constraints: body.constraints,
      });
      submissionsByLab.set(labId, []);
      return makeResponse(201, {
        id: labId,
        classId: "class_pa5_cs101",
        title: body.title,
      });
    }
    if (method === "POST" && path === "/api/auth/register") {
      userSeq += 1;
      const slotMatch = /_s(\d+)$/.exec(body.username || "");
      const slot = slotMatch ? Number.parseInt(slotMatch[1], 10) : userSeq;
      const id = `std_load_${userSeq}`;
      const token = `tok_student_${userSeq}`;
      const user = {
        id,
        slot,
        username: body.username,
        role: "STUDENT",
        classIds: [],
      };
      usersByToken.set(token, user);
      enrolledByUserId.set(id, new Set());
      return makeResponse(201, { accessToken: token, user });
    }
    if (method === "POST" && path === "/api/classes/join") {
      const user = usersByToken.get(bearer);
      if (!user || body?.inviteCode !== "PA5-CS101") {
        return makeResponse(404, { status: 404, detail: "Invalid inviteCode" });
      }
      enrolledByUserId.get(user.id).add("class_pa5_cs101");
      return makeResponse(200, {
        id: "class_pa5_cs101",
        inviteCode: "PA5-CS101",
      });
    }

    const submitMatch = /^\/api\/labs\/([^/]+)\/submissions$/.exec(path);
    if (method === "POST" && submitMatch) {
      const labId = decodeURIComponent(submitMatch[1]);
      const user = usersByToken.get(bearer);
      if (!user || !enrolledByUserId.get(user.id)?.has("class_pa5_cs101")) {
        return makeResponse(403, { status: 403, detail: "Not enrolled" });
      }

      inFlightSubmits += 1;
      if (inFlightSubmits > maxInFlightSubmits) {
        maxInFlightSubmits = inFlightSubmits;
      }
      // Small async yield so concurrent Promise.all requests genuinely overlap in flight
      await new Promise((r) => setTimeout(r, 8));
      inFlightSubmits -= 1;

      const attempt = (submitAttemptsByUserId.get(user.id) ?? 0) + 1;
      submitAttemptsByUserId.set(user.id, attempt);

      if (fail500Slot === user.slot) {
        return makeResponse(500, {
          status: 500,
          detail: "Simulated upstream 500",
        });
      }
      if (rateLimitFirstAttemptSlots.has(user.slot) && attempt === 1) {
        return makeResponse(
          429,
          { status: 429, detail: "Rate limited" },
          { "retry-after": "0.01" },
        );
      }

      const idempKey = headers["Idempotency-Key"] || headers["idempotency-key"];
      const cacheKey = `${user.id}:${idempKey}`;
      if (idempotencyCache.has(cacheKey)) {
        return makeResponse(201, idempotencyCache.get(cacheKey));
      }

      subSeq += 1;
      const sub = {
        id: `sub_${subSeq}`,
        labId,
        studentId: user.id,
        status: "QUEUED",
        overallVerdict: null,
        submittedAt: new Date().toISOString(),
        idempotencyKey: idempKey,
      };
      submissionsByLab.get(labId).push(sub);

      if (duplicateStudentSlot === user.slot) {
        submissionsByLab.get(labId).push({
          ...sub,
          id: `sub_${subSeq}_dup`,
        });
      }

      const responseBody = { id: sub.id, status: "QUEUED" };
      idempotencyCache.set(cacheKey, responseBody);
      return makeResponse(201, responseBody);
    }

    if (method === "GET" && submitMatch) {
      const labId = decodeURIComponent(submitMatch[1]);
      assert.equal(bearer, "tok_ta");
      const rows = submissionsByLab.get(labId) || [];
      const cursorParam = url.searchParams.get("cursor");
      const offset = cursorParam ? Number.parseInt(cursorParam, 10) : 0;

      if (offset === 0) {
        pollCounter += 1;
        // Progressively mark queued rows COMPLETED across polls
        const targetDone = Math.min(rows.length, pollCounter * 40);
        for (let i = 0; i < targetDone; i += 1) {
          rows[i].status = "COMPLETED";
          rows[i].overallVerdict = "AC";
        }
      }

      const slice = rows.slice(offset, offset + pageSize);
      const nextCursor =
        offset + pageSize < rows.length ? String(offset + pageSize) : null;
      return makeResponse(200, {
        labId,
        isPublished: false,
        submissions: slice,
        nextCursor,
      });
    }

    if (method === "GET" && path === "/api/admin/observability") {
      assert.equal(bearer, "tok_obs");
      const labEntries = [...labs.values()];
      const activeLab = labEntries[0];
      const rows = activeLab ? submissionsByLab.get(activeLab.id) || [] : [];
      const judgedCount = rows.filter((r) => r.status === "COMPLETED").length;

      let totalDepth = rows.length - judgedCount;
      if (rows.length > 0 && judgedCount === rows.length) {
        postJudgeObsPolls += 1;
        totalDepth = postJudgeObsPolls <= extraCheckDrainPolls ? 3 : 0;
      }

      const calls = judgedCount;
      const estimatedCostUsd = Number((calls * 0.00182).toFixed(6));
      return makeResponse(200, {
        generatedAt: new Date().toISOString(),
        persistenceMode: "postgres",
        queue: { totalDepth },
        llm: { totalCalls: calls },
        usage: {
          totalEstimatedCostUsd: estimatedCostUsd,
          byLab: activeLab
            ? [
                {
                  labId: activeLab.id,
                  labTitle: activeLab.title,
                  classCode: "PA5-CS101",
                  calls,
                  inputTokens: calls * 1100,
                  outputTokens: calls * 145,
                  estimatedCostUsd,
                  capStatus: "OK",
                },
              ]
            : [],
        },
        unsure: {
          totalFindings: calls * 2,
          unsureCount: rows.length > 0 ? 3 : 0,
          unsureRatePct:
            calls > 0 ? Number(((3 / (calls * 2)) * 100).toFixed(2)) : 0,
        },
      });
    }

    return makeResponse(404, {
      status: 404,
      detail: `Unhandled mock route: ${method} ${path}`,
    });
  };

  return {
    fetchImpl,
    getMaxInFlightSubmits: () => maxInFlightSubmits,
    getSubmissionsForFirstLab: () => {
      const first = [...submissionsByLab.values()][0];
      return first || [];
    },
  };
}

test("runs full 80-student concurrent burst <= 10s, retries 429 idempotently, paginates submissions, reports all 9 rubric metrics, and leaks zero secrets", async () => {
  const rateLimitedSlots = new Set([3, 17, 29, 44, 61, 80]);
  const mock = createMockGatewayFetch({
    rateLimitFirstAttemptSlots: rateLimitedSlots,
    pageSize: 35,
    extraCheckDrainPolls: 1,
  });

  const logs = [];
  const report = await runLoadTest(
    {
      baseUrl: "https://leetkob.example.test",
      taUsername: "marking_ta1",
      taPassword: "TaSecretPass!123",
      observerUsername: "marking_observer",
      observerPassword: "ObsSecretPass!123",
      studentCount: 80,
      prepConcurrency: 16,
      pollIntervalMs: 15,
      retryBaseDelayMs: 10,
      maxWaitMs: 15_000,
    },
    {
      fetchImpl: mock.fetchImpl,
      logFn: (line) => logs.push(line),
    },
  );

  // Confirm genuinely concurrent dispatch (not sequential 1-by-1!)
  assert.ok(
    mock.getMaxInFlightSubmits() >= 10,
    `Expected >= 10 concurrent in-flight submits, saw ${mock.getMaxInFlightSubmits()}`,
  );

  // Confirm all 9 Rubric Criterion 4 metrics
  assert.equal(report.acceptedCount, 80);
  assert.equal(report.judgedCount, 80);
  assert.equal(report.verdictBreakdown.AC, 80);
  assert.equal(report.failedCount, 0);
  assert.equal(report.http5xxCount, 0);
  assert.equal(report.retried429Count, 6);
  assert.equal(report.duplicatedCount, 0);
  assert.equal(report.serverSubmissionRows, 80);
  assert.equal(report.distinctStudentsOnServer, 80);
  assert.ok(
    typeof report.judgeLatencyP50Ms === "number" &&
      report.judgeLatencyP50Ms >= 0,
  );
  assert.ok(
    typeof report.judgeLatencyP95Ms === "number" &&
      report.judgeLatencyP95Ms >= report.judgeLatencyP50Ms,
  );
  assert.ok(report.queueDrainTimeMs >= report.judgeDrainTimeMs);
  assert.equal(report.modelCalls, 80);
  assert.equal(report.modelCostUsd, Number((80 * 0.00182).toFixed(6)));
  assert.equal(report.unsureDeltaCount, 3);
  assert.ok(
    report.sendDurationMs <= 10_000,
    `Expected send <= 10s, got ${report.sendDurationMs}ms`,
  );
  assert.equal(report.passedAllChecks, true);

  // Formatted report prints all 9 numbered lines and leaks zero secrets/tokens
  const combinedLogs = logs.join("\n");
  for (let i = 1; i <= 9; i += 1) {
    assert.ok(
      combinedLogs.includes(`${i}. `),
      `Missing metric line #${i} in formatted report`,
    );
  }
  assert.ok(
    !combinedLogs.includes("TaSecretPass!123"),
    "TA password leaked in output",
  );
  assert.ok(
    !combinedLogs.includes("ObsSecretPass!123"),
    "OBSERVER password leaked in output",
  );
  assert.ok(!combinedLogs.includes("tok_ta"), "TA JWT leaked in output");
  assert.ok(!combinedLogs.includes("tok_obs"), "OBSERVER JWT leaked in output");
});

test("reports 5xx failures and server-side duplicate rows honestly without hiding errors", async () => {
  const mock = createMockGatewayFetch({
    fail500Slot: 5,
    duplicateStudentSlot: 12,
    extraCheckDrainPolls: 0,
  });

  const report = await runLoadTest(
    {
      baseUrl: "https://leetkob.example.test",
      taUsername: "marking_ta1",
      taPassword: "TaSecretPass!123",
      observerUsername: "marking_observer",
      observerPassword: "ObsSecretPass!123",
      studentCount: 20,
      prepConcurrency: 10,
      pollIntervalMs: 10,
      maxWaitMs: 10_000,
    },
    {
      fetchImpl: mock.fetchImpl,
      logFn: () => undefined,
    },
  );

  assert.equal(report.acceptedCount, 19);
  assert.equal(report.failedCount, 1);
  assert.equal(report.failuresByStatus["500"], 1);
  assert.equal(report.http5xxCount, 1);
  assert.equal(report.duplicatedCount, 1);
  assert.equal(report.passedAllChecks, false);

  const text = formatReport(report);
  assert.ok(text.includes("HTTP 500: 1"));
  assert.ok(text.includes("Overall Verdict:                  FAIL"));
});

test("resolveApiBaseUrl auto-detects /api vs direct Gateway root and computePercentile computes accurate quantiles", async () => {
  const rootApiUrl = await resolveApiBaseUrl(
    {
      baseUrl: "https://leetkob.mangament.io.vn/",
      explicitApiBaseUrl: "",
      requestTimeoutMs: 5000,
    },
    async (url) =>
      url.endsWith("/api/health")
        ? makeResponse(200, { status: "ok" })
        : makeResponse(404, {}),
  );
  assert.equal(rootApiUrl, "https://leetkob.mangament.io.vn/api");

  const directGatewayUrl = await resolveApiBaseUrl(
    {
      baseUrl: "http://gateway:3000",
      explicitApiBaseUrl: "",
      requestTimeoutMs: 5000,
    },
    async (url) =>
      url === "http://gateway:3000/health"
        ? makeResponse(200, { status: "ok" })
        : makeResponse(404, {}),
  );
  assert.equal(directGatewayUrl, "http://gateway:3000");

  assert.equal(computePercentile([], 0.5), null);
  assert.equal(computePercentile([100, 200, 300, 400, 500], 0.5), 300);
  assert.equal(computePercentile([100, 200, 300, 400, 500], 0.95), 480);
});

test("Dockerfile follows non-root pinned image & zero-mount rules and C++17 solutions contain zero PII or banned std::sort", () => {
  const dockerfile = readFileSync(join(__dirname, "Dockerfile"), "utf8");
  const dockerignore = readFileSync(join(__dirname, ".dockerignore"), "utf8");

  assert.match(dockerfile, /^FROM node:22\.14-alpine$/m);
  assert.ok(
    !dockerfile.includes(":latest"),
    "Dockerfile must never use :latest",
  );
  assert.match(dockerfile, /^USER node$/m);
  assert.ok(
    !/^\s*VOLUME\b/im.test(dockerfile),
    "Load container must require zero volume mounts",
  );
  assert.match(dockerfile, /^ENTRYPOINT \["node", "\/app\/load-test\.mjs"\]$/m);
  assert.ok(dockerignore.includes("RESULT.md"));
  assert.ok(dockerignore.includes(".env"));

  const s1 = buildLoadTestCppSolution(1);
  const s80 = buildLoadTestCppSolution(80);
  assert.notEqual(s1, s80);
  assert.ok(s1.includes("int main()"));
  assert.ok(!s1.includes("std::sort"));
  assert.ok(!s1.includes("qsort"));
  assert.ok(!s1.includes("@"));
});
