# 08. Chi tiết Các Luồng Chạy Xuyên Suốt Hệ thống (End-to-End Execution Flows)

> **Mục tiêu:** Theo dõi trọn vẹn đường đi của một yêu cầu qua nhiều service (`Web` → `Nginx`/`Caddy` → `Gateway` → `PostgreSQL` → `Judge Worker` → `Docker Sandbox` → `Checker` → `LLM` → `SSE`), kèm `sequenceDiagram` và trích dẫn chính xác tên hàm/file xử lý.

---

## 1. Luồng Nộp bài C++17 → Outbox → Sandbox → Checker → Trace → SSE

Đây là luồng xương sống kết nối tất cả 4 service chạy nền và 7 span Distributed Tracing.

```mermaid
sequenceDiagram
    autonumber
    participant Web as Web (StudentLabSolvePage)
    participant GW as Gateway (SubmissionsController / Service)
    participant PG as PostgreSQL 16
    participant JW as Judge Worker (JudgeWorker)
    participant SB as C++17 Sandbox (Docker)
    participant CHK as Checker (Python server.py)
    participant LLM as Claude / Gemini API

    Web->>GW: POST /api/labs/:labId/submissions (Bearer JWT, Idempotency-Key, {code})
    GW->>GW: Middleware chụp receivedAt + gắn traceId/requestId (configure-app.ts)
    GW->>GW: ClassOwnershipGuard kiểm tra STUDENT & activeClassesAsync (DB live)
    GW->>PG: BEGIN -> pg_advisory_xact_lock(studentId) -> check idempotency_records
    GW->>PG: Check openedAt/deadline -> set old is_counting=FALSE -> INSERT submissions(QUEUED)
    GW->>PG: INSERT submission_jobs(JUDGE, PENDING) + idempotency_records + span(http.submit) + log
    GW->>PG: SELECT pg_notify('submission_jobs_ready', job.id) -> COMMIT
    GW-->>Web: 201 Created {id, status: "QUEUED", idempotencyKey}

    Web->>GW: GET /api/labs/:labId/submissions/:id/events (fetch ReadableStream SSE)
    GW->>GW: SubmissionEventsService.streamSubmissionEvents() gắn emitter trước fetchSnapshot()
    GW-->>Web: event: snapshot {status: "QUEUED"}

    PG-->>JW: LISTEN submission_jobs_ready
    JW->>PG: TX1: claimNextJob(JUDGE) FOR UPDATE SKIP LOCKED -> JUDGING + pg_notify(submission_updates)
    PG-->>GW: NOTIFY submission_updates
    GW-->>Web: event: update {status: "JUDGING"}

    JW->>SB: docker run leetkob-cpp-sandbox:pa3 compile (stdin: C++ -> stdout: ELF)
    loop Tuần tự từng test case
        JW->>SB: docker run leetkob-cpp-sandbox:pa3 run (stdin: len + ELF + input -> stdout + rusage)
    end
    JW->>PG: TX2: recordJudgeResult (locked_by fencing) -> COMPLETED + submission_test_results
    alt overallVerdict === "AC"
        JW->>PG: Đổi job sang stage='CHECK', status='PENDING', attempts=0 + pg_notify(jobs_ready)
    else non-AC (WA/TLE/MLE/RE/CE)
        JW->>PG: Đổi job status='DONE', checker_status='NOT_APPLICABLE' + rebalanceLabPassSample()
    end
    JW->>PG: pg_notify('submission_updates', submissionId) -> COMMIT
    JW->>PG: persistObservabilityBestEffort: spans(queue.wait_judge, judge.sandbox) + log(judge_completed)
    PG-->>GW: NOTIFY submission_updates
    GW-->>Web: event: update + event: done {overallVerdict, testVerdicts[]} (chưa có findings/điểm)

    opt overallVerdict === "AC"
        PG-->>JW: LISTEN submission_jobs_ready
        JW->>PG: TX3: claimNextJob(CHECK) + getLlmUsageSummary(labId) -> tính costCapExceeded
        JW->>CHK: POST /check (X-Request-Id: traceId, {sourceCode, constraints, studentIdentifiers, costCapExceeded})
        CHK->>CHK: Stage 1 (hard_rules.py): tree-sitter AST
        opt Còn semantic constraints & MODEL_OFF=0 & !costCapExceeded
            CHK->>CHK: Stage 2 (sanitizer.py): xóa comment, [REDACTED] PII, [TAG_REDACTED]
            loop Từng semantic constraint độc lập
                CHK->>LLM: Stage 3 (llm_client.py): tool_use (Claude) / JSON (Gemini)
                LLM-->>CHK: JSON + requestId + tokens
                CHK->>CHK: Stage 4 (guardrails.py): cấm điểm + verify từng dòng evidence
            end
        end
        CHK-->>JW: 200 CheckerResult {results[], callLogs[], hardRulesMs}
        JW->>PG: TX4: recordCheckerResult (locked_by fencing) -> upsert constraint_findings + model_call_logs + 10% pass sample -> DONE
        JW->>PG: persistObservabilityBestEffort: spans(queue.wait_check, checker.hard_rules, checker.llm_call[], store.verdict) + logs
    end
```

---

## 2. Luồng TA Duyệt bài, Publish & Khiếu nại Điểm (`FAQ-08` – `FAQ-14`)

```mermaid
sequenceDiagram
    autonumber
    participant TA as Web (TaReviewQueuePage)
    participant ST as Web (StudentLabSolvePage)
    participant GW as Gateway (SubmissionsService)
    participant PG as PostgreSQL 16

    TA->>GW: GET /api/labs/:labId/review-queue?scope=counted
    GW->>PG: Đọc các bài AC is_counting=TRUE + findings (100% violation/unsure + 10% sampled pass)
    GW-->>TA: 200 {items[], nextCursor}

    opt Bulk duyệt chỉ HARD_RULE
        TA->>GW: POST /api/labs/:labId/review-queue/bulk-approve-hard-rule
        GW->>PG: TX: Approve các finding source='HARD_RULE' & verdict='violation' + audit_logs
        GW-->>TA: 200 {approvedCount}
    end

    TA->>GW: PATCH /api/labs/:labId/submissions/:subId/findings/:fndId {decision, evidence, reason}
    GW->>PG: TX: FOR UPDATE finding -> cập nhật review_status, ta_decision, ta_evidence + audit_logs
    GW-->>TA: 200 Updated Finding

    TA->>GW: POST /api/labs/:labId/publish
    GW->>PG: TX: Check now>=deadline, 100% counted judged/checked, rebalancePassSample (HMAC-SHA256), 0 PENDING_REVIEW
    GW->>PG: UPDATE labs SET published_at = NOW() + INSERT audit_logs (PUBLISH_LAB_GRADES) -> COMMIT
    GW-->>TA: 200 {isPublished: true, publishedAt}

    ST->>GW: GET /api/labs/:labId/submissions/:subId
    GW->>PG: Đọc submission + approved deductions + appeals + scoreAdjustments + resolvedByName
    GW-->>ST: 200 {finalScore, deductions[], appeals[], scoreAdjustments[]}

    Note over ST,TA: Trong vòng 7 ngày kể từ publishedAt (FAQ-13, FAQ-14)
    ST->>GW: POST .../findings/:fndId/appeals {reason}
    GW->>PG: TX: Check <=7d, chính chủ, AC không manualScore, APPROVED_VIOLATION, UNIQUE(finding_id) -> INSERT grade_appeals
    GW-->>ST: 201 GradeAppeal (status: "PENDING")

    TA->>GW: PATCH /api/labs/:labId/appeals/:appealId {decision: "ACCEPTED"|"REJECTED", reason}
    GW->>PG: TX: FOR UPDATE appeal & finding -> cập nhật status + ta_decision_reason + resolved_by
    opt decision === "ACCEPTED"
        GW->>PG: Chuyển finding -> DISMISSED_PASS, ta_decision='PASS', ta_deduction_centipoints=0
    end
    GW->>PG: INSERT audit_logs (RESOLVE_GRADE_APPEAL) -> COMMIT
    GW-->>TA: 200 GradeAppealView (kèm resolvedByName)
```

---

## 3. Luồng Đọc Dữ liệu Observability, Logs, Traces & SLO Alerts (PA#5)

```mermaid
sequenceDiagram
    autonumber
    participant OBS as Observer / Admin (AdminObservabilityPage)
    participant GW as Gateway (ObservabilityController + SloAlertService)
    participant PG as PostgreSQL 16
    participant WH as Alert Webhook (Optional)

    Note over GW,WH: Vòng lặp nền mỗi 30s (SLO_EVAL_INTERVAL_MS) hoặc bấm nút Admin
    GW->>PG: 5 SQL aggregates song song (queue, grading, llm, usage, taReview/unsure) + HttpMetricsTracker
    GW->>GW: evaluateSlos(snapshot) -> kiểm tra 4 SLO (judge_p95, queue_age, http_5xx, llm_budget)
    opt Phát hiện chuyển trạng thái OK <-> FIRING
        GW->>WH: POST ALERT_WEBHOOK_URL (timeout 5s, non-fatal)
        GW->>PG: INSERT slo_alert_events + INSERT observability_logs (cùng timestamp triggeredAt)
    end

    OBS->>GW: GET /api/admin/observability (Bearer ADMIN hoặc OBSERVER)
    GW-->>OBS: 200 AdminObservabilitySnapshot (7 nhóm KPI)
    OBS->>GW: GET /api/admin/logs?submissionId=sub_123
    GW->>PG: SELECT metadata-only từ observability_logs (cấm join code/prompt/PII)
    GW-->>OBS: 200 {items[]}
    OBS->>GW: GET /api/admin/traces/sub_123
    GW->>PG: SELECT từ submission_trace_spans ORDER BY started_at ASC
    GW-->>OBS: 200 {submissionId, traceId, totalDurationMs, spans[1..7]}
```
