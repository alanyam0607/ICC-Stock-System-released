-- Assembly order: boundary, shared, staff, operations, verify. One transaction.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';
CREATE SCHEMA portal_guard;
REVOKE ALL ON SCHEMA portal_guard FROM PUBLIC,anon,authenticated,service_role;
GRANT USAGE ON SCHEMA portal_guard TO anon,service_role;
CREATE TABLE portal_guard.tickets(
  digest bytea PRIMARY KEY, owner_id text NOT NULL, revision text NOT NULL, expires timestamptz NOT NULL
);
CREATE INDEX ON portal_guard.tickets(expires);
ALTER TABLE portal_guard.tickets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON portal_guard.tickets FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,DELETE ON portal_guard.tickets TO service_role;

-- Only a backend that verified a signed Portal session can mint an internal ticket.
-- Match the verified account snapshot. Never accept a branch or role from the browser.
CREATE FUNCTION public.portal_issue_ticket(p_id text,p_role text,p_branch text,p_password_digest text,p_expires timestamptz)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE rev text; raw text;
BEGIN
  SELECT u.xmin::text INTO rev FROM public.users u JOIN public.branches b ON b.id=u."branchId"
    WHERE u.id=p_id AND u.role=p_role AND u."branchId"=p_branch
      AND u.role IN ('master','admin','tutor','trainee','terminal')
      AND encode(sha256(convert_to(u.password,'UTF8')),'hex')=p_password_digest;
  IF rev IS NULL OR p_expires IS NULL OR p_expires<=clock_timestamp() THEN
    RAISE insufficient_privilege USING MESSAGE='Portal session required';
  END IF;
  raw := replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
  DELETE FROM portal_guard.tickets WHERE expires < statement_timestamp();
  INSERT INTO portal_guard.tickets VALUES(sha256(convert_to(raw,'UTF8')),p_id,rev,least(p_expires,clock_timestamp()+interval '60 seconds'));
  RETURN raw;
END $$;
REVOKE ALL ON FUNCTION public.portal_issue_ticket(text,text,text,text,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.portal_issue_ticket(text,text,text,text,timestamptz) TO service_role;

CREATE FUNCTION portal_guard.actor() RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $$
DECLARE raw text; verified jsonb;
BEGIN
  raw := nullif(current_setting('request.headers',true),'')::jsonb ->> 'x-icc-ticket';
  IF raw IS NOT NULL AND raw ~ '^[a-f0-9]{64}$' THEN
    SELECT jsonb_build_object('id',u.id,'branchId',u."branchId",'username',u.username,'role',u.role)
      INTO verified FROM portal_guard.tickets t JOIN public.users u ON u.id=t.owner_id
      JOIN public.branches b ON b.id=u."branchId"
      WHERE t.digest=sha256(convert_to(raw,'UTF8')) AND t.expires>statement_timestamp()
        AND u.xmin::text=t.revision AND u.role IN ('master','admin','tutor','trainee','terminal');
  END IF;
  IF verified IS NULL THEN RAISE insufficient_privilege USING MESSAGE='Portal session required'; END IF;
  RETURN verified;
END $$;
REVOKE ALL ON FUNCTION portal_guard.actor() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION portal_guard.actor() TO anon;

-- Preserve original policy definitions and table ACLs for operator-reviewed recovery.
CREATE TABLE portal_guard.previous_access AS
SELECT c.relname::text AS name,c.relrowsecurity AS rls,c.relacl AS acl,
  (SELECT jsonb_agg(to_jsonb(p)) FROM pg_catalog.pg_policies p WHERE p.schemaname='public' AND p.tablename=c.relname) AS policies
FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND c.relkind='r'
AND c.relname IN ('announcements','applications','attendance_logs','competition_registrations','competitions','demo_asset_logs','demo_assets','distribution_records','expense_claims','inventory_items','school_course_sessions','school_courses','stock_movements','stocks','stocktake_records','teaching_resources','tquk_exam_dates','tutor_shifts','tutor_training_modules','tutor_training_questions','tutor_training_submissions');
ALTER TABLE portal_guard.previous_access ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON portal_guard.previous_access FROM PUBLIC,anon,authenticated,service_role;
DO $$
DECLARE t record; p jsonb;
BEGIN
  IF (SELECT count(*) FROM portal_guard.previous_access)<>21 THEN RAISE EXCEPTION 'Business schema mismatch'; END IF;
  FOR t IN SELECT * FROM portal_guard.previous_access ORDER BY name LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY',t.name);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC,anon,authenticated',t.name);
    FOR p IN SELECT value FROM jsonb_array_elements(t.policies) LOOP
      EXECUTE format('DROP POLICY %I ON public.%I',p->>'policyname',t.name);
    END LOOP;
    EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON public.%I TO anon',t.name);
    -- Independent restrictive policy prevents a future permissive policy from
    -- accidentally reopening direct anonymous access.
    EXECUTE format('CREATE POLICY portal_ticket ON public.%I AS RESTRICTIVE FOR ALL TO anon,authenticated USING ((SELECT portal_guard.actor()) IS NOT NULL) WITH CHECK ((SELECT portal_guard.actor()) IS NOT NULL)',t.name);
  END LOOP;
END $$;
