-- Migration: 0002_harden_schema_and_indexes (DOWN)
-- Cleanly reverses every constraint, column, and index introduced in 0002.

SET lock_timeout = '2s';

-- 10. audit_logs
DROP INDEX IF EXISTS idx_audit_logs_submission;
DROP INDEX IF EXISTS idx_audit_logs_lab_created;

-- 9. model_call_logs
DROP INDEX IF EXISTS idx_model_call_logs_lab;

-- 8. constraint_findings
ALTER TABLE constraint_findings DROP CONSTRAINT IF EXISTS chk_findings_pass_zero_deduction;

-- 7. idempotency_records
ALTER TABLE idempotency_records DROP CONSTRAINT IF EXISTS chk_idempotency_expiry;

-- 6. submission_jobs
DROP INDEX IF EXISTS idx_jobs_stale_processing;
ALTER TABLE submission_jobs DROP CONSTRAINT IF EXISTS chk_jobs_processing_lease;

-- 5. submissions
DROP INDEX IF EXISTS idx_submissions_lab_submitted;

-- 4. lab_constraint_revisions & lab_constraints
DROP INDEX IF EXISTS idx_constraint_revisions_lab;

ALTER TABLE lab_constraint_revisions
  DROP CONSTRAINT IF EXISTS fk_constraint_revisions_constraint_lab;

ALTER TABLE lab_constraint_revisions
  ADD CONSTRAINT lab_constraint_revisions_constraint_id_fkey
  FOREIGN KEY (constraint_id)
  REFERENCES lab_constraints (id)
  ON DELETE CASCADE;

ALTER TABLE lab_constraints DROP CONSTRAINT IF EXISTS uniq_lab_constraints_id_lab;
ALTER TABLE lab_constraints DROP CONSTRAINT IF EXISTS chk_lab_constraints_ban_patterns_array;
ALTER TABLE lab_constraints DROP CONSTRAINT IF EXISTS chk_lab_constraints_check_type;

ALTER TABLE lab_constraints
  ADD CONSTRAINT lab_constraints_check_type_check
  CHECK (check_type IN ('HARD_RULE', 'LLM', 'SEMANTIC_LLM'));

-- 3. class_enrollments
DROP INDEX IF EXISTS idx_enrollments_class_active;
ALTER TABLE class_enrollments DROP CONSTRAINT IF EXISTS chk_enrollments_dropped_at;
ALTER TABLE class_enrollments DROP COLUMN IF EXISTS dropped_at;
ALTER TABLE class_enrollments ALTER COLUMN status DROP DEFAULT;

-- 2. classes
ALTER TABLE classes DROP CONSTRAINT IF EXISTS chk_classes_trimmed_codes;
DROP INDEX IF EXISTS uniq_classes_invite_code_upper;
ALTER TABLE classes ADD CONSTRAINT classes_invite_code_key UNIQUE (invite_code);
ALTER TABLE classes ADD CONSTRAINT classes_code_key UNIQUE (code);

-- 1. users
DROP INDEX IF EXISTS idx_users_role_cursor;
ALTER TABLE users DROP CONSTRAINT IF EXISTS chk_users_trimmed_ids;
DROP INDEX IF EXISTS uniq_users_email_lower;
DROP INDEX IF EXISTS uniq_users_username_lower;
ALTER TABLE users ADD CONSTRAINT users_email_key UNIQUE (email);
ALTER TABLE users ADD CONSTRAINT users_username_key UNIQUE (username);
