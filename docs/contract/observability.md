# API Contract: System Observability, Logs, Distributed Traces & SLO Alerts (PA#5 Task D4)

- **Endpoints (Baseline & `/v1` Alias):**
  - `GET /admin/observability` (`GET /v1/admin/observability`) — Read-only JSON observability snapshot covering all 7 KPI groups: queue depth & oldest age, judge latency, LLM calls/latency/errors/timeouts, token spend vs budget caps, TA override rate, sliding-window HTTP request/error rate (`1m`/`5m`/`15m`/`total`), and `% unsure` share with 7-code `FAQ-09` breakdown.
  - `GET /admin/metrics` (`GET /v1/admin/metrics`) — Read-only Prometheus text exposition (`text/plain; version=0.0.4; charset=utf-8`) exporting all 7 KPI groups.
  - `GET /admin/logs` (`GET /v1/admin/logs`) — Read-only structured log lookup across `gateway`, `judge-worker`, and `checker` filtered by `submissionId` and/or `traceId` (metadata-only).
  - `GET /admin/traces/{submissionId}` (`GET /v1/admin/traces/{submissionId}`) — Read-only distributed trace waterfall across all 7 spans (`http.submit` → `queue.wait_judge` → `judge.sandbox` → `queue.wait_check` → `checker.hard_rules` → `checker.llm_call` → `store.verdict`).
  - `GET /admin/alerts` (`GET /v1/admin/alerts`) — Read-only SLO definitions, live `OK` / `BREACHING` evaluation statuses, and persisted `FIRING` / `RESOLVED` alert transition history.
  - `POST /admin/alerts/evaluate` (`POST /v1/admin/alerts/evaluate`) — `ADMIN`-only on-demand trigger to evaluate SLOs immediately, persist any state transitions, and dispatch optional webhook notification (`OBSERVER` receives `403 Forbidden`).
- **Referenced FAQs & Contracts:** [FAQ-02](../proposal/FAQ.md#faq-02), [FAQ-08](../proposal/FAQ.md#faq-08), [FAQ-09](../proposal/FAQ.md#faq-09), [auth-and-labs.md](auth-and-labs.md), [queue-and-judge.md](queue-and-judge.md), [checker-output.md](checker-output.md).

---

## 1. Conventions

### 1.1 Media Types, Identifiers, Time & Units

- **Success `Content-Type`:**
  - `application/json` on `/admin/observability`, `/admin/logs`, `/admin/traces/{submissionId}`, `/admin/alerts`, and `POST /admin/alerts/evaluate`.
  - `text/plain; version=0.0.4; charset=utf-8` on `/admin/metrics`.
- **Error `Content-Type`:** `application/problem+json` ([RFC 9457](https://datatracker.ietf.org/doc/html/rfc9457)).
- **Path Versioning:** Every route is served identically at `/admin/*` and `/v1/admin/*`. RFC 9457 `instance` reflects the exact requested URL path.
- **Timestamps:** ISO 8601 UTC strings (e.g. `2026-12-16T12:00:00.000Z`).
- **Units:** Latencies and durations in milliseconds (`ms`), queue wait ages in seconds (`s`), error/unsure/budget ratios in percentages (`0..100`, rounded to 2 decimals), estimated LLM spend in US dollars (`USD`, rounded to 6 decimals).
- **Unknown Fields:** Extra unrecognized query parameters or JSON fields are ignored unless explicitly rejected.

### 1.2 Authentication, Read-Only `OBSERVER` Role & RBAC Matrix

Every endpoint in this contract requires a valid signed `HS256` Bearer access JWT (`Authorization: Bearer <token>`, `typ: "access"`). Missing, malformed, invalid-signature, expired, or refresh-typed tokens return `401 Unauthorized`.

The **`OBSERVER`** role is strictly read-only and scoped exclusively to system observability (PA#5 Criterion 3):

| Endpoint                                              | Public | `STUDENT`  |    `TA`    |   `OBSERVER`    |  `ADMIN`   |
| ----------------------------------------------------- | :----: | :--------: | :--------: | :-------------: | :--------: |
| `GET /admin/observability`                            | `401`  |   `403`    |   `403`    |  `200 OK` (RO)  |  `200 OK`  |
| `GET /admin/metrics`                                  | `401`  |   `403`    |   `403`    |  `200 OK` (RO)  |  `200 OK`  |
| `GET /admin/logs`                                     | `401`  |   `403`    |   `403`    |  `200 OK` (RO)  |  `200 OK`  |
| `GET /admin/traces/{submissionId}`                    | `401`  |   `403`    |   `403`    |  `200 OK` (RO)  |  `200 OK`  |
| `GET /admin/alerts`                                   | `401`  |   `403`    |   `403`    |  `200 OK` (RO)  |  `200 OK`  |
| `POST /admin/alerts/evaluate`                         | `401`  |   `403`    |   `403`    | `403 Forbidden` |  `200 OK`  |
| Any `/classes*`, `/labs*`, `/users*`, `/submissions*` | `401`  | Role rules | Role rules | `403 Forbidden` | Role rules |

### 1.3 Privacy, Secret Redaction & PII Guardrails (PA#5 Criterion 3)

- **Metadata-only queries:** Observability endpoints MUST NEVER query or expose `model_call_logs.sanitized_prompt`, `model_call_logs.raw_response`, `submissions.code`, or `lab_test_cases.input`/`expected_output` (`FAQ-02`, `FAQ-08`).
- **Zero secrets in logs/traces/alerts:** API keys (`ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, `MODEL_API_KEY`, `JWT_SECRET`, `DATABASE_URL`, `ALERT_WEBHOOK_URL`, Bearer tokens, `sk-ant-*`, `AIza*`) are stripped/redacted before persistence and never emitted in any JSON response or structured log line.
- **Zero student PII in logs/traces:** Student names (`displayName`), emails, usernames, and student numbers are stripped from `observability_logs`, `submission_trace_spans`, and `slo_alert_events`.

---

## 2. Errors

All errors return `Content-Type: application/problem+json` with `type`, `title`, `status`, `detail`, and `instance`.

| Status | `type` URI                                            | `title`                 | Triggering Conditions                                                                                                                                                                                |
| :----: | ----------------------------------------------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `400`  | `https://leetkob.edu.vn/errors/bad-request`           | `Bad Request`           | `limit` query parameter is not an integer in `1..500` on `/admin/logs` or `/admin/alerts`; invalid/blank `submissionId` on `/admin/traces/{submissionId}`.                                           |
| `401`  | `https://leetkob.edu.vn/errors/unauthorized`          | `Unauthorized`          | Missing, malformed, unsigned, invalid-signature, expired, or refresh-typed JWT.                                                                                                                      |
| `403`  | `https://leetkob.edu.vn/errors/forbidden`             | `Forbidden`             | `STUDENT` or `TA` accessing any `/admin/*` observability route; `OBSERVER` calling `POST /admin/alerts/evaluate` or any non-observability route (`/classes*`, `/labs*`, `/users*`, `/submissions*`). |
| `500`  | `https://leetkob.edu.vn/errors/internal-server-error` | `Internal Server Error` | Unexpected server/database failure (fixed safe detail; stack logged internally with `X-Request-Id`).                                                                                                 |

### Example Error (`403 Forbidden` for `OBSERVER` write attempt)

```json
{
  "type": "https://leetkob.edu.vn/errors/forbidden",
  "title": "Forbidden",
  "status": 403,
  "detail": "Only administrators (ADMIN) may trigger manual SLO alert evaluations.",
  "instance": "/admin/alerts/evaluate"
}
```

---

## 3. Resources

### 3.1 `AdminObservabilitySnapshot`

Additive extension of the I4 snapshot: preserves `generatedAt`, `persistenceMode`, `queue`, `grading`, `llm`, `usage`, and `taReview`, and adds `http` and `unsure`.

```json
{
  "generatedAt": "2026-12-16T12:00:00.000Z",
  "persistenceMode": "postgres",
  "queue": {
    "judgePending": 0,
    "judgeProcessing": 0,
    "judgeRetrying": 0,
    "judgeFailed": 0,
    "checkPending": 0,
    "checkProcessing": 0,
    "checkRetrying": 0,
    "checkFailed": 0,
    "totalDepth": 0,
    "oldestPendingAgeSec": null
  },
  "grading": {
    "totalSubmissions": 12,
    "totalJudged": 12,
    "verdictBreakdown": {
      "AC": 10,
      "WA": 1,
      "TLE": 0,
      "MLE": 0,
      "RE": 0,
      "CE": 1
    },
    "endToEndAvgMs": 1450,
    "endToEndP50Ms": 1200,
    "endToEndP95Ms": 3100,
    "sandboxAvgMs": 480,
    "sandboxP95Ms": 820
  },
  "llm": {
    "totalCalls": 10,
    "statusBreakdown": {
      "OK": 10,
      "SCHEMA_INVALID": 0,
      "EVIDENCE_MISMATCH": 0,
      "TIMEOUT": 0,
      "PROVIDER_ERROR": 0
    },
    "latencyAvgMs": 1150,
    "latencyP50Ms": 1100,
    "latencyP95Ms": 1900
  },
  "usage": {
    "totalInputTokens": 4200,
    "totalOutputTokens": 980,
    "totalEstimatedCostUsd": 0.00542,
    "budget": {
      "maxCallsPerLab": 200,
      "maxCostUsdPerLab": 2.0,
      "maxCostUsdTotal": 100.0,
      "totalBudgetUsedPct": 0.01
    },
    "byLab": []
  },
  "taReview": {
    "totalReviewedLlmFindings": 8,
    "llmViolationReviewed": 6,
    "llmViolationRejectedToPass": 1,
    "llmPassReviewed": 2,
    "llmPassOverriddenToViolation": 0,
    "rejectionRatePct": 12.5,
    "violationRejectionRatePct": 16.67,
    "blindReviewWarning": false
  },
  "http": {
    "window1m": {
      "windowSec": 60,
      "requestCount": 18,
      "reqPerMin": 18,
      "status4xx": 1,
      "status5xx": 0,
      "error4xxRatePct": 5.56,
      "error5xxRatePct": 0,
      "latencyAvgMs": 14,
      "latencyP50Ms": 9,
      "latencyP95Ms": 42
    },
    "window5m": { "...": "same HttpWindowMetrics shape (windowSec: 300)" },
    "window15m": { "...": "same HttpWindowMetrics shape (windowSec: 900)" },
    "total": { "...": "cumulative since process boot (windowSec: null)" }
  },
  "unsure": {
    "totalFindings": 20,
    "unsureCount": 3,
    "unsureRatePct": 15.0,
    "byReason": {
      "MODEL_UNSURE": 1,
      "SCHEMA_INVALID": 0,
      "EVIDENCE_MISMATCH": 0,
      "TIMEOUT": 1,
      "COST_CAP_EXCEEDED": 1,
      "MODEL_OFF": 0,
      "PROVIDER_ERROR": 0
    }
  }
}
```

### 3.2 `ObservabilityLogsResponse`

```json
{
  "items": [
    {
      "id": "log_019...",
      "ts": "2026-12-16T12:00:01.050Z",
      "level": "info",
      "service": "gateway",
      "traceId": "trc_1234",
      "requestId": "req_1234",
      "submissionId": "sub_019...",
      "labId": "lab_019...",
      "event": "submission_enqueued",
      "durationMs": 18,
      "metadata": { "status": "QUEUED" }
    }
  ]
}
```

- `items[]` is sorted ascending by `(ts ASC, id ASC)` when filtered by `submissionId` or `traceId`, or descending by `(ts DESC, id DESC)` when listing recent system logs without filter.

### 3.3 `SubmissionTraceView`

```json
{
  "submissionId": "sub_019...",
  "traceId": "trc_1234",
  "totalDurationMs": 2480,
  "spans": [
    {
      "id": "spn_019...",
      "submissionId": "sub_019...",
      "traceId": "trc_1234",
      "service": "gateway",
      "spanName": "http.submit",
      "status": "OK",
      "startedAt": "2026-12-16T12:00:00.000Z",
      "endedAt": "2026-12-16T12:00:00.025Z",
      "durationMs": 25,
      "metadata": { "labId": "lab_019..." }
    }
  ]
}
```

- `spanName` enum: `"http.submit" | "queue.wait_judge" | "judge.sandbox" | "queue.wait_check" | "checker.hard_rules" | "checker.llm_call" | "store.verdict"`.
- `checker.llm_call` span metadata includes `model`, `inputTokens`, `outputTokens`, `estimatedCostUsd`, `callStatus` — never prompts or source code.

### 3.4 `SloAlertsResponse`

```json
{
  "evaluatedAt": "2026-12-16T12:00:05.000Z",
  "webhookConfigured": false,
  "slos": [
    {
      "key": "judge_latency_p95",
      "name": "Judge End-to-End p95 Latency",
      "objective": "95% of judged submissions complete within <= 60000 ms",
      "unit": "ms",
      "operator": "<=",
      "threshold": 60000,
      "measured": 3100,
      "status": "OK",
      "summary": "Judge p95 latency 3100 ms is within <= 60000 ms target."
    }
  ],
  "history": [
    {
      "id": "alt_019...",
      "sloKey": "queue_oldest_pending_age",
      "state": "FIRING",
      "measuredValue": 62,
      "thresholdValue": 45,
      "summary": "Oldest pending queue job age 62s exceeded 45s SLO threshold.",
      "webhookDelivered": true,
      "metadata": { "pendingJudge": 42, "pendingCheck": 8 },
      "triggeredAt": "2026-12-16T11:55:00.000Z"
    }
  ]
}
```

#### Canonical SLO Definitions

| `sloKey`                   | Default Threshold (`env`)                                                              | Breach Condition                                                                           |
| -------------------------- | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `judge_latency_p95`        | `<= 60000` ms (`SLO_JUDGE_P95_MAX_MS`, rolling `SLO_WINDOW_SEC=900` / 15m window)      | `recentWindow.judgedCount > 0 && recentWindow.endToEndP95Ms > max`                         |
| `queue_oldest_pending_age` | `<= 45` s (`SLO_QUEUE_AGE_MAX_SEC`)                                                    | `queue.oldestPendingAgeSec > max`                                                          |
| `http_5xx_error_rate`      | `< 1.0` % (`SLO_HTTP_5XX_MAX_PCT`, min 10 reqs)                                        | `http.window5m.requestCount >= 10 && http.window5m.error5xxRatePct >= max`                 |
| `llm_budget_spend`         | `< 80.0` % (`SLO_LLM_BUDGET_WARN_PCT`)                                                 | `usage.budget.totalBudgetUsedPct >= max`                                                   |
| `unsure_rate`              | `< 20.0` % (`SLO_UNSURE_MAX_PCT`, min `SLO_UNSURE_MIN_FINDINGS=10`, rolling 15m window)| `recentWindow.findingsCount >= min && recentWindow.unsureRatePct >= max`                   |

Every state transition (`OK -> FIRING` or `FIRING -> RESOLVED`) persists a row to `slo_alert_events`, emits a structured JSON log line (`event: "slo_alert_firing"` or `"slo_alert_resolved"`) with the exact same `triggeredAt` timestamp into `observability_logs` and `stdout`, and dispatches an optional JSON POST to `ALERT_WEBHOOK_URL` (safe no-op when unset; never crashes Gateway on network errors).

---

## 4. Endpoints

### 4.1 `GET /admin/observability`

- **Roles:** `ADMIN`, `OBSERVER`.
- **Response (`200 OK`):** `AdminObservabilitySnapshot`.

### 4.2 `GET /admin/metrics`

- **Roles:** `ADMIN`, `OBSERVER`.
- **Response (`200 OK`, `text/plain; version=0.0.4; charset=utf-8`):** Prometheus metrics including `leetkob_http_requests_total`, `leetkob_http_requests_window{window="1m|5m|15m"}`, `leetkob_http_error_rate_pct{window="5m",class="4xx|5xx"}`, `leetkob_http_latency_ms{window="5m",quantile="avg|0.5|0.95"}`, `leetkob_checker_findings_total`, `leetkob_checker_unsure_total`, `leetkob_checker_unsure_rate_pct`, and `leetkob_checker_unsure_by_reason_total{reason="..."}`.

### 4.3 `GET /admin/logs`

- **Roles:** `ADMIN`, `OBSERVER`.
- **Query Params:** `submissionId` (optional string), `traceId` (optional string), `limit` (optional integer `1..500`, default `200`).
- **Response (`200 OK`):** `{ items: ObservabilityLogEntry[] }`.

### 4.4 `GET /admin/traces/{submissionId}`

- **Roles:** `ADMIN`, `OBSERVER`.
- **Path Param:** `submissionId` (non-empty string).
- **Response (`200 OK`):** `SubmissionTraceView` (empty `spans: []` when no trace spans exist yet).

### 4.5 `GET /admin/alerts`

- **Roles:** `ADMIN`, `OBSERVER`.
- **Query Params:** `limit` (optional integer `1..500`, default `50`).
- **Response (`200 OK`):** `SloAlertsResponse`. Evaluates current live SLO status without mutating alert state and returns persisted transition history ordered newest-first.

### 4.6 `POST /admin/alerts/evaluate`

- **Roles:** `ADMIN` only (`OBSERVER`, `TA`, `STUDENT` → `403 Forbidden`).
- **Response (`200 OK`):** `SloAlertsResponse` including any newly recorded `FIRING`/`RESOLVED` transitions.

---

## 5. Versions and Compatibility

- Adding `http`, `unsure`, `recentWindow`, and the 5th SLO `unsure_rate` to observability responses is strictly additive and backward-compatible with existing PA#4/PA#5 consumers.
- Removing or renaming any existing top-level snapshot key, weakening `OBSERVER` read-only isolation, or exposing prompts/source code/secrets/PII is a breaking contract violation.
- Both `/admin/*` and `/v1/admin/*` aliases remain active and identical.
