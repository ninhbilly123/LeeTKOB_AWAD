-- Migration: 0006_add_observability_traces_and_alerts (DOWN)
-- Cleanly reverses observability tables and trace_id columns in reverse dependency order.

SET lock_timeout = '2s';

DROP INDEX IF EXISTS idx_slo_alert_events_slo_key;
DROP INDEX IF EXISTS idx_slo_alert_events_triggered;
DROP TABLE IF EXISTS slo_alert_events;

DROP INDEX IF EXISTS idx_observability_logs_ts_desc;
DROP INDEX IF EXISTS idx_observability_logs_trace_ts;
DROP INDEX IF EXISTS idx_observability_logs_submission_ts;
DROP TABLE IF EXISTS observability_logs;

DROP INDEX IF EXISTS idx_trace_spans_trace_started;
DROP INDEX IF EXISTS idx_trace_spans_submission_started;
DROP TABLE IF EXISTS submission_trace_spans;

DROP INDEX IF EXISTS idx_submission_jobs_trace_id;
DROP INDEX IF EXISTS idx_submissions_trace_id;

ALTER TABLE submission_jobs
  DROP COLUMN IF EXISTS trace_id;

ALTER TABLE submissions
  DROP COLUMN IF EXISTS trace_id;
