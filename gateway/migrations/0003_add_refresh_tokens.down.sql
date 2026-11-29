-- Migration: 0003_add_refresh_tokens (DOWN)
-- Cleanly removes hashed JWT refresh token table and index.

SET lock_timeout = '2s';

DROP INDEX IF EXISTS idx_refresh_tokens_user_active;
DROP TABLE IF EXISTS refresh_tokens;
