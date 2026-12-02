# API Contract: Admin Observability & Prometheus Metrics (`I4`, `E3`, `I1`)

- **Proposal alignment:** `I4` (*Log, metric, trace; dashboard: độ sâu hàng đợi, thời gian chấm, độ trễ mô hình, chi phí token, tỉ lệ TA bác*), `E3` (*hạn mức chi phí mỗi lab*), `I1` (*giới hạn chi tiêu API key*), and §2.5 (*chống duyệt mù*).
- **Versioning:** Served at both `/admin/*` and `/v1/admin/*`.
- **Error format:** RFC 9457 (`application/problem+json`).
- **Trace propagation:** Every Gateway HTTP response includes `X-Request-Id`. Background check jobs propagate `X-Request-Id: job:<jobId>:sub:<submissionId>` from `judge-worker` to `checker`.

---

## 1. `GET /admin/observability` (and `GET /v1/admin/observability`)

Returns a real-time operational snapshot covering all 5 required `I4` dimensions plus per-lab LLM budget status.

### Authorization
- Requires valid `Authorization: Bearer <accessToken>` (`401 Unauthorized` if missing/invalid).
- Restricted strictly to `ADMIN` (`403 Forbidden` for `TA` and `STUDENT` so cross-class costs and queue internals are never leaked).

### Success Response — `200 OK` (`application/json`)

```json
{
  "generatedAt": "2026-12-02T14:00:00.000Z",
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
    "totalSubmissions": 42,
    "totalJudged": 42,
    "verdictBreakdown": {
      "AC": 30,
      "WA": 6,
      "TLE": 2,
      "MLE": 1,
      "RE": 1,
      "CE": 2
    },
    "endToEndAvgMs": 1450,
    "endToEndP50Ms": 1200,
    "endToEndP95Ms": 2800,
    "sandboxAvgMs": 38,
    "sandboxP95Ms": 110
  },
  "llm": {
    "totalCalls": 28,
    "statusBreakdown": {
      "OK": 27,
      "SCHEMA_INVALID": 0,
      "EVIDENCE_MISMATCH": 0,
      "TIMEOUT": 1,
      "PROVIDER_ERROR": 0
    },
    "latencyAvgMs": 1820,
    "latencyP50Ms": 1650,
    "latencyP95Ms": 3100
  },
  "usage": {
    "totalInputTokens": 38400,
    "totalOutputTokens": 5120,
    "totalEstimatedCostUsd": 0.064,
    "budget": {
      "maxCallsPerLab": 200,
      "maxCostUsdPerLab": 2.0,
      "maxCostUsdTotal": 100.0,
      "totalBudgetUsedPct": 0.06
    },
    "byLab": [
      {
        "labId": "lab_sort_merge",
        "labTitle": "Sorting Lab — Merge Sort",
        "classCode": "CS101",
        "calls": 28,
        "inputTokens": 38400,
        "outputTokens": 5120,
        "estimatedCostUsd": 0.064,
        "capStatus": "OK"
      }
    ]
  },
  "taReview": {
    "totalReviewedLlmFindings": 20,
    "llmViolationReviewed": 12,
    "llmViolationRejectedToPass": 2,
    "llmPassReviewed": 8,
    "llmPassOverriddenToViolation": 1,
    "rejectionRatePct": 15.0,
    "violationRejectionRatePct": 16.67,
    "blindReviewWarning": false
  }
}
```

### Field Notes
- `usage.byLab[].capStatus`:
  - `EXCEEDED` when `calls >= maxCallsPerLab` or `estimatedCostUsd >= maxCostUsdPerLab` or global `totalEstimatedCostUsd >= maxCostUsdTotal`.
  - `WARNING` when `calls >= 0.8 * maxCallsPerLab` or `estimatedCostUsd >= 0.8 * maxCostUsdPerLab`.
  - `OK` otherwise.
- `taReview.blindReviewWarning`: `true` when `totalReviewedLlmFindings >= 10` and `rejectionRatePct < 2` (Proposal §2.5 signal for possible blind approval).

---

## 2. `GET /admin/metrics` (and `GET /v1/admin/metrics`)

Exports the same 5 `I4` operational dimensions in Prometheus text exposition format (`text/plain; version=0.0.4; charset=utf-8`).

### Authorization
- Same as `GET /admin/observability`: `ADMIN` Bearer JWT only (`401` unauth, `403` `TA` / `STUDENT`).

### Exported Metric Families
- `leetkob_queue_depth{stage="judge|check",status="pending|processing|retrying|failed"}`
- `leetkob_queue_oldest_pending_age_seconds`
- `leetkob_grading_submissions_total{verdict="AC|WA|TLE|MLE|RE|CE"}`
- `leetkob_grading_end_to_end_ms{stat="avg|p50|p95"}`
- `leetkob_grading_sandbox_ms{stat="avg|p95"}`
- `leetkob_llm_calls_total{status="OK|SCHEMA_INVALID|EVIDENCE_MISMATCH|TIMEOUT|PROVIDER_ERROR"}`
- `leetkob_llm_latency_ms{stat="avg|p50|p95"}`
- `leetkob_llm_tokens_total{direction="input|output"}`
- `leetkob_llm_estimated_cost_usd`
- `leetkob_llm_budget_limit_usd{scope="per_lab|total"}`
- `leetkob_llm_lab_estimated_cost_usd{lab_id="..."}`
- `leetkob_ta_llm_reviewed_findings_total`
- `leetkob_ta_llm_rejection_rate_ratio`
- `leetkob_ta_blind_review_warning`
