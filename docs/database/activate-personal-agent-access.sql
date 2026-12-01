-- Run only AFTER the compatible Portal server + browser are deployed and login is verified.
-- Lock identity tables briefly; copy rows before changing ONLY their access controls.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';
LOCK TABLE public.users, public.branches IN SHARE MODE;
CREATE SCHEMA icc_auth_backup_20261201;
REVOKE ALL ON SCHEMA icc_auth_backup_20261201 FROM PUBLIC,anon,authenticated,service_role;
CREATE TABLE icc_auth_backup_20261201.users AS TABLE public.users;
CREATE TABLE icc_auth_backup_20261201.branches AS TABLE public.branches;
CREATE TABLE icc_auth_backup_20261201.access_snapshot AS
SELECT c.oid::regclass::text AS object_name,c.relacl,c.relrowsecurity,c.relforcerowsecurity
FROM pg_class c WHERE c.oid IN ('public.users'::regclass,'public.branches'::regclass);
REVOKE ALL ON ALL TABLES IN SCHEMA icc_auth_backup_20261201 FROM PUBLIC,anon,authenticated,service_role;
ALTER TABLE icc_auth_backup_20261201.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE icc_auth_backup_20261201.branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE icc_auth_backup_20261201.access_snapshot ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.users FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.users TO service_role;
ALTER TABLE public.branches ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.branches FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.branches TO anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.branches TO service_role;
CREATE POLICY portal_branch_directory_read ON public.branches FOR SELECT TO anon,authenticated USING(true);
DO $$ BEGIN
 IF EXISTS ((SELECT to_jsonb(u) FROM public.users u EXCEPT ALL SELECT to_jsonb(u) FROM icc_auth_backup_20261201.users u)
 UNION ALL (SELECT to_jsonb(u) FROM icc_auth_backup_20261201.users u EXCEPT ALL SELECT to_jsonb(u) FROM public.users u))
 OR EXISTS ((SELECT to_jsonb(b) FROM public.branches b EXCEPT ALL SELECT to_jsonb(b) FROM icc_auth_backup_20261201.branches b)
 UNION ALL (SELECT to_jsonb(b) FROM icc_auth_backup_20261201.branches b EXCEPT ALL SELECT to_jsonb(b) FROM public.branches b))
 THEN RAISE EXCEPTION 'Identity data changed during permissions migration'; END IF;
END $$;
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
    OR pg_catalog.has_any_column_privilege('anon', 'public.tutor_invites', 'SELECT,INSERT,UPDATE')
    OR pg_catalog.has_table_privilege('anon', 'public.tutor_invites', 'DELETE,TRUNCATE')
    OR pg_catalog.has_any_column_privilege('authenticated', 'public.tutor_invites', 'SELECT,INSERT,UPDATE')
    OR pg_catalog.has_table_privilege('authenticated', 'public.tutor_invites', 'DELETE,TRUNCATE')
    OR pg_catalog.has_any_column_privilege('anon', 'public.agent_access_keys', 'SELECT,INSERT,UPDATE')
    OR pg_catalog.has_table_privilege('anon', 'public.agent_access_keys', 'DELETE,TRUNCATE')
    OR pg_catalog.has_any_column_privilege('authenticated', 'public.agent_access_keys', 'SELECT,INSERT,UPDATE')
    OR pg_catalog.has_table_privilege('authenticated', 'public.agent_access_keys', 'DELETE,TRUNCATE')
  );
$$;
REVOKE ALL ON FUNCTION public.agent_identity_is_protected() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agent_identity_is_protected() TO service_role;
DO $$ BEGIN IF public.agent_identity_is_protected() IS NOT TRUE THEN RAISE EXCEPTION 'Identity protection failed; rolling back activation'; END IF; END $$;
COMMIT;
-- Rollback strategy: deploy the last COMPATIBLE server-auth version; keep protected grants.
-- Never restore the entire DB over fresh attendance/stock/payroll data for a code rollback.
