# Internal Service Contract: Durable Queue, Judge Worker, and Checker HTTP Bridge (Task N1)

- **Scope:** Internal data & RPC contracts synchronizing `gateway/` (D1/D2), PostgreSQL 16 Durable Queue (`submission_jobs`), `judge/` (standalone worker N1/N2), and `checker/` (Python AST + Gemini semantic checker K1–K3).
- **References:** [auth-and-labs.md](auth-and-labs.md), [checker-output.md](checker-output.md), [FAQ.md](../proposal/FAQ.md) (`FAQ-02`, `FAQ-04`, `FAQ-05`, `FAQ-06`, `FAQ-08`, `FAQ-09`, `FAQ-10`), [engineering-rules.md](../engineering-rules.md).

---

## 1. Queue Architecture (PostgreSQL 16 Durable Queue)

LeeTKOB uses the normalized `submission_jobs` table as a transactional outbox and durable queue (zero dual-write gap, zero extra broker RAM):

1. **Enqueue (Gateway):** Inside `createSubmissionAtomic()`, Gateway atomically inserts `submissions` (`pipeline_status = 'QUEUED'`), `submission_jobs` (`stage = 'JUDGE'`, `status = 'PENDING'`), `idempotency_records`, and fires `SELECT pg_notify('submission_jobs_ready', job_id)` before `COMMIT`.
2. **Claim (Judge Worker):** Worker claims at most one job per short transaction via:
   ```sql
   SELECT id, payload
   FROM submission_jobs
   WHERE stage = $1 AND status = 'PENDING' AND available_at <= NOW()
   ORDER BY available_at ASC, created_at ASC
   FOR UPDATE SKIP LOCKED
   LIMIT 1
   ```
   and marks `status = 'PROCESSING'`, `attempts = attempts + 1`, `locked_by = workerId`, `locked_at = NOW()`. For `stage = 'JUDGE'`, `submissions.pipeline_status` transitions from `'QUEUED'` to `'JUDGING'`.
3. **Wakeup, Lease Renewal & Recovery:** Worker maintains a dedicated `LISTEN submission_jobs_ready` connection with a 1-second fallback poll, supports configurable `WORKER_CONCURRENCY` (1–8 slots), periodically renews `locked_at` during long-running jobs (`renewJobLease`), enforces `locked_by` fencing on job transitions so stale workers cannot rewind completed jobs, and runs a periodic `requeueStaleJobs(staleAfterSeconds)` sweep to reclaim jobs whose worker crashed mid-run.
4. **No Long Transactions:** Database connections and transactions are NEVER held open while compiling/executing C++ code or calling the `checker` HTTP endpoint.
5. **Safe Terminal Failure Degradation:** If a `JUDGE` job exhausts `max_attempts`, `submissions.pipeline_status` transitions atomically to `'JUDGE_ERROR'`. If a `CHECK` job exhausts `max_attempts`, the store materializes safe `verdict: "unsure"`, `unsure_reason: "PROVIDER_ERROR"`, `review_status: "PENDING_REVIEW"` findings (preserving any existing TA review decision) and completes `submissions.checker_status = 'COMPLETED'` so no `Accepted` submission is silently stuck out of the TA review queue (`FAQ-09`).
6. **Realtime Verdict Notifications (`D4` — `LISTEN`/`NOTIFY`):** Whenever a submission's judging status transitions (`QUEUED` → `JUDGING` in `claimNextJob`, `JUDGING` → `COMPLETED` with all `submission_test_results` in `recordJudgeResult`, or terminal `JUDGE_ERROR` in `recordJobFailure` / `requeueStaleJobs`), the committing transaction emits `SELECT pg_notify('submission_updates', submission_id)`. Gateway maintains a shared `LISTEN submission_updates` connection and pushes Syllabus-Rule-sanitized updates immediately to connected SSE clients (`GET /submissions/{submissionId}/events`).

---

## 2. Job Payload Contract (`submission_jobs.payload`)

```json
{
  "id": "job_4b2a9d10-3c1f-4e8a-9b72-123456789abc",
  "submissionId": "sub_9f8c1b82-412e-4b68-8a8b-18a7c6f0923e",
  "traceId": "8f2a9c4e-6b12-4a91-9e12-55d1c08a9910",
  "labId": "lab_018f2d5e-7a91-7f3c-b26a-98124d63e001",
  "studentId": "std_23120244",
  "studentIdentifiers": [
    "std_23120244",
    "student1",
    "student1@leetkob.edu.vn",
    "Student One"
  ],
  "statement": "# Sorting Lab — Merge Sort\n...",
  "code": "#include <iostream>\nint main() { ... }",
  "submittedAt": "2026-11-28T07:30:00.000Z",
  "limits": {
    "cpuTimeSec": 1,
    "wallTimeSec": 3,
    "memoryMb": 256,
    "maxProcesses": 16,
    "outputLimitBytes": 1048576
  },
  "testCases": [
    { "id": "tc_1", "input": "3\n3 1 2\n", "expectedOutput": "1 2 3\n" }
  ],
  "constraints": [
    { "id": "C1", "code": "C1", "text": "Do not call `std::sort`.", "deduction": 3 }
  ],
  "stage": "JUDGE",
  "status": "PENDING",
  "attempts": 0,
  "lastError": null,
  "createdAt": "2026-11-28T07:30:00.000Z"
}
```

---

## 3. Judge Result & Verdict Rules (`FAQ-02`, `FAQ-04`, `FAQ-05`)

- **Compiler:** `g++ -std=c++17 -O2` inside the isolated sandbox container with `RLIMIT_CPU=10s`, `RLIMIT_CORE=0`, `RLIMIT_FSIZE=32 MiB`, clean env, and 10-second wall timeout (`CE`). Compile stderr exceeding 256 KiB terminates the compile container early and returns scrubbed truncated `CE` diagnostics. All temporary host/container paths are scrubbed to `solution.cpp` in `compile_output`.
- **Wall-Time Rule (`FAQ-05`):** Gateway derives `limits.wallTimeSec = Math.max(cpuTimeSec * 3, 3)` (3× CPU time, e.g., `1s -> 3s`, `5s -> 15s`).
- **Per-Test Evaluation & Resource Stats:** All `K` test cases run sequentially in fresh ephemeral containers; `sandbox-exec` redirects untrusted runtime `stderr` to `/dev/null`, measures kernel `wait4` `rusage` (`cpu_ms`, `wall_ms`, `max_rss_kb`), and reports accurate `time_ms` / `memory_kb` excluding Docker container startup overhead. Stdout comparison trims trailing spaces/tabs per line (`rtrim`) and trailing blank lines. Stdout exceeding `limits.outputLimitBytes` (1 MB) returns `RE`.
- **Infra Error Isolation:** Docker CLI/daemon failures (`exitCode === 125` or daemon/image errors) throw a retryable worker error (`RETRYING` → `JUDGE_ERROR`) and are NEVER misclassified as student `CE` or `RE`.
- **No Test I/O Persisted:** Only `(submission_id, ordinal, verdict, time_ms, memory_kb)` is written to `submission_test_results` (`FAQ-02`).
- **Overall Verdict & Stage Transition:**
  - All tests `AC` → `overall_verdict = 'AC'`, `checker_status = 'PENDING'`, `submission_jobs.stage = 'CHECK'`, `status = 'PENDING'`, `attempts = 0`, `last_error = NULL`, `pg_notify('submission_jobs_ready', submission_id)`.
  - Any non-`AC` test → `overall_verdict` = first non-`AC` verdict, `checker_status = 'NOT_APPLICABLE'`, `submission_jobs.status = 'DONE'`. Checker is **not** invoked (`FAQ-04`). `rebalanceLabPassSample()` runs so `FAQ-10` 10% sampling stays balanced if a non-`AC` resubmission superseded an earlier `AC` submission.

---

## 4. Internal Checker HTTP Contract (`checker/src/server.py`)

`checker` runs as an isolated internal service holding `GEMINI_API_KEY`. Neither `judge-worker` nor the C++ sandbox ever receives `GEMINI_API_KEY` or `MODEL_API_KEY`.

### 4.1 `GET /health`
- Returns `200 OK`:
  ```json
  { "status": "ok", "service": "checker", "modelOff": false }
  ```

### 4.2 `POST /check`
- **Transport Limits & Headers:**
  - `Content-Length` header MUST be a valid integer in `[1, 1048576]` (**1 MiB** `MAX_REQUEST_BYTES` safety cap); otherwise returns `400 Bad Request`.
  - Request and response `Content-Type`: `application/json; charset=utf-8`.
- **Request Body (`application/json`):**
  ```json
  {
    "submissionId": "sub_123",
    "statement": "# Problem...",
    "sourceCode": "#include <iostream>\n...",
    "constraints": [
      { "id": "C1", "text": "Do not call `std::sort`." },
      { "id": "C2", "text": "Use merge sort." }
    ],
    "studentIdentifiers": ["std_23120244", "student1", "student1@leetkob.edu.vn", "Student One"],
    "costCapExceeded": false,
    "timeoutSeconds": 15,
    "model": "gemini-3.1-flash-lite-preview"
  }
  ```
  | Field | Type | Required | Rules & Defaults |
  |---|---|:---:|---|
  | `submissionId` | `string` | **Yes** | Non-empty trimmed string. |
  | `sourceCode` | `string` | **Yes** | Non-empty C++17 source code. |
  | `statement` | `string` | No | Problem Markdown statement (default `""`). |
  | `constraints` | `Array<{ id: string; text: string }>` | **Yes** | Array of constraint objects; each requires non-empty `id` and `text`. |
  | `studentIdentifiers` | `string[]` | No | Identifiers to scrub before prompting (default `[]`). |
  | `costCapExceeded` | `boolean` | No | When `true`, skips LLM calls and emits `unsure` (`COST_CAP_EXCEEDED`; default `false`). |
  | `timeoutSeconds` | `number` | No | Strictly positive timeout in seconds (`> 0`; default `15`). |
  | `model` | `string \| null` | No | Optional model override; non-empty string when provided, else `GEMINI_MODEL` env default. |
- **Response (`200 OK`, `application/json`):** Exact `CheckerResult` schema from [checker-output.md](checker-output.md):
  ```json
  {
    "submissionId": "sub_123",
    "results": [
      {
        "constraint": "C1",
        "source": "HARD_RULE",
        "verdict": "pass",
        "evidence": [],
        "unsureReason": null,
        "reason": null
      }
    ],
    "model": "gemini-3.1-flash-lite-preview",
    "promptVersion": "v1",
    "checkedAt": "2026-11-28T07:31:00.000Z",
    "callLogs": []
  }
  ```
- **Error Responses (Internal Service Schema):**
  - `400 Bad Request` (`{"error": "<validation message>"}`): Missing/invalid `Content-Length`, body > 1 MiB, invalid UTF-8/JSON, or missing/invalid request field.
  - `404 Not Found` (`{"error": "Not Found"}`): Unknown `GET` or `POST` path on the internal server.
- **Compatibility, Retry & Fail-Safe Guardrail in Worker:**
  - Unknown extra JSON properties on `POST /check` are ignored by `parse_check_request()`, allowing additive producer updates without lockstep deploys.
  - Worker propagates `timeoutSeconds` in the `POST /check` request body (leaving a ~3-second buffer below `CHECKER_TIMEOUT_MS`) so the internal checker finishes its own timeout handling and returns audit `callLogs` before HTTP abort.
  - Worker strictly validates every `evidence[i]` item (`integer line >= 1`, `string text`) and exact 1-to-1 constraint coverage (no duplicates or missing IDs); any violation degrades to `unsure` (`SCHEMA_INVALID`).
  - `POST /check` is stateless and side-effect-free on the checker side; worker retries on transient failures are safely deduplicated on persistence via `UNIQUE (submission_id, constraint_id)` and `UNIQUE (submission_id, call_ordinal)` (Section 5).
  - If `POST /check` times out or returns HTTP 5xx / invalid JSON, the worker degrades every constraint safely to `verdict: "unsure"` (`unsureReason: "TIMEOUT"` or `"PROVIDER_ERROR"`) instead of dropping the submission or inventing a deduction (`FAQ-09`, Syllabus Rule).

---

## 5. Idempotency & Redelivery Invariant (`PA#3 Criterion 2`)

Even if a worker crashes mid-processing and a job is reclaimed and executed a second time:
- `submissions`: updated in place by primary key `id`.
- `submission_test_results`: `PRIMARY KEY (submission_id, ordinal)` with `ON CONFLICT DO UPDATE` + `DELETE WHERE ordinal > total_tests` guarantees exactly one per-test verdict set.
- `constraint_findings`: `UNIQUE (submission_id, constraint_id)` with `ON CONFLICT DO UPDATE` guarantees exactly one finding per constraint.
- `model_call_logs`: `UNIQUE (submission_id, call_ordinal)` with `ON CONFLICT DO UPDATE` + partial unique index `uniq_model_call_logs_req_id` prevents duplicate call logs while safely recording `TIMEOUT` / `PROVIDER_ERROR` entries with empty `request_id`.

---

## 6. Distributed Tracing, Structured Logs & Privacy Invariants (`PA#5 Task D3 + K1`)

1. **End-to-End Trace Propagation (`traceId`):**
   - Gateway resolves `traceId` from `X-Request-Id` (or generates a UUID v4) on `POST /labs/{labId}/submissions` and persists it on `submissions.trace_id`, `submission_jobs.trace_id`, and `submission_jobs.payload.traceId`.
   - `judge-worker` preserves `job.traceId` across both `JUDGE` and `CHECK` stages (falling back to `job:<jobId>:sub:<submissionId>` only when legacy/test jobs omit `traceId`) and forwards it to `checker` in the `X-Request-Id` HTTP header.
2. **Additive Checker Span Timing Fields (Backward-Compatible for `K1`):**
   - `POST /check` responses may additively include:
     - `hardRulesMs?: number` (non-negative integer ms spent in AST hard rules)
     - `hardRulesStartedAt?: string` & `hardRulesEndedAt?: string` (ISO 8601 UTC)
     - `callLogs[i].startedAt?: string` & `callLogs[i].endedAt?: string` (ISO 8601 UTC)
   - When `K1` has not yet supplied these optional fields, `judge-worker` derives deterministic span bounds from the `POST /check` window and each `callLog.latencyMs` without failing schema validation.
3. **7-Step Distributed Trace (`submission_trace_spans`):**
   Every submission trace records ordered spans with `{ id, submissionId, traceId, service, spanName, status, startedAt, endedAt, durationMs, metadata }`:
   1. `http.submit` (`gateway`) — HTTP receipt, validation & atomic enqueue.
   2. `queue.wait_judge` (`judge-worker`) — time queued before `JUDGE` claim.
   3. `judge.sandbox` (`judge-worker`) — isolated C++17 compile + test execution (`overallVerdict`, `testCount`, `passedTests`, `maxTimeMs`, `maxMemoryKb`).
   4. `queue.wait_check` (`judge-worker`) — time queued between `AC` promotion and `CHECK` claim.
   5. `checker.hard_rules` (`checker`) — AST ban-list rule pass duration (`hardRuleCount`).
   6. `checker.llm_call` (`checker`) — one span per semantic model call carrying `{ callOrdinal, model, inputTokens, outputTokens, estimatedCostUsd, status, requestId }`.
   7. `store.verdict` (`judge-worker`) — final verdict/finding persistence transaction.
4. **Unified Structured Logs (`observability_logs` & `stdout` JSON):**
   - All three services emit single-line JSON `{ ts, level, service, traceId, requestId?, submissionId?, labId?, event, durationMs?, metadata? }`.
   - Gateway persists submission lifecycle logs and `judge-worker` persists both worker logs and checker completion summaries into `observability_logs` so querying by **one `submissionId`** returns structured logs across `gateway`, `judge-worker`, and `checker`.
5. **Strict Secret & PII Redaction Invariant (PA#5 Criterion 3 Penalty Guard):**
   - Neither `observability_logs`, `submission_trace_spans`, `stdout`/`stderr`, nor any read-only observability API may EVER contain API keys (`ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `JWT_SECRET`, `sk-ant-*`, `AIza*`), student PII (`displayName`, `username`, `email`, MSSV, `studentIdentifiers`), or prompt/code fields (`sanitized_prompt`, `sanitizedPrompt`, `sourceCode`, `source_code`, `rawResponse`, `raw_response`).
   - Observability queries MUST NEVER `SELECT` `sanitized_prompt`, `raw_response`, or `submissions.code`.
