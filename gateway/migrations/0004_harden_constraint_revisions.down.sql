-- Migration: 0004_harden_constraint_revisions (DOWN)
-- Restores Migration 0002 lab_constraint_revisions constraints.

SET lock_timeout = '2s';

DELETE FROM lab_constraint_revisions
WHERE constraint_id IS NULL
   OR new_deduction_centipoints > previous_deduction_centipoints;

ALTER TABLE lab_constraint_revisions
  DROP CONSTRAINT IF EXISTS chk_constraint_revisions_faq07_deduction;

ALTER TABLE lab_constraint_revisions
  ADD CONSTRAINT lab_constraint_revisions_check
  CHECK (new_deduction_centipoints <= previous_deduction_centipoints);

ALTER TABLE lab_constraint_revisions
  DROP CONSTRAINT IF EXISTS fk_constraint_revisions_constraint_lab;

ALTER TABLE lab_constraint_revisions
  ALTER COLUMN constraint_id SET NOT NULL;

ALTER TABLE lab_constraint_revisions
  ADD CONSTRAINT fk_constraint_revisions_constraint_lab
  FOREIGN KEY (constraint_id, lab_id)
  REFERENCES lab_constraints (id, lab_id)
  ON DELETE RESTRICT;

ALTER TABLE lab_constraint_revisions
  DROP CONSTRAINT IF EXISTS chk_constraint_revisions_action;

ALTER TABLE lab_constraint_revisions
  DROP COLUMN IF EXISTS is_post_open,
  DROP COLUMN IF EXISTS action;
