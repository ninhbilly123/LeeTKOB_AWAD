-- Migration: 0007_add_observer_role (UP)
-- PA#5 Task D4 (Criterion 3): expand users.role CHECK constraint to allow the
-- read-only OBSERVER role for observability dashboards, metrics, logs, traces, and alerts.

SET lock_timeout = '2s';

ALTER TABLE users
  DROP CONSTRAINT IF EXISTS users_role_check;

ALTER TABLE users
  ADD CONSTRAINT users_role_check
  CHECK (role IN ('STUDENT', 'TA', 'ADMIN', 'OBSERVER'));
