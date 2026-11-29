-- Migration: 0004_harden_constraint_revisions (UP)
-- Preserves FAQ-07 constraint revision history when constraints are deleted after opening
-- and distinguishes pre-open vs post-open revision actions (Proposal C4).

SET lock_timeout = '2s';

ALTER TABLE lab_constraint_revisions
  ADD COLUMN IF NOT EXISTS action TEXT NOT NULL DEFAULT 'UPDATE',
  ADD COLUMN IF NOT EXISTS is_post_open BOOLEAN NOT NULL DEFAULT TRUE;

ALTER TABLE lab_constraint_revisions
  DROP CONSTRAINT IF EXISTS chk_constraint_revisions_action;

ALTER TABLE lab_constraint_revisions
  ADD CONSTRAINT chk_constraint_revisions_action
  CHECK (action IN ('CREATE', 'UPDATE', 'DELETE'));

ALTER TABLE lab_constraint_revisions
  ALTER COLUMN constraint_id DROP NOT NULL;

ALTER TABLE lab_constraint_revisions
  DROP CONSTRAINT IF EXISTS fk_constraint_revisions_constraint_lab;

ALTER TABLE lab_constraint_revisions
  ADD CONSTRAINT fk_constraint_revisions_constraint_lab
  FOREIGN KEY (constraint_id, lab_id)
  REFERENCES lab_constraints (id, lab_id)
  ON DELETE SET NULL (constraint_id);

ALTER TABLE lab_constraint_revisions
  DROP CONSTRAINT IF EXISTS lab_constraint_revisions_check;

ALTER TABLE lab_constraint_revisions
  DROP CONSTRAINT IF EXISTS chk_constraint_revisions_faq07_deduction;

-- FAQ-07: after opening a lab (is_post_open = TRUE), additions are forbidden and deductions may never increase.
ALTER TABLE lab_constraint_revisions
  ADD CONSTRAINT chk_constraint_revisions_faq07_deduction
  CHECK (
    NOT is_post_open
    OR (
      action IN ('UPDATE', 'DELETE')
      AND new_deduction_centipoints <= previous_deduction_centipoints
    )
  );
