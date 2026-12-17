-- Migration: 0007_add_observer_role (DOWN)
-- Restores the original 3-role CHECK constraint on users.role.

SET lock_timeout = '2s';

DELETE FROM users WHERE role = 'OBSERVER';

ALTER TABLE users
  DROP CONSTRAINT IF EXISTS users_role_check;

ALTER TABLE users
  ADD CONSTRAINT users_role_check
  CHECK (role IN ('STUDENT', 'TA', 'ADMIN'));
