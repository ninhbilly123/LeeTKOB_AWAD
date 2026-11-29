-- Migration: 0002_harden_schema_and_indexes (UP)
-- Hardens case-insensitive uniqueness, query-driven hot indexes, and DB-level invariants
-- across the 16 normalized tables without destructive column drops (expand-migrate-contract).

SET lock_timeout = '2s';

-- 1. users: case-insensitive uniqueness on username/email, trimmed identifiers, keyset role index
UPDATE users
SET username = btrim(username),
    email = LOWER(btrim(email))
WHERE username <> btrim(username)
   OR email <> LOWER(btrim(email));

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_username_key;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_email_key;

CREATE UNIQUE INDEX IF NOT EXISTS uniq_users_username_lower
  ON users (LOWER(username));

CREATE UNIQUE INDEX IF NOT EXISTS uniq_users_email_lower
  ON users (LOWER(email));

ALTER TABLE users
  ADD CONSTRAINT chk_users_trimmed_ids
  CHECK (
    btrim(id) <> ''
    AND id = btrim(id)
    AND username = btrim(username)
    AND email = btrim(email)
  );

CREATE INDEX IF NOT EXISTS idx_users_role_cursor
  ON users (role, created_at DESC, id DESC)
  WHERE is_active = TRUE;

-- 2. classes: remove redundant case-sensitive UNIQUE(code)/UNIQUE(invite_code), add UPPER(invite_code) index
UPDATE classes
SET code = btrim(code),
    invite_code = CASE WHEN invite_code IS NULL THEN NULL ELSE UPPER(btrim(invite_code)) END
WHERE code <> btrim(code)
   OR (invite_code IS NOT NULL AND invite_code <> UPPER(btrim(invite_code)));

ALTER TABLE classes DROP CONSTRAINT IF EXISTS classes_code_key;
ALTER TABLE classes DROP CONSTRAINT IF EXISTS classes_invite_code_key;

CREATE UNIQUE INDEX IF NOT EXISTS uniq_classes_invite_code_upper
  ON classes (UPPER(invite_code))
  WHERE invite_code IS NOT NULL;

ALTER TABLE classes
  ADD CONSTRAINT chk_classes_trimmed_codes
  CHECK (
    btrim(id) <> ''
    AND id = btrim(id)
    AND code = btrim(code)
    AND (invite_code IS NULL OR invite_code = UPPER(btrim(invite_code)))
  );

-- 3. class_enrollments: default ACTIVE status, dropped_at timestamp invariant, active student count index
ALTER TABLE class_enrollments
  ALTER COLUMN status SET DEFAULT 'ACTIVE';

ALTER TABLE class_enrollments
  ADD COLUMN IF NOT EXISTS dropped_at TIMESTAMPTZ NULL;

UPDATE class_enrollments
SET dropped_at = NOW()
WHERE status = 'DROPPED' AND dropped_at IS NULL;

ALTER TABLE class_enrollments
  ADD CONSTRAINT chk_enrollments_dropped_at
  CHECK ((status = 'DROPPED') = (dropped_at IS NOT NULL));

CREATE INDEX IF NOT EXISTS idx_enrollments_class_active
  ON class_enrollments (class_id)
  WHERE status = 'ACTIVE';

-- 4. lab_constraints & lab_constraint_revisions: canonicalize check_type, JSON array guard, composite audit FK
UPDATE lab_constraints
SET check_type = 'LLM'
WHERE check_type = 'SEMANTIC_LLM';

ALTER TABLE lab_constraints DROP CONSTRAINT IF EXISTS lab_constraints_check_type_check;

ALTER TABLE lab_constraints
  ADD CONSTRAINT chk_lab_constraints_check_type
  CHECK (check_type IN ('HARD_RULE', 'LLM'));

ALTER TABLE lab_constraints
  ADD CONSTRAINT chk_lab_constraints_ban_patterns_array
  CHECK (jsonb_typeof(ban_patterns) = 'array');

ALTER TABLE lab_constraints
  ADD CONSTRAINT uniq_lab_constraints_id_lab
  UNIQUE (id, lab_id);

ALTER TABLE lab_constraint_revisions
  DROP CONSTRAINT IF EXISTS lab_constraint_revisions_constraint_id_fkey;

ALTER TABLE lab_constraint_revisions
  ADD CONSTRAINT fk_constraint_revisions_constraint_lab
  FOREIGN KEY (constraint_id, lab_id)
  REFERENCES lab_constraints (id, lab_id)
  ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS idx_constraint_revisions_lab
  ON lab_constraint_revisions (lab_id, created_at DESC);

-- 5. submissions: index for TA lab-wide submission lookup & pagination
CREATE INDEX IF NOT EXISTS idx_submissions_lab_submitted
  ON submissions (lab_id, submitted_at DESC, id DESC);

-- 6. submission_jobs: stale lease recovery index + processing lease invariant
UPDATE submission_jobs
SET locked_by = COALESCE(locked_by, 'recovered'),
    locked_at = COALESCE(locked_at, updated_at)
WHERE status = 'PROCESSING'
  AND (locked_by IS NULL OR locked_at IS NULL);

ALTER TABLE submission_jobs
  ADD CONSTRAINT chk_jobs_processing_lease
  CHECK (status <> 'PROCESSING' OR (locked_by IS NOT NULL AND locked_at IS NOT NULL));

CREATE INDEX IF NOT EXISTS idx_jobs_stale_processing
  ON submission_jobs (locked_at)
  WHERE status = 'PROCESSING';

-- 7. idempotency_records: expiry sanity guard
ALTER TABLE idempotency_records
  ADD CONSTRAINT chk_idempotency_expiry
  CHECK (expires_at > created_at);

-- 8. constraint_findings: guarantee PASS decisions never carry non-zero deductions
UPDATE constraint_findings
SET ta_deduction_centipoints = 0
WHERE ta_decision = 'PASS'
  AND ta_deduction_centipoints IS DISTINCT FROM 0;

ALTER TABLE constraint_findings
  ADD CONSTRAINT chk_findings_pass_zero_deduction
  CHECK (ta_decision IS DISTINCT FROM 'PASS' OR ta_deduction_centipoints = 0);

-- 9. model_call_logs: hot index for per-lab cost-cap countLabModelCalls(labId)
CREATE INDEX IF NOT EXISTS idx_model_call_logs_lab
  ON model_call_logs (lab_id, created_at DESC);

-- 10. audit_logs: lab and submission audit timeline indexes
CREATE INDEX IF NOT EXISTS idx_audit_logs_lab_created
  ON audit_logs (lab_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_submission
  ON audit_logs (submission_id, created_at DESC)
  WHERE submission_id IS NOT NULL;
