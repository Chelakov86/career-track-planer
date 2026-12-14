-- Integration Tokens let external agents (e.g. Muse) call the
-- /api/integration/jobs endpoint for one user without that user's login or
-- the Supabase service-role key. Each agent gets its own token with
-- fine-grained scopes and an optional expiry; only the SHA-256 hash of a
-- token is stored and the plaintext (ct_live_...) is shown once in the app.
-- Writes through the API are recorded in integration_audit_log.
-- Run this in your Supabase SQL Editor (after the jobs table exists).
-- Safe to re-run.

CREATE TABLE IF NOT EXISTS integration_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
  name TEXT NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  token_hash TEXT NOT NULL UNIQUE,
  scopes TEXT[] NOT NULL CHECK (
    cardinality(scopes) BETWEEN 1 AND 5
    AND scopes <@ ARRAY[
      'jobs:read', 'jobs:create', 'jobs:update-status',
      'jobs:update-notes', 'interviews:read'
    ]::TEXT[]
  ),
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ
);

-- For databases that already ran an earlier draft of this migration.
ALTER TABLE integration_tokens
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_integration_tokens_user_id
  ON integration_tokens(user_id);

CREATE INDEX IF NOT EXISTS idx_integration_tokens_token_hash
  ON integration_tokens(token_hash);

ALTER TABLE integration_tokens ENABLE ROW LEVEL SECURITY;

-- Users manage only their own tokens. The server API uses the service-role
-- client (which bypasses RLS) and always scopes queries by the token's
-- user_id; token_hash is never returned by the API.
DROP POLICY IF EXISTS "Users can view their own integration tokens" ON integration_tokens;
CREATE POLICY "Users can view their own integration tokens"
  ON integration_tokens FOR SELECT
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can insert their own integration tokens" ON integration_tokens;
CREATE POLICY "Users can insert their own integration tokens"
  ON integration_tokens FOR INSERT
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can update their own integration tokens" ON integration_tokens;
CREATE POLICY "Users can update their own integration tokens"
  ON integration_tokens FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can delete their own integration tokens" ON integration_tokens;
CREATE POLICY "Users can delete their own integration tokens"
  ON integration_tokens FOR DELETE
  USING (auth.uid() = user_id);

COMMENT ON TABLE integration_tokens IS
  'Hashed, scoped, revocable API tokens for the /api/integration/jobs endpoint';
COMMENT ON COLUMN integration_tokens.token_hash IS
  'SHA-256 hex digest of the ct_live_ token; plaintext is never stored';

-- Append-only record of writes made through the integration API, so the
-- user can see which agent changed what. details stays minimal (company,
-- position, from/to status) — never notes content or secrets. Reads (GET)
-- are not audited.
CREATE TABLE IF NOT EXISTS integration_audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES auth.users(id) ON DELETE CASCADE NOT NULL,
  token_id UUID REFERENCES integration_tokens(id) ON DELETE SET NULL,
  token_name TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN (
    'job.created', 'job.deduplicated',
    'job.status_updated', 'job.notes_updated', 'job.updated'
  )),
  job_id UUID REFERENCES jobs(id) ON DELETE SET NULL,
  details JSONB NOT NULL DEFAULT '{}'::JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_integration_audit_log_user_created
  ON integration_audit_log(user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_integration_audit_log_token_id
  ON integration_audit_log(token_id);

ALTER TABLE integration_audit_log ENABLE ROW LEVEL SECURITY;

-- Owners can read their own audit entries. There are deliberately no
-- INSERT/UPDATE/DELETE policies: only the server API (service role, which
-- bypasses RLS) writes audit rows, so clients cannot forge or erase them.
DROP POLICY IF EXISTS "Users can view their own integration audit log" ON integration_audit_log;
CREATE POLICY "Users can view their own integration audit log"
  ON integration_audit_log FOR SELECT
  USING (auth.uid() = user_id);

COMMENT ON TABLE integration_audit_log IS
  'Audit trail of integration API writes per token/agent; GET is not audited';
COMMENT ON COLUMN integration_tokens.expires_at IS
  'Optional expiry; the API rejects expired tokens with code token_expired';
