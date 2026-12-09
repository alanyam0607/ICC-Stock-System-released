-- Additive migration: Scheme B (device sessions + rotating refresh tokens) & Scheme C (WebAuthn Passkeys).
-- Zero changes to existing users, branches, agent_access_keys, or business tables.
-- All tables are strictly private to server-side service_role with RLS enabled.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- 1. Device-backed Portal sessions with rotating refresh token hashes & reuse detection
CREATE TABLE IF NOT EXISTS public.portal_sessions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  session_key text NOT NULL UNIQUE CHECK (session_key ~ '^ses_[A-Za-z0-9_-]{22}$'),
  user_id text NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  password_fingerprint text NOT NULL CHECK (password_fingerprint ~ '^[A-Za-z0-9_-]{43}$'),
  refresh_token_sha256 text NOT NULL UNIQUE CHECK (refresh_token_sha256 ~ '^[a-f0-9]{64}$'),
  prev_refresh_token_sha256 text CHECK (prev_refresh_token_sha256 IS NULL OR prev_refresh_token_sha256 ~ '^[a-f0-9]{64}$'),
  prev_token_grace_until timestamptz,
  device_label text NOT NULL CHECK (length(btrim(device_label)) BETWEEN 1 AND 120),
  ip_prefix text CHECK (ip_prefix IS NULL OR length(ip_prefix) <= 64),
  auth_method text NOT NULL DEFAULT 'password' CHECK (auth_method IN ('password', 'passkey')),
  is_persistent boolean NOT NULL DEFAULT false,
  idle_ttl_seconds integer NOT NULL CHECK (idle_ttl_seconds BETWEEN 60 AND 15552000),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  idle_expires_at timestamptz NOT NULL,
  absolute_expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoke_reason text CHECK (revoke_reason IS NULL OR length(revoke_reason) <= 64),
  CHECK (idle_expires_at <= absolute_expires_at),
  CHECK (absolute_expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS portal_sessions_user_active_idx
  ON public.portal_sessions (user_id, last_seen_at DESC)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS portal_sessions_prev_hash_idx
  ON public.portal_sessions (prev_refresh_token_sha256)
  WHERE prev_refresh_token_sha256 IS NOT NULL;

ALTER TABLE public.portal_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.portal_sessions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.portal_sessions TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.portal_sessions_id_seq TO service_role;

-- 2. WebAuthn Passkeys (Face ID / Touch ID / platform authenticators), strictly RP-ID bound
CREATE TABLE IF NOT EXISTS public.portal_passkeys (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id text NOT NULL UNIQUE CHECK (public_id ~ '^pk_[A-Za-z0-9_-]{22}$'),
  user_id text NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  rp_id text NOT NULL CHECK (length(btrim(rp_id)) BETWEEN 1 AND 253),
  credential_id text NOT NULL UNIQUE CHECK (credential_id ~ '^[A-Za-z0-9_-]{16,1024}$'),
  public_key bytea NOT NULL CHECK (octet_length(public_key) BETWEEN 32 AND 4096),
  counter bigint NOT NULL DEFAULT 0 CHECK (counter >= 0),
  device_type text NOT NULL DEFAULT 'singleDevice' CHECK (device_type IN ('singleDevice', 'multiDevice')),
  backed_up boolean NOT NULL DEFAULT false,
  transports text[] NOT NULL DEFAULT '{}',
  label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 60),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);

CREATE INDEX IF NOT EXISTS portal_passkeys_user_rp_idx
  ON public.portal_passkeys (user_id, rp_id, created_at DESC);

ALTER TABLE public.portal_passkeys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.portal_passkeys FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.portal_passkeys TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.portal_passkeys_id_seq TO service_role;

-- 3. Single-use WebAuthn challenges (5-minute TTL, consumed atomically)
CREATE TABLE IF NOT EXISTS public.portal_webauthn_challenges (
  id uuid PRIMARY KEY,
  challenge text NOT NULL UNIQUE CHECK (challenge ~ '^[A-Za-z0-9_-]{32,128}$'),
  purpose text NOT NULL CHECK (purpose IN ('register', 'login', 'stepup')),
  rp_id text NOT NULL CHECK (length(btrim(rp_id)) BETWEEN 1 AND 253),
  user_id text REFERENCES public.users(id) ON DELETE CASCADE,
  remember_me boolean NOT NULL DEFAULT true,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS portal_webauthn_challenges_expires_idx
  ON public.portal_webauthn_challenges (expires_at);

CREATE INDEX IF NOT EXISTS portal_webauthn_challenges_user_idx
  ON public.portal_webauthn_challenges (user_id)
  WHERE user_id IS NOT NULL;

ALTER TABLE public.portal_webauthn_challenges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.portal_webauthn_challenges FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.portal_webauthn_challenges TO service_role;

-- 4. Atomic refresh-token rotation with 15-second multi-tab concurrency grace window & reuse detection
CREATE OR REPLACE FUNCTION public.portal_rotate_session(
  p_session_key text,
  p_presented_hash text,
  p_next_hash text,
  p_expected_pw_fingerprint text,
  p_ip_prefix text DEFAULT NULL,
  p_grace_seconds integer DEFAULT 15
)
RETURNS TABLE(
  outcome text,
  session_key text,
  user_id text,
  auth_method text,
  is_persistent boolean,
  idle_expires_at timestamptz,
  absolute_expires_at timestamptz
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
DECLARE
  rec public.portal_sessions%ROWTYPE;
  v_now timestamptz := clock_timestamp();
  v_next_idle timestamptz;
BEGIN
  IF p_session_key IS NULL OR p_presented_hash IS NULL OR p_next_hash IS NULL
     OR p_presented_hash !~ '^[a-f0-9]{64}$' OR p_next_hash !~ '^[a-f0-9]{64}$'
     OR p_presented_hash = p_next_hash THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::text, NULL::text, NULL::text, false, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;

  SELECT s.* INTO rec
    FROM public.portal_sessions s
   WHERE s.session_key = p_session_key
   FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT 'not_found'::text, NULL::text, NULL::text, NULL::text, false, NULL::timestamptz, NULL::timestamptz;
    RETURN;
  END IF;

  IF rec.revoked_at IS NOT NULL THEN
    RETURN QUERY SELECT 'revoked'::text, rec.session_key, rec.user_id, rec.auth_method, rec.is_persistent, rec.idle_expires_at, rec.absolute_expires_at;
    RETURN;
  END IF;

  IF rec.idle_expires_at <= v_now OR rec.absolute_expires_at <= v_now THEN
    UPDATE public.portal_sessions
       SET revoked_at = v_now, revoke_reason = 'expired'
     WHERE id = rec.id;
    RETURN QUERY SELECT 'expired'::text, rec.session_key, rec.user_id, rec.auth_method, rec.is_persistent, rec.idle_expires_at, rec.absolute_expires_at;
    RETURN;
  END IF;

  IF p_expected_pw_fingerprint IS NOT NULL AND rec.password_fingerprint IS DISTINCT FROM p_expected_pw_fingerprint THEN
    UPDATE public.portal_sessions
       SET revoked_at = v_now, revoke_reason = 'password_changed'
     WHERE id = rec.id;
    RETURN QUERY SELECT 'password_changed'::text, rec.session_key, rec.user_id, rec.auth_method, rec.is_persistent, rec.idle_expires_at, rec.absolute_expires_at;
    RETURN;
  END IF;

  -- Normal match on current active refresh token hash -> rotate forward
  IF rec.refresh_token_sha256 = p_presented_hash THEN
    v_next_idle := LEAST(rec.absolute_expires_at, v_now + make_interval(secs => rec.idle_ttl_seconds));
    UPDATE public.portal_sessions
       SET prev_refresh_token_sha256 = rec.refresh_token_sha256,
           prev_token_grace_until = v_now + make_interval(secs => GREATEST(1, LEAST(COALESCE(p_grace_seconds, 15), 30))),
           refresh_token_sha256 = p_next_hash,
           last_seen_at = v_now,
           idle_expires_at = v_next_idle,
           ip_prefix = COALESCE(p_ip_prefix, rec.ip_prefix)
     WHERE id = rec.id;
    RETURN QUERY SELECT 'rotated'::text, rec.session_key, rec.user_id, rec.auth_method, rec.is_persistent, v_next_idle, rec.absolute_expires_at;
    RETURN;
  END IF;

  -- Previous token presented: allow short concurrent-tab grace without re-rotating, otherwise lock session on reuse!
  IF rec.prev_refresh_token_sha256 = p_presented_hash THEN
    IF rec.prev_token_grace_until IS NOT NULL AND rec.prev_token_grace_until >= v_now THEN
      RETURN QUERY SELECT 'grace'::text, rec.session_key, rec.user_id, rec.auth_method, rec.is_persistent, rec.idle_expires_at, rec.absolute_expires_at;
      RETURN;
    END IF;
    UPDATE public.portal_sessions
       SET revoked_at = v_now, revoke_reason = 'token_reuse_detected'
     WHERE id = rec.id;
    RETURN QUERY SELECT 'reuse_detected'::text, rec.session_key, rec.user_id, rec.auth_method, rec.is_persistent, rec.idle_expires_at, rec.absolute_expires_at;
    RETURN;
  END IF;

  -- Unknown token presented for an active session_key -> treat as reuse/tampering and revoke immediately
  UPDATE public.portal_sessions
     SET revoked_at = v_now, revoke_reason = 'token_reuse_detected'
   WHERE id = rec.id;
  RETURN QUERY SELECT 'reuse_detected'::text, rec.session_key, rec.user_id, rec.auth_method, rec.is_persistent, rec.idle_expires_at, rec.absolute_expires_at;
END $$;

REVOKE ALL ON FUNCTION public.portal_rotate_session(text, text, text, text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.portal_rotate_session(text, text, text, text, text, integer) TO service_role;

-- 5. Atomic single-use WebAuthn challenge consumption
CREATE OR REPLACE FUNCTION public.portal_consume_webauthn_challenge(
  p_challenge text,
  p_purpose text,
  p_rp_id text
)
RETURNS TABLE(
  id uuid,
  user_id text,
  remember_me boolean
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $$
BEGIN
  DELETE FROM public.portal_webauthn_challenges WHERE expires_at < clock_timestamp();
  RETURN QUERY
    DELETE FROM public.portal_webauthn_challenges c
     WHERE c.challenge = p_challenge
       AND c.purpose = p_purpose
       AND c.rp_id = p_rp_id
       AND c.expires_at >= clock_timestamp()
    RETURNING c.id, c.user_id, c.remember_me;
END $$;

REVOKE ALL ON FUNCTION public.portal_consume_webauthn_challenge(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.portal_consume_webauthn_challenge(text, text, text) TO service_role;

-- 6. Immediate DB ticket revocation helper (clears 45s portal_guard.tickets when revoking sessions)
CREATE OR REPLACE FUNCTION public.portal_revoke_user_tickets(p_user_id text)
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public, portal_guard
AS $$
DECLARE
  v_count integer := 0;
BEGIN
  IF p_user_id IS NULL OR length(btrim(p_user_id)) = 0 THEN
    RETURN 0;
  END IF;
  DELETE FROM portal_guard.tickets WHERE owner_id = p_user_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END $$;

REVOKE ALL ON FUNCTION public.portal_revoke_user_tickets(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.portal_revoke_user_tickets(text) TO service_role;

-- Self-verification block (always rolled back via subtransaction)
DO $$
DECLARE
  v_prefix text := 'sess-verify-' || replace(gen_random_uuid()::text, '-', '');
  v_branch text := v_prefix || '-b';
  v_user text := v_prefix || '-u';
  v_skey text := 'ses_' || substr(v_prefix, 1, 22);
  v_h1 text := repeat('1', 64);
  v_h2 text := repeat('2', 64);
  v_h3 text := repeat('3', 64);
  v_fp text := repeat('A', 43);
  v_out text;
  v_cid uuid := gen_random_uuid();
  v_ch text := 'chg_' || repeat('z', 40);
  v_consumed integer;
BEGIN
  BEGIN
    INSERT INTO public.branches(id, name, type) VALUES (v_branch, 'Verify branch', 'branch');
    INSERT INTO public.users(id, username, password, role, "branchId") VALUES (v_user, v_user, 'not-persisted', 'tutor', v_branch);
    INSERT INTO public.portal_sessions(
      session_key, user_id, password_fingerprint, refresh_token_sha256,
      device_label, auth_method, is_persistent, idle_ttl_seconds,
      idle_expires_at, absolute_expires_at
    ) VALUES (
      v_skey, v_user, v_fp, v_h1,
      'iPhone · Safari PWA', 'password', true, 2592000,
      now() + interval '30 days', now() + interval '90 days'
    );

    -- Normal rotation succeeds
    SELECT r.outcome INTO v_out FROM public.portal_rotate_session(v_skey, v_h1, v_h2, v_fp, '203.0.113.0/24', 15) r;
    IF v_out <> 'rotated' THEN RAISE EXCEPTION 'Expected rotated, got %', v_out; END IF;

    -- Concurrent tab presenting old token inside 15s grace window gets 'grace' without revoking
    SELECT r.outcome INTO v_out FROM public.portal_rotate_session(v_skey, v_h1, v_h3, v_fp, '203.0.113.0/24', 15) r;
    IF v_out <> 'grace' THEN RAISE EXCEPTION 'Expected grace, got %', v_out; END IF;

    -- Expire grace window and replay old token -> reuse_detected + session revoked
    UPDATE public.portal_sessions SET prev_token_grace_until = now() - interval '1 second' WHERE session_key = v_skey;
    SELECT r.outcome INTO v_out FROM public.portal_rotate_session(v_skey, v_h1, v_h3, v_fp, '203.0.113.0/24', 15) r;
    IF v_out <> 'reuse_detected' THEN RAISE EXCEPTION 'Expected reuse_detected, got %', v_out; END IF;

    -- Challenge consumes exactly once
    INSERT INTO public.portal_webauthn_challenges(id, challenge, purpose, rp_id, user_id, remember_me, expires_at)
      VALUES (v_cid, v_ch, 'login', 'portal.icancode.app', v_user, true, now() + interval '5 minutes');
    SELECT count(*) INTO v_consumed FROM public.portal_consume_webauthn_challenge(v_ch, 'login', 'portal.icancode.app');
    IF v_consumed <> 1 THEN RAISE EXCEPTION 'Expected 1 consumed challenge, got %', v_consumed; END IF;
    SELECT count(*) INTO v_consumed FROM public.portal_consume_webauthn_challenge(v_ch, 'login', 'portal.icancode.app');
    IF v_consumed <> 0 THEN RAISE EXCEPTION 'Challenge must not replay'; END IF;

    RAISE EXCEPTION USING ERRCODE = 'ZX001', MESSAGE = 'Rollback verification fixtures';
  EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL;
  END;

  IF has_table_privilege('anon', 'public.portal_sessions', 'SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('authenticated', 'public.portal_sessions', 'SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('anon', 'public.portal_passkeys', 'SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('authenticated', 'public.portal_passkeys', 'SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('anon', 'public.portal_webauthn_challenges', 'SELECT,INSERT,UPDATE,DELETE')
     OR has_table_privilege('authenticated', 'public.portal_webauthn_challenges', 'SELECT,INSERT,UPDATE,DELETE')
     OR has_function_privilege('anon', 'public.portal_rotate_session(text,text,text,text,text,integer)', 'EXECUTE')
     OR has_function_privilege('authenticated', 'public.portal_rotate_session(text,text,text,text,text,integer)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.portal_consume_webauthn_challenge(text,text,text)', 'EXECUTE')
     OR has_function_privilege('anon', 'public.portal_revoke_user_tickets(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Privilege isolation check failed';
  END IF;
END $$;

COMMIT;
