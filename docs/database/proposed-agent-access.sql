-- REVIEW ONLY — NOT APPLIED.
-- First migrate Portal login/account reads and writes to authenticated server APIs.
-- Existing Portal clients currently depend on public users-table access.
-- This script intentionally refuses to run against that unsafe identity source.
BEGIN;
DO $$
BEGIN
  IF pg_catalog.has_any_column_privilege('anon', 'public.users', 'SELECT,INSERT,UPDATE')
     OR pg_catalog.has_table_privilege('anon', 'public.users', 'DELETE,TRUNCATE')
     OR pg_catalog.has_any_column_privilege('authenticated', 'public.users', 'SELECT,INSERT,UPDATE')
     OR pg_catalog.has_table_privilege('authenticated', 'public.users', 'DELETE,TRUNCATE')
     OR pg_catalog.has_any_column_privilege('anon', 'public.branches', 'INSERT,UPDATE')
     OR pg_catalog.has_table_privilege('anon', 'public.branches', 'DELETE,TRUNCATE')
     OR pg_catalog.has_any_column_privilege('authenticated', 'public.branches', 'INSERT,UPDATE')
     OR pg_catalog.has_table_privilege('authenticated', 'public.branches', 'DELETE,TRUNCATE') THEN
    RAISE EXCEPTION 'Migrate account/branch management and protect identity sources before enabling personal agents';
  END IF;
END $$;

CREATE TABLE public.agent_access_keys (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  label varchar(60) NOT NULL CHECK (length(btrim(label)) > 0),
  token_sha256 varchar(64) NOT NULL UNIQUE CHECK (token_sha256 ~ '^[a-f0-9]{64}$'),
  password_fingerprint varchar(43) NOT NULL CHECK (password_fingerprint ~ '^[A-Za-z0-9_-]{43}$'),
  scopes text[] NOT NULL CHECK (cardinality(scopes) BETWEEN 1 AND 9 AND scopes <@ ARRAY[
    'directory:read','inventory:read','courses:read','attendance:read','shifts:read',
    'requests:read','progress:write','shifts:write','requests:write'
  ]::text[]),
  grant_snapshot jsonb NOT NULL CHECK (jsonb_typeof(grant_snapshot) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  CHECK (expires_at > created_at)
);
CREATE INDEX agent_access_keys_owner_created ON public.agent_access_keys(owner_id, created_at DESC, id DESC);
ALTER TABLE public.agent_access_keys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.agent_access_keys FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.agent_access_keys TO service_role;
COMMENT ON TABLE public.agent_access_keys IS 'Server-managed personal agent credentials. No plaintext bearer tokens. No public client access.';

-- Called before management or Agent authentication. Permission regression disables
-- the integration instead of accepting identities from a publicly writable source.
-- This checks direct/inherited grants. Audit updatable views, SECURITY DEFINER
-- functions and privileged server endpoints separately before activation.
CREATE FUNCTION public.agent_identity_is_protected()
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
  SELECT NOT (
    pg_catalog.has_any_column_privilege('anon', 'public.users', 'SELECT,INSERT,UPDATE')
    OR pg_catalog.has_table_privilege('anon', 'public.users', 'DELETE,TRUNCATE')
    OR pg_catalog.has_any_column_privilege('authenticated', 'public.users', 'SELECT,INSERT,UPDATE')
    OR pg_catalog.has_table_privilege('authenticated', 'public.users', 'DELETE,TRUNCATE')
    OR pg_catalog.has_any_column_privilege('anon', 'public.branches', 'INSERT,UPDATE')
    OR pg_catalog.has_table_privilege('anon', 'public.branches', 'DELETE,TRUNCATE')
    OR pg_catalog.has_any_column_privilege('authenticated', 'public.branches', 'INSERT,UPDATE')
    OR pg_catalog.has_table_privilege('authenticated', 'public.branches', 'DELETE,TRUNCATE')
    OR pg_catalog.has_any_column_privilege('anon', 'public.agent_access_keys', 'SELECT,INSERT,UPDATE')
    OR pg_catalog.has_table_privilege('anon', 'public.agent_access_keys', 'DELETE,TRUNCATE')
    OR pg_catalog.has_any_column_privilege('authenticated', 'public.agent_access_keys', 'SELECT,INSERT,UPDATE')
    OR pg_catalog.has_table_privilege('authenticated', 'public.agent_access_keys', 'DELETE,TRUNCATE')
  );
$$;
REVOKE ALL ON FUNCTION public.agent_identity_is_protected() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agent_identity_is_protected() TO service_role;
COMMIT;

-- Rollback/disable: remove Agent runtime configuration or revert the feature release.
-- Preserve the protected credential table; do not drop users or weaken account grants.
