-- Migration: 0005_add_lab_sample_seed (UP)
-- Adds a server-side per-lab random sample_seed for unbiased HMAC-SHA256 10% pass sampling (PA#4, FAQ-10).

SET lock_timeout = '2s';

ALTER TABLE labs
  ADD COLUMN IF NOT EXISTS sample_seed TEXT NULL;

UPDATE labs
SET sample_seed = md5(id || '-' || random()::text || '-' || clock_timestamp()::text)
WHERE sample_seed IS NULL OR btrim(sample_seed) = '';

ALTER TABLE labs
  ALTER COLUMN sample_seed SET DEFAULT md5(random()::text || '-' || clock_timestamp()::text),
  ALTER COLUMN sample_seed SET NOT NULL;

ALTER TABLE labs
  DROP CONSTRAINT IF EXISTS chk_labs_sample_seed_nonempty;

ALTER TABLE labs
  ADD CONSTRAINT chk_labs_sample_seed_nonempty
  CHECK (btrim(sample_seed) <> '');
