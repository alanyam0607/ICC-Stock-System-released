-- Incremental upgrade after master-agent-review.sql. The existing review RPC,
-- its version algorithm, grants, initial approvals and audit history are untouched.
-- New payment/credential actions are HQ-Master-only and never ship/distribute stock.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';

CREATE TABLE public.agent_application_action_events (
  key_id uuid NOT NULL,
  idempotency_hash text NOT NULL CHECK (idempotency_hash ~ '^[a-f0-9]{64}$'),
  owner_id text NOT NULL,
  record_id text NOT NULL,
  branch_id text NOT NULL,
  destination_branch_id text NOT NULL,
  version text NOT NULL CHECK (version ~ '^[a-f0-9]{64}$'),
  action text NOT NULL CHECK (action IN ('confirm_payment','fill_credentials')),
  decision_hash text NOT NULL CHECK (decision_hash ~ '^[a-f0-9]{64}$'),
  patch_hash text NOT NULL CHECK (patch_hash ~ '^[a-f0-9]{64}$'),
  previous_status text NOT NULL,
  result_status text NOT NULL,
  decided_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (key_id,idempotency_hash),
  UNIQUE (record_id,version)
);
ALTER TABLE public.agent_application_action_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.agent_application_action_events FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON public.agent_application_action_events TO service_role;
COMMENT ON TABLE public.agent_application_action_events IS
  'Immutable decision receipts. No usernames, passwords, raw patches or raw idempotency keys are stored here.';

-- A NULL version is the existing read operation plus fresh HQ metadata.
-- A non-NULL version with NULL patch is RECONCILE ONLY: it cannot update data.
-- The service gateway authenticates the bearer/password fingerprint and hashes
-- the full client decision. This function independently rechecks live account,
-- key, expiry, revocation, baseline home/owner and both resource scope grants.
CREATE FUNCTION public.agent_master_application_action(
  p_key uuid,p_owner text,p_query jsonb,p_version text DEFAULT NULL,
  p_hash text DEFAULT NULL,p_action text DEFAULT NULL,p_patch jsonb DEFAULT NULL,
  p_idempotency_key text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = '' SET timezone = 'UTC' SET lock_timeout = '3s' SET statement_timeout = '12s'
AS $$
DECLARE
  owner_branch text;
  owner_branch_type text;
  grants jsonb;
  scopes text[];
  required_scope text;
  target text := p_query->>'recordId';
  school text := p_query->>'branchId';
  result jsonb;
  before_row jsonb;
  expected_row jsonb;
  stored_row jsonb;
  new_items jsonb;
  new_status text;
  receipt public.agent_application_action_events%ROWTYPE;
  replay boolean := false;
  key_hash text;
  supplied_patch_hash text;
  entry jsonb;
  original_item jsonb;
  patched_item jsonb;
  item_index integer;
  seen_indexes integer[] := ARRAY[]::integer[];
  credential_field text;
  supplied_value text;
  existing_value text;
  changed integer;
  -- Match JavaScript String.trim whitespace, so a secret is never silently trimmed.
  trim_chars text := E' \t\n\r\f' || chr(11) || U&'\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
BEGIN
  IF jsonb_typeof(p_query) IS DISTINCT FROM 'object' OR octet_length(p_query::text)>4096
    OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_query) AS k
      WHERE k NOT IN ('recordId','branchId','status','type','limit','offset')) THEN
    RETURN jsonb_build_object('error','invalid');
  END IF;
  SELECT u."branchId",b.type,k.grant_snapshot,k.scopes
    INTO owner_branch,owner_branch_type,grants,scopes
    FROM public.agent_access_keys k JOIN public.users u ON u.id=k.owner_id
    JOIN public.branches b ON b.id=u."branchId"
    WHERE k.id=p_key AND k.owner_id=p_owner AND k.revoked_at IS NULL
      AND k.expires_at>clock_timestamp() AND u.role='master'
      AND (k.grant_snapshot->'branchIds') ? u."branchId"
      AND (k.grant_snapshot->'userIds') ? p_owner
    FOR SHARE OF u,k,b;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','forbidden'); END IF;
  FOREACH required_scope IN ARRAY (CASE WHEN p_version IS NULL
    THEN ARRAY['applications-review:read']
    ELSE ARRAY['applications-review:read','applications-review:write'] END) LOOP
    IF (required_scope=ANY(scopes)
      AND grants->'scopeGrants'->required_scope->'branchIds'='["*"]'::jsonb
      AND grants->'scopeGrants'->required_scope->'userIds'='["*"]'::jsonb) IS NOT TRUE THEN
      RETURN jsonb_build_object('error','forbidden');
    END IF;
  END LOOP;
  IF p_version IS NULL THEN
    IF p_hash IS NOT NULL OR p_action IS NOT NULL OR p_patch IS NOT NULL OR p_idempotency_key IS NOT NULL THEN
      RETURN jsonb_build_object('error','invalid');
    END IF;
    result := public.agent_master_review(p_key,p_owner,'applications',p_query);
    IF result ? 'error' THEN RETURN result; END IF;
    RETURN result || jsonb_build_object('isHeadOfficeMaster',owner_branch_type='main','reviewerBranchId',owner_branch);
  END IF;

  IF owner_branch_type IS DISTINCT FROM 'main' THEN RETURN jsonb_build_object('error','forbidden'); END IF;
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(p_query) AS k WHERE k NOT IN ('recordId','branchId'))
    OR jsonb_typeof(p_query->'recordId') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_query->'branchId') IS DISTINCT FROM 'string'
    OR length(target) NOT BETWEEN 1 AND 200 OR target<>btrim(target,trim_chars) OR target='*' OR target~'[[:cntrl:]]'
    OR length(school) NOT BETWEEN 1 AND 200 OR school<>btrim(school,trim_chars) OR school='*' OR school~'[[:cntrl:]]'
    OR p_version !~ '^[a-f0-9]{64}$' OR p_hash IS NULL OR p_hash !~ '^[a-f0-9]{64}$'
    OR p_action IS NULL OR p_action NOT IN ('confirm_payment','fill_credentials')
    OR p_idempotency_key IS NULL OR p_idempotency_key !~ '^[A-Za-z0-9_-]{16,128}$' THEN
    RETURN jsonb_build_object('error','invalid');
  END IF;
  IF p_patch IS NOT NULL AND (jsonb_typeof(p_patch) IS DISTINCT FROM 'object' OR octet_length(p_patch::text)>65536) THEN
    RETURN jsonb_build_object('error','invalid');
  END IF;
  key_hash := encode(sha256(convert_to(p_idempotency_key,'UTF8')),'hex');
  IF p_patch IS NOT NULL THEN
    -- The raw random request key is not persisted. Salt the patch digest with it
    -- so the audit table does not contain an unsalted credential-verification hash.
    supplied_patch_hash := encode(sha256(convert_to(jsonb_build_array(p_idempotency_key,p_patch)::text,'UTF8')),'hex');
    -- Serialize key reuse, including two different target records. No retry/write
    -- occurs when a competing request still owns the intent lock.
    IF NOT pg_try_advisory_xact_lock(hashtextextended(
      jsonb_build_array('agent-application-action',p_key,key_hash)::text,0)) THEN
      RETURN jsonb_build_object('error','busy');
    END IF;
  END IF;
  SELECT * INTO receipt FROM public.agent_application_action_events
    WHERE key_id=p_key AND idempotency_hash=key_hash;
  IF FOUND THEN
    IF receipt.owner_id IS DISTINCT FROM p_owner OR receipt.record_id IS DISTINCT FROM target
      OR receipt.branch_id IS DISTINCT FROM school OR receipt.destination_branch_id IS DISTINCT FROM owner_branch
      OR receipt.version IS DISTINCT FROM p_version OR receipt.action IS DISTINCT FROM p_action
      OR receipt.decision_hash IS DISTINCT FROM p_hash
      OR (p_patch IS NOT NULL AND receipt.patch_hash IS DISTINCT FROM supplied_patch_hash) THEN
      RETURN jsonb_build_object('error','conflict');
    END IF;
    replay := true;
  ELSIF p_patch IS NULL THEN
    RETURN jsonb_build_object('error','missing');
  END IF;

  IF NOT replay THEN
    SELECT to_jsonb(a) INTO before_row FROM public.applications a
      WHERE a.id=target AND a."fromBranchId"=school FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','conflict'); END IF;
    IF before_row->>'toBranchId' IS DISTINCT FROM owner_branch THEN
      RETURN jsonb_build_object('error','forbidden');
    END IF;
    PERFORM 1 FROM public.branches b WHERE b.id=school FOR SHARE;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','conflict'); END IF;
    -- A duplicate version cannot be submitted under a different idempotency key,
    -- even if credential writes leave the application status unchanged.
    IF EXISTS(SELECT 1 FROM public.agent_application_action_events e WHERE e.record_id=target AND e.version=p_version) THEN
      RETURN jsonb_build_object('error','conflict');
    END IF;
    result := public.agent_master_review(p_key,p_owner,'applications',p_query);
    IF result ? 'error' THEN RETURN result; END IF;
    IF jsonb_typeof(result->'rows') IS DISTINCT FROM 'array' OR jsonb_array_length(result->'rows')<>1
      OR result->'rows'->0->>'version' IS DISTINCT FROM p_version
      OR result->'rows'->0->'record' IS DISTINCT FROM before_row
      OR result->'rows'->0->>'branchName' IS NULL THEN
      RETURN jsonb_build_object('error','conflict');
    END IF;
    IF before_row->>'type' NOT IN ('Material','Part','Account','Certificate','Exam','TQUK')
      OR jsonb_typeof(before_row->'items') IS DISTINCT FROM 'array' THEN
      RETURN jsonb_build_object('error','invalid');
    END IF;
    IF jsonb_array_length(before_row->'items')=0
      OR EXISTS(SELECT 1 FROM jsonb_array_elements(before_row->'items') i WHERE jsonb_typeof(i) IS DISTINCT FROM 'object') THEN
      RETURN jsonb_build_object('error','invalid');
    END IF;
    new_items := before_row->'items';
    IF p_action='confirm_payment' THEN
      new_status := CASE WHEN before_row->>'type'='TQUK' THEN 'Confirmed' ELSE 'Partially Confirmed' END;
      IF before_row->>'status' IS DISTINCT FROM 'Pending Payment'
        OR p_patch IS DISTINCT FROM jsonb_build_object('status',new_status) THEN
        RETURN jsonb_build_object('error','invalid');
      END IF;
    ELSE
      new_status := 'Partially Confirmed';
      IF before_row->>'type' IS DISTINCT FROM 'Account' OR before_row->>'status' IS DISTINCT FROM new_status
        OR p_patch->>'status' IS DISTINCT FROM new_status
        OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_patch) k WHERE k NOT IN ('status','items'))
        OR jsonb_typeof(p_patch->'items') IS DISTINCT FROM 'array' THEN
        RETURN jsonb_build_object('error','invalid');
      END IF;
      IF jsonb_array_length(p_patch->'items') NOT BETWEEN 1 AND 100 THEN
        RETURN jsonb_build_object('error','invalid');
      END IF;
      FOR entry IN SELECT value FROM jsonb_array_elements(p_patch->'items') LOOP
        IF jsonb_typeof(entry) IS DISTINCT FROM 'object' THEN RETURN jsonb_build_object('error','invalid'); END IF;
        IF EXISTS(SELECT 1 FROM jsonb_object_keys(entry) k WHERE k NOT IN ('index','accountUser','accountPass'))
          OR jsonb_typeof(entry->'index') IS DISTINCT FROM 'number' OR entry->>'index' !~ '^(0|[1-9][0-9]{0,8})$'
          OR NOT (entry ? 'accountUser' OR entry ? 'accountPass') THEN
          RETURN jsonb_build_object('error','invalid');
        END IF;
        item_index := (entry->>'index')::integer;
        IF item_index>=jsonb_array_length(new_items) OR item_index=ANY(seen_indexes) THEN
          RETURN jsonb_build_object('error','invalid');
        END IF;
        seen_indexes := array_append(seen_indexes,item_index);
        original_item := new_items->item_index;
        patched_item := original_item;
        FOREACH credential_field IN ARRAY ARRAY['accountUser','accountPass'] LOOP
          IF original_item ? credential_field AND jsonb_typeof(original_item->credential_field) NOT IN ('null','string') THEN
            RETURN jsonb_build_object('error','invalid');
          END IF;
          existing_value := original_item->>credential_field;
          IF entry ? credential_field THEN
            supplied_value := entry->>credential_field;
            IF jsonb_typeof(entry->credential_field) IS DISTINCT FROM 'string'
              OR length(supplied_value) NOT BETWEEN 1 AND 200
              OR supplied_value<>btrim(supplied_value,trim_chars) OR supplied_value~'[[:cntrl:]]' THEN
              RETURN jsonb_build_object('error','invalid');
            END IF;
            -- Reject any supplied value for an occupied field without comparing
            -- secrets. Even an equal value is not a permitted credential probe.
            IF nullif(btrim(existing_value,trim_chars),'') IS NOT NULL THEN
              RETURN jsonb_build_object('error','conflict');
            END IF;
            patched_item := patched_item || jsonb_build_object(credential_field,supplied_value);
          END IF;
          IF nullif(btrim(patched_item->>credential_field,trim_chars),'') IS NULL THEN
            RETURN jsonb_build_object('error','invalid');
          END IF;
        END LOOP;
        new_items := jsonb_set(new_items,ARRAY[item_index::text],patched_item,false);
      END LOOP;
    END IF;
    expected_row := before_row || jsonb_build_object('status',new_status,'items',new_items);
    UPDATE public.applications SET status=new_status,items=new_items WHERE id=target AND "fromBranchId"=school;
    GET DIAGNOSTICS changed=ROW_COUNT;
    IF changed<>1 THEN RAISE EXCEPTION 'Application action was not confirmed'; END IF;
    SELECT to_jsonb(a) INTO stored_row FROM public.applications a WHERE a.id=target;
    IF stored_row IS DISTINCT FROM expected_row THEN RAISE EXCEPTION 'Application action differed from the protected snapshot'; END IF;
    INSERT INTO public.agent_application_action_events(key_id,idempotency_hash,owner_id,record_id,branch_id,
      destination_branch_id,version,action,decision_hash,patch_hash,previous_status,result_status)
      VALUES(p_key,key_hash,p_owner,target,school,owner_branch,p_version,p_action,p_hash,supplied_patch_hash,
        before_row->>'status',new_status) RETURNING * INTO receipt;
    IF NOT FOUND THEN RAISE EXCEPTION 'Application action receipt was not confirmed'; END IF;
  END IF;
  RETURN jsonb_build_object('confirmed',true,'replayed',replay,'recordId',receipt.record_id,
    'branchId',receipt.branch_id,'action',receipt.action,'status',receipt.result_status,
    'decidedAt',receipt.decided_at,'version',receipt.version,'hash',receipt.decision_hash,
    'idempotencyKey',p_idempotency_key);
END;
$$;
REVOKE ALL ON FUNCTION public.agent_master_application_action(uuid,text,jsonb,text,text,text,jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.agent_master_application_action(uuid,text,jsonb,text,text,text,jsonb,text) TO service_role;
COMMIT;
