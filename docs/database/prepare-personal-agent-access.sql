-- Additive preparation. Does not change or delete existing users, branches or business records.
BEGIN;
CREATE TABLE public.tutor_invites (
  id text PRIMARY KEY,
  token text NOT NULL UNIQUE CHECK (token ~ '^inv_[A-Za-z0-9_-]{40,100}$'),
  branch_id text NOT NULL REFERENCES public.branches(id) ON DELETE RESTRICT,
  role text NOT NULL CHECK (role IN ('tutor','trainee')),
  expires_at timestamptz,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','used','revoked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by text NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  used_by text REFERENCES public.users(id) ON DELETE RESTRICT,
  used_at timestamptz,
  note text,
  registration_fingerprint text CHECK (registration_fingerprint ~ '^[a-f0-9]{64}$'),
  CHECK ((status = 'used') = (used_by IS NOT NULL AND used_at IS NOT NULL AND registration_fingerprint IS NOT NULL))
);
CREATE INDEX tutor_invites_branch_created ON public.tutor_invites(branch_id,created_at DESC,id);
ALTER TABLE public.tutor_invites ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.tutor_invites FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.tutor_invites TO service_role;

CREATE TABLE public.agent_access_keys (
  id uuid PRIMARY KEY,
  owner_id text NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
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
CREATE INDEX agent_access_keys_owner_created ON public.agent_access_keys(owner_id,created_at DESC,id DESC);
ALTER TABLE public.agent_access_keys ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.agent_access_keys FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.agent_access_keys TO service_role;

CREATE FUNCTION public.portal_register_from_invite(p_token text,p_user jsonb,p_fingerprint text)
RETURNS TABLE(id text,username text,full_name text,tutor_id text,role text,"branchId" text,email text,scrc_url text,teaching_rate numeric,admin_rate numeric)
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE invitation public.tutor_invites%ROWTYPE; target_id text := p_user->>'id';
BEGIN
  IF p_fingerprint IS NULL OR p_user->>'password' IS NULL OR p_fingerprint !~ '^[a-f0-9]{64}$' OR target_id IS NULL OR length(target_id) NOT BETWEEN 1 AND 200
     OR p_user->>'password' !~ '^\$2[aby]\$10\$[./A-Za-z0-9]{53}$'
     OR p_user->>'username' IS NULL OR length(p_user->>'username') NOT BETWEEN 1 AND 200 THEN
    RAISE EXCEPTION 'Invalid registration';
  END IF;
  SELECT t.* INTO invitation FROM public.tutor_invites t WHERE t.token=p_token FOR UPDATE;
  IF NOT FOUND OR invitation.role NOT IN ('tutor','trainee') OR (invitation.expires_at IS NOT NULL AND invitation.expires_at<=now()) THEN
    RAISE EXCEPTION 'Invite unavailable';
  END IF;
  IF invitation.status='used' THEN
    IF invitation.used_by IS DISTINCT FROM target_id OR invitation.registration_fingerprint IS DISTINCT FROM p_fingerprint THEN
      RAISE EXCEPTION 'Invite already used';
    END IF;
  ELSIF invitation.status='active' THEN
    INSERT INTO public.users(id,username,password,role,"branchId",tutor_id,full_name,email,scrc_url,teaching_rate,admin_rate)
      VALUES(target_id,p_user->>'username',p_user->>'password',invitation.role,invitation.branch_id,p_user->>'tutor_id',p_user->>'full_name',p_user->>'email',p_user->>'scrc_url',0,0);
    UPDATE public.tutor_invites t SET status='used',used_by=target_id,used_at=now(),registration_fingerprint=p_fingerprint WHERE t.id=invitation.id;
  ELSE RAISE EXCEPTION 'Invite unavailable';
  END IF;
  RETURN QUERY SELECT u.id,u.username,u.full_name,u.tutor_id,u.role,u."branchId",u.email,u.scrc_url,u.teaching_rate,u.admin_rate FROM public.users u WHERE u.id=target_id;
END $$;
REVOKE ALL ON FUNCTION public.portal_register_from_invite(text,jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.portal_register_from_invite(text,jsonb,text) TO service_role;

CREATE FUNCTION public.portal_delete_unused_branch(p_id text)
RETURNS SETOF public.branches LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE old_branch public.branches%ROWTYPE; reference_column record; has_reference boolean;
BEGIN
  IF p_id IN ('main','kwai-chung') THEN RAISE EXCEPTION 'Protected branch'; END IF;
  PERFORM set_config('lock_timeout','3s',true);
  SELECT b.* INTO old_branch FROM public.branches b WHERE b.id=p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  -- Prevent non-FK writers from adding history between inspection and deletion.
  FOR reference_column IN
    SELECT DISTINCT c.table_schema,c.table_name FROM information_schema.columns c
    JOIN information_schema.tables t ON t.table_schema=c.table_schema AND t.table_name=c.table_name
    WHERE c.table_schema='public' AND t.table_type='BASE TABLE' AND lower(replace(c.column_name,'_','')) IN ('branchid','frombranchid','tobranchid')
    ORDER BY c.table_schema,c.table_name
  LOOP
    EXECUTE format('LOCK TABLE %I.%I IN SHARE MODE',reference_column.table_schema,reference_column.table_name);
  END LOOP;
  -- Cover historical references that have no FK as well as ON DELETE CASCADE FKs.
  FOR reference_column IN
    SELECT c.table_schema,c.table_name,c.column_name FROM information_schema.columns c
    JOIN information_schema.tables t ON t.table_schema=c.table_schema AND t.table_name=c.table_name
    WHERE c.table_schema='public' AND t.table_type='BASE TABLE' AND lower(replace(c.column_name,'_','')) IN ('branchid','frombranchid','tobranchid')
  LOOP
    EXECUTE format('SELECT EXISTS(SELECT 1 FROM %I.%I WHERE %I::text=$1)',reference_column.table_schema,reference_column.table_name,reference_column.column_name) INTO has_reference USING p_id;
    IF has_reference THEN RAISE EXCEPTION 'Branch contains records'; END IF;
  END LOOP;
  DELETE FROM public.branches b WHERE b.id=p_id;
  RETURN NEXT old_branch;
END $$;
REVOKE ALL ON FUNCTION public.portal_delete_unused_branch(text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.portal_delete_unused_branch(text) TO service_role;

-- Test fixtures live only in a subtransaction which is always rolled back.
DO $$
DECLARE prefix text := 'auth-verify-'||gen_random_uuid()::text;
  b text; creator text; target text; tok text; n integer; fp text := repeat('a',64); payload jsonb;
BEGIN
 b:=prefix||'-branch';creator:=prefix||'-creator';target:=prefix||'-tutor';tok:='inv_'||replace(prefix,'-','')||repeat('x',32);
 BEGIN
  INSERT INTO public.branches(id,name,type) VALUES(b,'Migration verification fixture','branch');
  INSERT INTO public.users(id,username,password,role,"branchId") VALUES(creator,creator,'test-only-not-persisted','master',b);
  INSERT INTO public.tutor_invites(id,token,branch_id,role,created_by,expires_at) VALUES(prefix,tok,b,'tutor',creator,now()+interval '1 hour');
  payload:=jsonb_build_object('id',target,'username',target,'password','$2b$10$'||repeat('x',53),'full_name','Nonpersistent verification');
  SELECT count(*) INTO n FROM public.portal_register_from_invite(tok,payload,fp);
  IF n<>1 OR NOT EXISTS(SELECT 1 FROM public.users WHERE id=target AND role='tutor' AND "branchId"=b) THEN RAISE EXCEPTION 'Registration verification failed'; END IF;
  SELECT count(*) INTO n FROM public.portal_register_from_invite(tok,payload,fp);
  IF n<>1 THEN RAISE EXCEPTION 'Registration retry verification failed'; END IF;
  BEGIN
   PERFORM public.portal_register_from_invite(tok,payload,repeat('b',64));
   RAISE EXCEPTION USING ERRCODE='ZX002',MESSAGE='Conflicting registration accepted';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN NULL;
  END;
  BEGIN
   PERFORM public.portal_delete_unused_branch(b);
   RAISE EXCEPTION USING ERRCODE='ZX002',MESSAGE='Referenced branch deletion accepted';
  EXCEPTION WHEN SQLSTATE 'P0001' THEN NULL;
  END;
  RAISE EXCEPTION USING ERRCODE='ZX001',MESSAGE='Rollback verification fixtures';
 EXCEPTION WHEN SQLSTATE 'ZX001' THEN NULL;
 END;
 IF EXISTS(SELECT 1 FROM public.users WHERE id IN(creator,target)) OR EXISTS(SELECT 1 FROM public.branches WHERE id=b)
    OR EXISTS(SELECT 1 FROM public.tutor_invites WHERE id=prefix) THEN RAISE EXCEPTION 'Verification fixture cleanup failed'; END IF;
 IF has_function_privilege('anon','public.portal_register_from_invite(text,jsonb,text)','EXECUTE')
    OR has_function_privilege('authenticated','public.portal_register_from_invite(text,jsonb,text)','EXECUTE')
    OR has_function_privilege('anon','public.portal_delete_unused_branch(text)','EXECUTE')
    OR has_any_column_privilege('anon','public.tutor_invites','SELECT,INSERT,UPDATE')
    OR has_any_column_privilege('anon','public.agent_access_keys','SELECT,INSERT,UPDATE') THEN RAISE EXCEPTION 'Private access verification failed'; END IF;
END $$;
COMMIT;
