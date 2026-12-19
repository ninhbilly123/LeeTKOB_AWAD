#!/usr/bin/env node
/**
 * PA#5 Criterion 4 — Concurrent 80-Submission Load Test Runner (Task D5).
 *
 * Designed to run inside a non-root container with ZERO volume mounts and
 * network-only access (`load/Dockerfile`), driven strictly by environment variables.
 *
 * Lifecycle:
 *   1. Resolve API base URL (`BASE_URL` or `GATEWAY_URL`) and inspect `/health` + `/version`.
 *   2. Authenticate TA and read-only OBSERVER (or ADMIN fallback) accounts.
 *   3. Create a fresh timestamped lab (1 HARD_RULE + 1 semantic LLM constraint) so every run
 *      is cleanly isolated and re-runnable in the marking window.
 *   4. Prep phase (before starting the 10s submission clock): register `STUDENT_COUNT` (default 80)
 *      brand-new student accounts with unique timestamp prefixes and join them to the class via
 *      `inviteCode`.
 *   5. Burst phase: concurrently fire all 80 valid C++17 submissions (unique `Idempotency-Key`
 *      UUID v4 per student, automatic backoff retry on HTTP 429) within <= 10 seconds.
 *   6. Drain phase: poll up to `MAX_WAIT_SEC` (default 900s = 15 minutes) until all accepted
 *      submissions reach a final judge result AND the worker queue drains (`totalDepth === 0`).
 *   7. Audit duplicates across all paginated pages of `GET /labs/:labId/submissions` and read
 *      LLM calls + estimated USD spend for this `labId` from `GET /admin/observability`.
 *   8. Print all 9 rubric-mandated metrics clearly (zero secrets/tokens/passwords logged).
 */
import { randomBytes, randomUUID } from "node:crypto";
import process from "node:process";
import { pathToFileURL } from "node:url";
import {
  LOAD_TEST_CASES,
  LOAD_TEST_CONSTRAINTS,
  buildLoadTestCppSolution,
} from "./solutions.mjs";

const TERMINAL_JUDGE_STATUSES = new Set(["COMPLETED", "JUDGE_ERROR"]);

function parsePositiveInt(raw, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === "")
    return fallback;
  const n = Number.parseInt(String(raw).trim(), 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function parseBool(raw, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === "")
    return fallback;
  return ["1", "true", "yes", "on"].includes(String(raw).trim().toLowerCase());
}

export function resolveConfig(env = process.env) {
  const baseUrl = (env.BASE_URL || env.GATEWAY_URL || "").trim();
  const explicitApiBaseUrl = (env.API_BASE_URL || env.GATEWAY_URL || "").trim();
  const taUsername = (env.TA_USERNAME || env.TA_EMAIL || "").trim();
  const taPassword = env.TA_PASSWORD || "";
  const observerUsername = (
    env.OBSERVER_USERNAME ||
    env.OBSERVER_EMAIL ||
    env.ADMIN_USERNAME ||
    env.ADMIN_EMAIL ||
    ""
  ).trim();
  const observerPassword = env.OBSERVER_PASSWORD || env.ADMIN_PASSWORD || "";

  return {
    baseUrl,
    explicitApiBaseUrl,
    classId: (env.CLASS_ID || "").trim(),
    inviteCode: (env.INVITE_CODE || "").trim(),
    taUsername,
    taPassword,
    observerUsername,
    observerPassword,
    studentCount: parsePositiveInt(env.STUDENT_COUNT, 80),
    sendWindowBudgetSec: parsePositiveInt(env.SEND_WINDOW_BUDGET_SEC, 10),
    prepConcurrency: parsePositiveInt(env.PREP_CONCURRENCY, 8),
    maxRetriesOn429: parsePositiveInt(env.MAX_RETRIES_429, 5),
    retryBaseDelayMs: parsePositiveInt(env.RETRY_BASE_DELAY_MS, 250),
    pollIntervalMs: parsePositiveInt(env.POLL_INTERVAL_MS, 1000),
    maxWaitMs: parsePositiveInt(env.MAX_WAIT_SEC, 840) * 1000,
    requestTimeoutMs: parsePositiveInt(env.REQUEST_TIMEOUT_MS, 30000),
    deadlineMinutes: parsePositiveInt(env.LAB_DEADLINE_MINUTES, 60),
    outputJson: parseBool(env.OUTPUT_JSON, false),
    strictExit: parseBool(env.STRICT_EXIT, true),
  };
}

export function computePercentile(values, quantile) {
  if (!Array.isArray(values) || values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 1) return Math.round(sorted[0]);
  const pos = (sorted.length - 1) * quantile;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return Math.round(sorted[lo]);
  const weight = pos - lo;
  return Math.round(sorted[lo] * (1 - weight) + sorted[hi] * weight);
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function httpJson(fetchImpl, url, options = {}, timeoutMs = 30000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const response = await fetchImpl(url, {
      ...options,
      headers: {
        ...(options.body !== undefined
          ? { "Content-Type": "application/json" }
          : {}),
        ...(options.headers || {}),
      },
      signal: controller.signal,
    });
    const text = await response.text();
    let body = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text;
    }
    return { status: response.status, headers: response.headers, body };
  } catch (err) {
    const isAbort = err && typeof err === "object" && err.name === "AbortError";
    return {
      status: 0,
      headers: new Headers(),
      body: {
        error: isAbort ? "REQUEST_TIMEOUT" : "NETWORK_ERROR",
        message: err instanceof Error ? err.message : String(err),
      },
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Resolves the API base URL automatically whether the caller supplies:
 *   - https://leetkob.mangament.io.vn         (probes /api/health -> uses /api)
 *   - https://leetkob.mangament.io.vn/api     (uses as-is)
 *   - http://gateway:3000                     (probes /health -> uses root)
 */
export async function resolveApiBaseUrl(config, fetchImpl = fetch) {
  if (config.explicitApiBaseUrl) {
    return config.explicitApiBaseUrl.replace(/\/+$/, "");
  }
  const clean = config.baseUrl.replace(/\/+$/, "");
  if (!clean) {
    throw new Error(
      "Missing required environment variable BASE_URL (or GATEWAY_URL).",
    );
  }
  if (clean.endsWith("/api") || clean.endsWith("/v1")) {
    return clean;
  }

  const apiHealth = await httpJson(
    fetchImpl,
    `${clean}/api/health`,
    {},
    config.requestTimeoutMs,
  );
  if (
    apiHealth.status === 200 &&
    apiHealth.body &&
    typeof apiHealth.body === "object" &&
    "status" in apiHealth.body
  ) {
    return `${clean}/api`;
  }

  const rootHealth = await httpJson(
    fetchImpl,
    `${clean}/health`,
    {},
    config.requestTimeoutMs,
  );
  if (
    rootHealth.status === 200 &&
    rootHealth.body &&
    typeof rootHealth.body === "object" &&
    "status" in rootHealth.body
  ) {
    return clean;
  }

  return `${clean}/api`;
}

function parseRetryAfterMs(headers, attempt, baseDelayMs) {
  const retryAfter = headers?.get?.("retry-after");
  if (retryAfter) {
    const sec = Number.parseFloat(retryAfter);
    if (Number.isFinite(sec) && sec > 0) {
      return Math.min(10_000, Math.ceil(sec * 1000));
    }
  }
  const jitter = Math.floor(Math.random() * 120);
  return Math.min(5_000, baseDelayMs * 2 ** attempt + jitter);
}

async function runWithConcurrency(items, concurrency, workerFn) {
  const results = new Array(items.length);
  let nextIdx = 0;

  async function worker() {
    while (true) {
      const current = nextIdx;
      nextIdx += 1;
      if (current >= items.length) {
        return;
      }
      results[current] = await workerFn(items[current], current);
    }
  }

  const workerCount = Math.max(1, Math.min(concurrency, items.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

async function loginAccount(
  fetchImpl,
  apiBaseUrl,
  identifier,
  password,
  timeoutMs,
) {
  const payload = identifier.includes("@")
    ? { email: identifier, password }
    : { username: identifier, password };
  const res = await httpJson(
    fetchImpl,
    `${apiBaseUrl}/auth/login`,
    { method: "POST", body: JSON.stringify(payload) },
    timeoutMs,
  );
  if (res.status !== 200 || !res.body?.accessToken) {
    throw new Error(
      `Login failed for '${identifier}' (HTTP ${res.status}): ${res.body?.detail || "invalid credentials"}`,
    );
  }
  return {
    token: res.body.accessToken,
    user: res.body.user,
  };
}

async function fetchAllLabSubmissions(
  fetchImpl,
  apiBaseUrl,
  labId,
  taToken,
  timeoutMs,
) {
  const all = [];
  let cursor = null;
  let guardPages = 0;

  while (guardPages < 50) {
    guardPages += 1;
    const qs = new URLSearchParams({ limit: "100" });
    if (cursor) {
      qs.set("cursor", cursor);
    }
    const res = await httpJson(
      fetchImpl,
      `${apiBaseUrl}/labs/${encodeURIComponent(labId)}/submissions?${qs.toString()}`,
      { headers: { Authorization: `Bearer ${taToken}` } },
      timeoutMs,
    );
    if (res.status !== 200 || !Array.isArray(res.body?.submissions)) {
      throw new Error(
        `GET /labs/${labId}/submissions failed with HTTP ${res.status}`,
      );
    }
    all.push(...res.body.submissions);
    cursor = res.body.nextCursor ?? null;
    if (!cursor) {
      break;
    }
  }
  return all;
}

async function fetchObservabilitySnapshot(
  fetchImpl,
  apiBaseUrl,
  token,
  timeoutMs,
) {
  if (!token) return null;
  const res = await httpJson(
    fetchImpl,
    `${apiBaseUrl}/admin/observability`,
    { headers: { Authorization: `Bearer ${token}` } },
    timeoutMs,
  );
  if (res.status !== 200 || !res.body || typeof res.body !== "object") {
    return null;
  }
  return res.body;
}

function formatDurationSec(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "N/A";
  return `${(ms / 1000).toFixed(2)}s (${Math.round(ms)} ms)`;
}

export function formatReport(report) {
  const failedEntries = Object.entries(report.failuresByStatus);
  const failedDetail =
    failedEntries.length === 0
      ? "none"
      : failedEntries
          .map(([code, count]) => `HTTP ${code}: ${count}`)
          .join(", ");
  const verdictEntries = Object.entries(report.verdictBreakdown)
    .filter(([, count]) => count > 0)
    .map(([v, count]) => `${v}=${count}`)
    .join(", ");

  const lines = [
    "====================================================================",
    "LeeTKOB PA#5 Load Test Report (Criterion 4 — Concurrent Submissions)",
    "====================================================================",
    `Run Timestamp (UTC):      ${report.startedAtIso}`,
    `Target API URL:           ${report.apiBaseUrl}`,
    `Server Commit:            ${report.serverCommit}`,
    `Run ID / Lab ID:          ${report.runId} / ${report.labId}`,
    `Class ID:                 ${report.classId}`,
    "--------------------------------------------------------------------",
    `1. Submissions accepted:          ${report.acceptedCount} / ${report.targetStudentCount}`,
    `2. Reached final judge result:    ${report.judgedCount} / ${report.targetStudentCount} (${verdictEntries || "none"})`,
    `3. Failed submissions (by HTTP):  ${report.failedCount} (${failedDetail}; 429 retries: ${report.retried429Count})`,
    `4. Duplicated submissions:        ${report.duplicatedCount} (server rows: ${report.serverSubmissionRows}, distinct students: ${report.distinctStudentsOnServer})`,
    `5. Submit -> judge latency:       p50 = ${formatDurationSec(report.judgeLatencyP50Ms)} | p95 = ${formatDurationSec(report.judgeLatencyP95Ms)}`,
    `6. Queue drain time:              ${formatDurationSec(report.queueDrainTimeMs)} (judge-only: ${formatDurationSec(report.judgeDrainTimeMs)}; timedOut=${report.timedOut})`,
    `7. Reached LLM model:             ${report.modelCalls !== null ? report.modelCalls : "N/A (observer metrics unavailable)"}`,
    `8. Total LLM cost (USD):          ${report.modelCostUsd !== null ? `$${report.modelCostUsd.toFixed(6)}` : "N/A (observer metrics unavailable)"}${report.labCapStatus ? ` [capStatus=${report.labCapStatus}]` : ""}`,
    `9. Total send time (${report.targetStudentCount} reqs):     ${formatDurationSec(report.sendDurationMs)} (target <= ${report.sendWindowBudgetSec}s)`,
    "--------------------------------------------------------------------",
  ];

  if (report.llmInputTokens !== null && report.llmOutputTokens !== null) {
    lines.push(
      `LLM tokens (this lab):            input=${report.llmInputTokens} | output=${report.llmOutputTokens}`,
    );
  }
  if (report.unsureDeltaCount !== null) {
    lines.push(
      `Unsure findings delta (run):      +${report.unsureDeltaCount} (overall unsure rate: ${report.unsureRatePct}%)`,
    );
  }
  if (
    report.serverHttp5xxDelta !== null &&
    report.serverHttp5xxDelta !== undefined
  ) {
    lines.push(
      `Gateway HTTP 5xx delta (metrics): +${report.serverHttp5xxDelta}`,
    );
  }
  lines.push(
    `Server 5xx responses (burst):     ${report.http5xxCount}`,
    `Total container elapsed time:     ${formatDurationSec(report.totalElapsedMs)}`,
    `Overall Verdict:                  ${report.passedAllChecks ? "PASS" : "FAIL"}`,
    "====================================================================",
  );
  return lines.join("\n");
}

export async function runLoadTest(rawConfig = resolveConfig(), deps = {}) {
  const config = { ...resolveConfig({}), ...rawConfig };
  const fetchImpl = deps.fetchImpl ?? fetch;
  const nowFn = deps.nowFn ?? (() => Date.now());
  const sleepFn = deps.sleepFn ?? sleep;
  const logFn = deps.logFn ?? ((msg) => console.log(msg));

  if (!config.taUsername || !config.taPassword) {
    throw new Error(
      "Missing required TA credentials (TA_USERNAME and TA_PASSWORD).",
    );
  }

  const startedAtMs = nowFn();
  const startedAtIso = new Date(startedAtMs).toISOString();
  const runId = `pa5load_${startedAtMs}_${randomBytes(3).toString("hex")}`;
  const apiBaseUrl = await resolveApiBaseUrl(config, fetchImpl);

  logFn(
    `[load] Run ${runId} targeting ${apiBaseUrl} (${config.studentCount} concurrent students)`,
  );

  // 1. Health & release commit probe
  const [healthRes, versionRes] = await Promise.all([
    httpJson(fetchImpl, `${apiBaseUrl}/health`, {}, config.requestTimeoutMs),
    httpJson(fetchImpl, `${apiBaseUrl}/version`, {}, config.requestTimeoutMs),
  ]);
  if (healthRes.status !== 200) {
    throw new Error(
      `Target health check failed at ${apiBaseUrl}/health (HTTP ${healthRes.status}).`,
    );
  }
  const serverCommit =
    (versionRes.status === 200 && versionRes.body?.commit) ||
    healthRes.body?.commit ||
    "unknown";
  logFn(`[load] Health OK · server commit=${serverCommit}`);

  // 2. Authenticate TA & optional read-only OBSERVER
  const ta = await loginAccount(
    fetchImpl,
    apiBaseUrl,
    config.taUsername,
    config.taPassword,
    config.requestTimeoutMs,
  );
  let observerToken = null;
  if (config.observerUsername && config.observerPassword) {
    try {
      const obs = await loginAccount(
        fetchImpl,
        apiBaseUrl,
        config.observerUsername,
        config.observerPassword,
        config.requestTimeoutMs,
      );
      observerToken = obs.token;
      logFn(
        `[load] Authenticated OBSERVER/ADMIN read-only metrics account (role=${obs.user?.role}).`,
      );
    } catch (err) {
      logFn(
        `[load] WARN: Could not authenticate OBSERVER account (${err instanceof Error ? err.message : String(err)}). Metrics 7 & 8 will be reported as N/A.`,
      );
    }
  } else {
    logFn(
      "[load] WARN: OBSERVER_USERNAME/OBSERVER_PASSWORD not set. Metrics 7 & 8 will be N/A.",
    );
  }

  // Resolve CLASS_ID and INVITE_CODE automatically from TA's classes if omitted
  let classId = config.classId;
  let inviteCode = config.inviteCode;
  if (!classId || !inviteCode) {
    const classesRes = await httpJson(
      fetchImpl,
      `${apiBaseUrl}/classes?limit=50`,
      { headers: { Authorization: `Bearer ${ta.token}` } },
      config.requestTimeoutMs,
    );
    if (classesRes.status !== 200 || !Array.isArray(classesRes.body?.items)) {
      throw new Error(`Failed to list TA classes (HTTP ${classesRes.status}).`);
    }
    const chosen = classId
      ? classesRes.body.items.find((c) => c.id === classId)
      : classesRes.body.items[0];
    if (!chosen) {
      throw new Error(
        "Could not resolve target class from TA account. Pass CLASS_ID and INVITE_CODE explicitly.",
      );
    }
    classId = classId || chosen.id;
    inviteCode = inviteCode || chosen.inviteCode || "";
  }
  if (!inviteCode) {
    throw new Error(
      `Class '${classId}' has no inviteCode. Provide INVITE_CODE via environment variable.`,
    );
  }

  // 3. Create a fresh timestamped lab (1 HARD_RULE + 1 semantic LLM constraint)
  const labNowMs = nowFn();
  const openedAt = new Date(labNowMs - 10_000).toISOString();
  const deadline = new Date(
    labNowMs + config.deadlineMinutes * 60_000,
  ).toISOString();
  const createLabRes = await httpJson(
    fetchImpl,
    `${apiBaseUrl}/classes/${encodeURIComponent(classId)}/labs`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ta.token}`,
        "Idempotency-Key": randomUUID(),
      },
      body: JSON.stringify({
        title: `PA5 Load Test (${config.studentCount}x) ${runId}`,
        statement:
          "Read n integers and sort them in non-decreasing order using a manual recursive merge sort implementation.",
        openedAt,
        deadline,
        cpuTimeLimitSec: 2,
        memoryLimitMb: 256,
        testCases: LOAD_TEST_CASES,
        constraints: LOAD_TEST_CONSTRAINTS,
      }),
    },
    config.requestTimeoutMs,
  );
  if (createLabRes.status !== 201 || !createLabRes.body?.id) {
    throw new Error(
      `Failed to create load-test lab in class '${classId}' (HTTP ${createLabRes.status}): ${JSON.stringify(createLabRes.body)}`,
    );
  }
  const labId = createLabRes.body.id;
  logFn(
    `[load] Created fresh lab '${labId}' in class '${classId}' (inviteCode configured).`,
  );

  // 4. Prep phase: register N distinct students & join the class BEFORE starting the 10s submit clock
  const prepStartMs = nowFn();
  const studentPassword = `LoadPass!${randomBytes(8).toString("hex")}`;
  const slotIndices = Array.from(
    { length: config.studentCount },
    (_, i) => i + 1,
  );

  const preparedStudents = await runWithConcurrency(
    slotIndices,
    config.prepConcurrency,
    async (slot) => {
      const padded = String(slot).padStart(3, "0");
      const username = `${runId}_s${padded}`;
      const email = `${username}@loadtest.leetkob.edu.vn`;
      const displayName = `Load Student ${padded}`;

      let regRes = null;
      for (let attempt = 0; attempt <= config.maxRetriesOn429; attempt += 1) {
        regRes = await httpJson(
          fetchImpl,
          `${apiBaseUrl}/auth/register`,
          {
            method: "POST",
            body: JSON.stringify({
              displayName,
              email,
              username,
              password: studentPassword,
            }),
          },
          config.requestTimeoutMs,
        );
        if (regRes.status === 201 && regRes.body?.accessToken) {
          break;
        }
        if (
          regRes.status === 429 ||
          regRes.status === 502 ||
          regRes.status === 503
        ) {
          await sleepFn(
            parseRetryAfterMs(regRes.headers, attempt, config.retryBaseDelayMs),
          );
          continue;
        }
        throw new Error(
          `Student registration failed for slot ${slot} (HTTP ${regRes.status}): ${JSON.stringify(regRes.body)}`,
        );
      }
      if (!regRes || regRes.status !== 201 || !regRes.body?.accessToken) {
        throw new Error(
          `Student registration exhausted retries for slot ${slot} (HTTP ${regRes?.status ?? 0}).`,
        );
      }

      const token = regRes.body.accessToken;
      const studentId = regRes.body.user?.id;

      let joinRes = null;
      for (let attempt = 0; attempt <= config.maxRetriesOn429; attempt += 1) {
        joinRes = await httpJson(
          fetchImpl,
          `${apiBaseUrl}/classes/join`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${token}` },
            body: JSON.stringify({ inviteCode }),
          },
          config.requestTimeoutMs,
        );
        if (joinRes.status === 200) {
          break;
        }
        if (
          joinRes.status === 429 ||
          joinRes.status === 502 ||
          joinRes.status === 503
        ) {
          await sleepFn(
            parseRetryAfterMs(
              joinRes.headers,
              attempt,
              config.retryBaseDelayMs,
            ),
          );
          continue;
        }
        throw new Error(
          `Class join failed for slot ${slot} (HTTP ${joinRes.status}): ${JSON.stringify(joinRes.body)}`,
        );
      }
      if (!joinRes || joinRes.status !== 200) {
        throw new Error(
          `Class join exhausted retries for slot ${slot} (HTTP ${joinRes?.status ?? 0}).`,
        );
      }

      return {
        slot,
        studentId,
        token,
        idempotencyKey: randomUUID(),
        code: buildLoadTestCppSolution(slot),
      };
    },
  );
  logFn(
    `[load] Prepared ${preparedStudents.length} distinct student accounts & enrolled in ${((nowFn() - prepStartMs) / 1000).toFixed(2)}s.`,
  );

  // Baseline observability snapshot right before burst
  const obsBefore = await fetchObservabilitySnapshot(
    fetchImpl,
    apiBaseUrl,
    observerToken,
    config.requestTimeoutMs,
  );

  // 5. Burst phase: fire ALL 80 submissions truly concurrently within <= 10s
  const burstStartMs = nowFn();
  let retried429Count = 0;

  const submitResults = await Promise.all(
    preparedStudents.map(async (student) => {
      const sentAtMs = nowFn();
      let lastStatus = 0;
      let submissionId = null;

      for (let attempt = 0; attempt <= config.maxRetriesOn429; attempt += 1) {
        const res = await httpJson(
          fetchImpl,
          `${apiBaseUrl}/labs/${encodeURIComponent(labId)}/submissions`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${student.token}`,
              "Idempotency-Key": student.idempotencyKey,
            },
            body: JSON.stringify({ code: student.code }),
          },
          config.requestTimeoutMs,
        );
        lastStatus = res.status;

        if (res.status === 201 || res.status === 202 || res.status === 200) {
          submissionId = res.body?.id ?? res.body?.submissionId ?? null;
          return {
            slot: student.slot,
            studentId: student.studentId,
            accepted: true,
            status: res.status,
            submissionId,
            sentAtMs,
            acceptedAtMs: nowFn(),
          };
        }

        if (res.status === 429 && attempt < config.maxRetriesOn429) {
          retried429Count += 1;
          await sleepFn(
            parseRetryAfterMs(res.headers, attempt, config.retryBaseDelayMs),
          );
          continue;
        }

        break;
      }

      return {
        slot: student.slot,
        studentId: student.studentId,
        accepted: false,
        status: lastStatus,
        submissionId: null,
        sentAtMs,
        acceptedAtMs: nowFn(),
      };
    }),
  );

  const sendDurationMs = Math.max(0, nowFn() - burstStartMs);
  const acceptedMap = new Map();
  const failuresByStatus = {};
  let acceptedCount = 0;
  let failedCount = 0;
  let http5xxCount = 0;

  for (const res of submitResults) {
    if (res.accepted && res.submissionId) {
      acceptedCount += 1;
      acceptedMap.set(res.submissionId, res);
    } else {
      failedCount += 1;
      const key = String(res.status || "NETWORK");
      failuresByStatus[key] = (failuresByStatus[key] ?? 0) + 1;
      if (res.status >= 500) {
        http5xxCount += 1;
      }
    }
  }

  logFn(
    `[load] Burst complete: ${acceptedCount}/${config.studentCount} accepted in ${(sendDurationMs / 1000).toFixed(2)}s (failed=${failedCount}, 429 retries=${retried429Count}). Polling until queue drains...`,
  );

  // 6. Drain phase: poll until all accepted submissions reach final judge verdict AND queue drains
  const judgeFinishedAtBySubId = new Map();
  const finalVerdictBySubId = new Map();
  let judgeDrainTimeMs = null;
  let queueDrainTimeMs = null;
  let timedOut = false;
  let latestServerRows = [];
  let obsAfter = null;

  const deadlineMs = burstStartMs + config.maxWaitMs;
  while (nowFn() <= deadlineMs) {
    let allAcceptedJudged =
      acceptedCount > 0 &&
      [...acceptedMap.keys()].every((subId) =>
        judgeFinishedAtBySubId.has(subId),
      );

    if (!allAcceptedJudged && acceptedCount > 0) {
      latestServerRows = await fetchAllLabSubmissions(
        fetchImpl,
        apiBaseUrl,
        labId,
        ta.token,
        config.requestTimeoutMs,
      );
      const pollNowMs = nowFn();

      for (const row of latestServerRows) {
        if (
          TERMINAL_JUDGE_STATUSES.has(row.status) &&
          !judgeFinishedAtBySubId.has(row.id)
        ) {
          judgeFinishedAtBySubId.set(row.id, pollNowMs);
          finalVerdictBySubId.set(row.id, row.overallVerdict || row.status);
        }
      }

      allAcceptedJudged = [...acceptedMap.keys()].every((subId) =>
        judgeFinishedAtBySubId.has(subId),
      );

      if (allAcceptedJudged && judgeDrainTimeMs === null) {
        judgeDrainTimeMs = Math.max(0, pollNowMs - burstStartMs);
        logFn(
          `[load] All ${acceptedCount} accepted submissions reached final judge verdict in ${(judgeDrainTimeMs / 1000).toFixed(2)}s.`,
        );
      }
    }

    if (allAcceptedJudged || acceptedCount === 0) {
      obsAfter = await fetchObservabilitySnapshot(
        fetchImpl,
        apiBaseUrl,
        observerToken,
        config.requestTimeoutMs,
      );
      const queueEmpty = obsAfter ? obsAfter.queue?.totalDepth === 0 : true;
      if (queueEmpty) {
        queueDrainTimeMs = Math.max(0, nowFn() - burstStartMs);
        break;
      }
    }

    if (nowFn() + config.pollIntervalMs > deadlineMs) {
      timedOut = true;
      break;
    }
    await sleepFn(config.pollIntervalMs);
  }

  if (queueDrainTimeMs === null) {
    timedOut = true;
    queueDrainTimeMs = Math.max(0, nowFn() - burstStartMs);
    obsAfter =
      (await fetchObservabilitySnapshot(
        fetchImpl,
        apiBaseUrl,
        observerToken,
        config.requestTimeoutMs,
      )) ?? obsAfter;
  }

  // Final paginated submission snapshot for strict duplicate audit
  latestServerRows = await fetchAllLabSubmissions(
    fetchImpl,
    apiBaseUrl,
    labId,
    ta.token,
    config.requestTimeoutMs,
  );

  // 7. Compute all 9 metrics
  const rowsByStudent = new Map();
  for (const row of latestServerRows) {
    rowsByStudent.set(
      row.studentId,
      (rowsByStudent.get(row.studentId) ?? 0) + 1,
    );
  }
  const distinctStudentsOnServer = rowsByStudent.size;
  let duplicatedCount = 0;
  for (const count of rowsByStudent.values()) {
    if (count > 1) {
      duplicatedCount += count - 1;
    }
  }

  const judgeLatenciesMs = [];
  const verdictBreakdown = {
    AC: 0,
    WA: 0,
    TLE: 0,
    MLE: 0,
    RE: 0,
    CE: 0,
    JUDGE_ERROR: 0,
  };

  for (const [subId, submitInfo] of acceptedMap.entries()) {
    const finishedAt = judgeFinishedAtBySubId.get(subId);
    if (finishedAt !== undefined) {
      judgeLatenciesMs.push(Math.max(0, finishedAt - submitInfo.sentAtMs));
      const verdict = finalVerdictBySubId.get(subId) || "JUDGE_ERROR";
      verdictBreakdown[verdict] = (verdictBreakdown[verdict] ?? 0) + 1;
    }
  }

  const judgedCount = judgeLatenciesMs.length;
  const judgeLatencyP50Ms = computePercentile(judgeLatenciesMs, 0.5);
  const judgeLatencyP95Ms = computePercentile(judgeLatenciesMs, 0.95);

  let modelCalls = null;
  let modelCostUsd = null;
  let llmInputTokens = null;
  let llmOutputTokens = null;
  let labCapStatus = null;
  let unsureDeltaCount = null;
  let unsureRatePct = null;
  let serverHttp5xxDelta = null;

  if (obsAfter) {
    const labUsage = Array.isArray(obsAfter.usage?.byLab)
      ? obsAfter.usage.byLab.find((entry) => entry.labId === labId)
      : null;

    if (labUsage) {
      modelCalls = Number(labUsage.calls ?? 0);
      modelCostUsd = Number(labUsage.estimatedCostUsd ?? 0);
      llmInputTokens = Number(labUsage.inputTokens ?? 0);
      llmOutputTokens = Number(labUsage.outputTokens ?? 0);
      labCapStatus = labUsage.capStatus ?? null;
    } else if (obsBefore) {
      modelCalls = Math.max(
        0,
        Number(obsAfter.llm?.totalCalls ?? 0) -
          Number(obsBefore.llm?.totalCalls ?? 0),
      );
      modelCostUsd = Number(
        Math.max(
          0,
          Number(obsAfter.usage?.totalEstimatedCostUsd ?? 0) -
            Number(obsBefore.usage?.totalEstimatedCostUsd ?? 0),
        ).toFixed(6),
      );
    }

    if (obsAfter.unsure) {
      const beforeUnsure = Number(obsBefore?.unsure?.unsureCount ?? 0);
      unsureDeltaCount = Math.max(
        0,
        Number(obsAfter.unsure.unsureCount ?? 0) - beforeUnsure,
      );
      unsureRatePct = Number(obsAfter.unsure.unsureRatePct ?? 0);
    }

    if (obsAfter.http?.total) {
      const before5xx = Number(obsBefore?.http?.total?.status5xx ?? 0);
      serverHttp5xxDelta = Math.max(
        0,
        Number(obsAfter.http.total.status5xx ?? 0) - before5xx,
      );
    }
  }

  const totalElapsedMs = Math.max(0, nowFn() - startedAtMs);
  const passedAllChecks =
    acceptedCount === config.studentCount &&
    judgedCount === config.studentCount &&
    failedCount === 0 &&
    http5xxCount === 0 &&
    duplicatedCount === 0 &&
    !timedOut &&
    sendDurationMs <= config.sendWindowBudgetSec * 1000;

  const report = {
    startedAtIso,
    runId,
    apiBaseUrl,
    serverCommit,
    classId,
    labId,
    targetStudentCount: config.studentCount,
    sendWindowBudgetSec: config.sendWindowBudgetSec,
    acceptedCount,
    judgedCount,
    verdictBreakdown,
    failedCount,
    failuresByStatus,
    http5xxCount,
    serverHttp5xxDelta,
    retried429Count,
    duplicatedCount,
    serverSubmissionRows: latestServerRows.length,
    distinctStudentsOnServer,
    judgeLatencyP50Ms,
    judgeLatencyP95Ms,
    judgeDrainTimeMs,
    queueDrainTimeMs,
    totalElapsedMs,
    timedOut,
    modelCalls,
    modelCostUsd,
    llmInputTokens,
    llmOutputTokens,
    labCapStatus,
    unsureDeltaCount,
    unsureRatePct,
    sendDurationMs,
    passedAllChecks,
  };

  logFn(`\n${formatReport(report)}`);
  if (config.outputJson) {
    logFn(JSON.stringify(report, null, 2));
  }

  return report;
}

const isDirectEntry =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectEntry) {
  const cfg = resolveConfig(process.env);
  runLoadTest(cfg)
    .then((report) => {
      if (cfg.strictExit && !report.passedAllChecks) {
        process.exitCode = 1;
      }
    })
    .catch((err) => {
      console.error(
        "[load] FATAL:",
        err instanceof Error ? err.message : String(err),
      );
      process.exitCode = 1;
    });
}
