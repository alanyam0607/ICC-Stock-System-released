DO $$
DECLARE t record;
BEGIN
 FOR t IN SELECT name FROM portal_guard.previous_access LOOP
  IF NOT EXISTS(SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename=t.name AND permissive='PERMISSIVE' AND cmd IN ('SELECT','ALL'))
    OR has_table_privilege('anon',format('public.%I',t.name),'TRUNCATE,TRIGGER')
    OR has_table_privilege('authenticated',format('public.%I',t.name),'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER')
    OR NOT has_table_privilege('service_role',format('public.%I',t.name),'SELECT')
    THEN RAISE EXCEPTION 'Unexpected policy or ACL on %', t.name;
  END IF;
 END LOOP;
END $$;
NOTIFY pgrst, 'reload schema';
COMMIT;
