-- Migration: 0006_add_observability_traces_and_alerts (UP)
-- PA#5 Task D3 + D4 foundation:
--   1. Expand-only nullable trace_id on submissions & submission_jobs for end-to-end tracing.
--   2. submission_trace_spans for 7-step distributed trace waterfall across queue & workers.
--   3. observability_logs for structured log lookup by one submissionId across all 3 services.
--   4. slo_alert_events for durable SLO alert firing/resolution history (D4).

SET lock_timeout = '2s';

ALTER TABLE submissions
  ADD COLUMN IF NOT EXISTS trace_id TEXT NULL;

ALTER TABLE submission_jobs
  ADD COLUMN IF NOT EXISTS trace_id TEXT NULL;

CREATE INDEX IF NOT EXISTS idx_submissions_trace_id
  ON submissions (trace_id)
  WHERE trace_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_submission_jobs_trace_id
  ON submission_jobs (trace_id)
  WHERE trace_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS submission_trace_spans (
  id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  trace_id TEXT NOT NULL CHECK (btrim(trace_id) <> ''),
  service TEXT NOT NULL CHECK (service IN ('gateway', 'judge-worker', 'checker')),
  span_name TEXT NOT NULL CHECK (
    span_name IN (
      'http.submit',
      'queue.wait_judge',
      'judge.sandbox',
      'queue.wait_check',
      'checker.hard_rules',
      'checker.llm_call',
      'store.verdict'
    )
  ),
  status TEXT NOT NULL DEFAULT 'OK' CHECK (status IN ('OK', 'ERROR', 'SKIPPED')),
  started_at TIMESTAMPTZ NOT NULL,
  ended_at TIMESTAMPTZ NOT NULL,
  duration_ms INTEGER NOT NULL CHECK (duration_ms >= 0),
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (ended_at >= started_at)
);

CREATE INDEX IF NOT EXISTS idx_trace_spans_submission_started
  ON submission_trace_spans (submission_id, started_at ASC, id ASC);

CREATE INDEX IF NOT EXISTS idx_trace_spans_trace_started
  ON submission_trace_spans (trace_id, started_at ASC, id ASC);

CREATE TABLE IF NOT EXISTS observability_logs (
  id TEXT PRIMARY KEY,
  ts TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  level TEXT NOT NULL CHECK (level IN ('debug', 'info', 'warn', 'error')),
  service TEXT NOT NULL CHECK (service IN ('gateway', 'judge-worker', 'checker')),
  trace_id TEXT NULL,
  request_id TEXT NULL,
  submission_id TEXT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  lab_id TEXT NULL REFERENCES labs(id) ON DELETE SET NULL,
  event TEXT NOT NULL CHECK (btrim(event) <> ''),
  duration_ms INTEGER NULL CHECK (duration_ms IS NULL OR duration_ms >= 0),
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_observability_logs_submission_ts
  ON observability_logs (submission_id, ts ASC, id ASC)
  WHERE submission_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_observability_logs_trace_ts
  ON observability_logs (trace_id, ts ASC, id ASC)
  WHERE trace_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_observability_logs_ts_desc
  ON observability_logs (ts DESC, id DESC);

CREATE TABLE IF NOT EXISTS slo_alert_events (
  id TEXT PRIMARY KEY,
  slo_key TEXT NOT NULL CHECK (btrim(slo_key) <> ''),
  state TEXT NOT NULL CHECK (state IN ('FIRING', 'RESOLVED')),
  measured_value DOUBLE PRECISION NOT NULL,
  threshold_value DOUBLE PRECISION NOT NULL,
  summary TEXT NOT NULL CHECK (btrim(summary) <> ''),
  webhook_delivered BOOLEAN NOT NULL DEFAULT FALSE,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  triggered_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_slo_alert_events_triggered
  ON slo_alert_events (triggered_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_slo_alert_events_slo_key
  ON slo_alert_events (slo_key, triggered_at DESC);
