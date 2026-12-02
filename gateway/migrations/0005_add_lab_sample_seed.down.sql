-- Migration: 0005_add_lab_sample_seed (DOWN)
-- Removes per-lab sample_seed column from labs.

SET lock_timeout = '2s';

ALTER TABLE labs
  DROP CONSTRAINT IF EXISTS chk_labs_sample_seed_nonempty;

ALTER TABLE labs
  DROP COLUMN IF EXISTS sample_seed;
