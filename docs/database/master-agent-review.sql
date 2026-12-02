-- Existing keys are untouched. All review entry points require a new personal Master grant.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';

CREATE TABLE public.agent_review_events (
  kind text NOT NULL,
  record_id text NOT NULL,
  version text NOT NULL,
  branch_id text NOT NULL,
  key_id uuid NOT NULL,
  owner_id text NOT NULL,
  action text NOT NULL,
  decision_hash text NOT NULL,
  previous_status text NOT NULL,
  result_status text NOT NULL,
  decided_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, record_id, version)
);
ALTER TABLE public.agent_review_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.agent_review_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON public.agent_review_events TO service_role;

-- The gateway authenticates the bearer. Recheck the persistent grant and lock the owner
-- and key until commit, so demotion/revocation and a decision cannot interleave.
CREATE FUNCTION public.agent_master_review(
  p_key uuid, p_owner text, p_kind text, p_query jsonb,
  p_version text DEFAULT NULL, p_hash text DEFAULT NULL,
  p_action text DEFAULT NULL, p_patch jsonb DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' SET timezone = 'UTC' SET lock_timeout = '3s'
AS $$
DECLARE
  owner_name text;
  owner_login text;
  grants jsonb;
  scopes text[];
  required_scope text;
  operation text;
  target text := p_query->>'recordId';
  school text := p_query->>'branchId';
  wanted_status text := p_query->>'status';
  wanted_type text := p_query->>'type';
  result jsonb;
  old_record jsonb;
  new_items jsonb;
  new_status text;
  changed integer;
  event public.agent_review_events%ROWTYPE;
  replay boolean := false;
  stamp text := to_char(now(), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
BEGIN
  IF p_kind IS NULL OR p_kind NOT IN ('applications','expenses','shifts') THEN
    RETURN jsonb_build_object('error','invalid');
  END IF;
  SELECT coalesce(nullif(u.full_name,''),u.username),u.username,k.grant_snapshot,k.scopes
    INTO owner_name,owner_login,grants,scopes
    FROM public.agent_access_keys k JOIN public.users u ON u.id = k.owner_id
   WHERE k.id=p_key AND k.owner_id=p_owner AND k.revoked_at IS NULL AND k.expires_at>clock_timestamp()
     AND u.role='master' AND (k.grant_snapshot->'branchIds') ? u."branchId"
     AND (k.grant_snapshot->'userIds') ? p_owner
   FOR SHARE OF u,k;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','forbidden'); END IF;
  FOREACH operation IN ARRAY CASE WHEN p_version IS NULL THEN ARRAY['read'] ELSE ARRAY['read','write'] END LOOP
    required_scope := p_kind || '-review:' || operation;
    IF (required_scope = ANY(scopes) AND grants->'scopeGrants'->required_scope->'branchIds' = '["*"]'::jsonb
        AND grants->'scopeGrants'->required_scope->'userIds' = '["*"]'::jsonb) IS NOT TRUE THEN
      RETURN jsonb_build_object('error','forbidden');
    END IF;
  END LOOP;

  IF p_version IS NOT NULL THEN
    IF target IS NULL OR school IS NULL OR p_action IS NULL OR p_hash IS NULL OR p_hash !~ '^[a-f0-9]{64}$' THEN
      RETURN jsonb_build_object('error','invalid');
    END IF;
    CASE p_kind
      WHEN 'applications' THEN PERFORM 1 FROM public.applications WHERE id=target AND "fromBranchId"=school FOR UPDATE;
      WHEN 'expenses' THEN PERFORM 1 FROM public.expense_claims WHERE id=target AND branch_id=school FOR UPDATE;
      WHEN 'shifts' THEN PERFORM 1 FROM public.tutor_shifts WHERE id=target AND branch_id=school FOR UPDATE;
    END CASE;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','conflict'); END IF;
    SELECT * INTO event FROM public.agent_review_events WHERE kind=p_kind AND record_id=target AND version=p_version;
    IF FOUND THEN
      IF event.key_id<>p_key OR event.owner_id<>p_owner OR event.branch_id<>school
          OR event.action<>p_action OR event.decision_hash<>p_hash THEN
        RETURN jsonb_build_object('error','conflict');
      END IF;
      replay := true;
    END IF;
  END IF;

  IF NOT replay THEN
    WITH candidates AS (
      SELECT a.id, a."fromBranchId" AS branch_id, a.xmin::text AS revision, to_jsonb(a) AS payload
        FROM public.applications a WHERE p_kind='applications'
          AND (target IS NULL OR a.id=target) AND (school IS NULL OR a."fromBranchId"=school)
          AND (wanted_type IS NULL OR a.type=wanted_type)
          AND a.type IN ('Material','Part','Account','Certificate','Exam','TQUK')
          AND (a.status=wanted_status OR wanted_status='all' OR
               (wanted_status IS NULL AND (target IS NOT NULL OR a.status='Pending' OR
                (a.type='TQUK' AND a.status='Partially Confirmed'))))
      UNION ALL
      SELECT e.id,e.branch_id,e.xmin::text,to_jsonb(e)-ARRAY['payment_account_info','payme_qr_url','master_payment_proof_url']
        FROM public.expense_claims e WHERE p_kind='expenses'
          AND (target IS NULL OR e.id=target) AND (school IS NULL OR e.branch_id=school)
          AND (e.status=coalesce(wanted_status,'pending') OR wanted_status='all' OR (wanted_status IS NULL AND target IS NOT NULL))
      UNION ALL
      SELECT s.id,s.branch_id,s.xmin::text,to_jsonb(s)
        FROM public.tutor_shifts s WHERE p_kind='shifts'
          AND (target IS NULL OR s.id=target) AND (school IS NULL OR s.branch_id=school)
          AND (s.status=coalesce(wanted_status,'pending') OR wanted_status='all' OR (wanted_status IS NULL AND target IS NOT NULL))
      ORDER BY id LIMIT least(101,greatest(1,coalesce((p_query->>'limit')::int,26)))
        OFFSET least(10000,greatest(0,coalesce((p_query->>'offset')::int,0)))
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object('record',c.payload,'branchName',b.name,'itemNames',names.catalog,
      'version',encode(sha256(convert_to(jsonb_build_array(p_kind,c.revision,c.payload,b.name,names.catalog)::text,'UTF8')),'hex'))
      ORDER BY c.id),'[]'::jsonb)
      INTO result FROM candidates c LEFT JOIN public.branches b ON b.id=c.branch_id
      LEFT JOIN LATERAL (
        SELECT jsonb_object_agg(i.id,i.name) AS catalog
          FROM jsonb_array_elements(CASE WHEN jsonb_typeof(c.payload->'items')='array'
            THEN c.payload->'items' ELSE '[]'::jsonb END) AS entry
          JOIN public.inventory_items i ON i.id=entry->>'itemId'
      ) names ON true;
    IF p_version IS NULL THEN
      RETURN jsonb_build_object('rows',result,'reviewer',owner_name,'asOf',stamp);
    END IF;
    IF p_patch IS NULL OR jsonb_array_length(result)<>1 OR result->0->>'version' IS DISTINCT FROM p_version
        OR result->0->>'branchName' IS NULL THEN
      RETURN jsonb_build_object('error','conflict');
    END IF;
    old_record := result->0->'record';
    new_status := p_patch->>'status';
    IF p_kind='applications' THEN
      IF ((old_record->>'type'<>'TQUK' AND old_record->>'status'='Pending' AND p_action='approve' AND new_status='Pending Payment')
         OR (old_record->>'type'='TQUK' AND old_record->>'status'='Pending' AND p_action='complete_registration' AND new_status='Completed')
         OR (old_record->>'type'='TQUK' AND old_record->>'status'='Partially Confirmed' AND p_action='confirm_exam_order' AND new_status='Pending Payment')) IS NOT TRUE THEN
        RETURN jsonb_build_object('error','invalid');
      END IF;
      new_items := old_record->'items';
      IF p_action='approve' THEN
        SELECT jsonb_agg(item || jsonb_build_object('confirmedQty',item->'requestedQty') ORDER BY n)
          INTO new_items FROM jsonb_array_elements(new_items) WITH ORDINALITY AS t(item,n);
      ELSIF p_action='complete_registration' THEN
        IF jsonb_array_length(p_patch->'items') IS DISTINCT FROM jsonb_array_length(new_items) THEN
          RETURN jsonb_build_object('error','invalid');
        END IF;
        SELECT jsonb_agg(item || jsonb_build_object('expectedCompletionDate',p_patch->'items'->(n::int-1)->'expectedCompletionDate',
                         'courseNumber',p_patch->'items'->(n::int-1)->'courseNumber') ORDER BY n)
          INTO new_items FROM jsonb_array_elements(new_items) WITH ORDINALITY AS t(item,n);
      END IF;
      UPDATE public.applications SET status=new_status, items=new_items,
        "referenceId"=coalesce(p_patch->>'referenceId',"referenceId"),
        reference_id=coalesce(p_patch->>'referenceId',reference_id)
        WHERE id=target AND "fromBranchId"=school;
    ELSIF p_kind='expenses' THEN
      IF (old_record->>'status'='pending' AND ((p_action='approve' AND new_status='approved')
          OR (p_action='reject' AND new_status='rejected'))) IS NOT TRUE THEN RETURN jsonb_build_object('error','invalid'); END IF;
      IF p_action='approve' THEN
        PERFORM 1 FROM public.users WHERE id=old_record->>'applicant_id' FOR SHARE;
        IF NOT FOUND THEN RETURN jsonb_build_object('error','conflict'); END IF;
      END IF;
      UPDATE public.expense_claims SET status=new_status, reject_reason=p_patch->>'reject_reason',
        reviewed_by=owner_name,reviewed_at=stamp,updated_at=stamp WHERE id=target AND branch_id=school;
    ELSE
      IF (old_record->>'status'='pending' AND ((p_action='approve' AND new_status='approved')
          OR (p_action='reject' AND new_status='declined'))) IS NOT TRUE THEN RETURN jsonb_build_object('error','invalid'); END IF;
      IF p_action='approve' THEN
        -- Serialize competing Agent approvals for the same tutor and day.
        PERFORM pg_advisory_xact_lock(hashtextextended(
          jsonb_build_array('agent-shift',old_record->>'tutor_id',old_record->>'shift_date')::text,0));
        IF EXISTS (
          SELECT 1 FROM public.tutor_shifts s
          WHERE s.tutor_id=old_record->>'tutor_id' AND s.shift_date=(old_record->>'shift_date')::date
            AND s.id<>target AND s.status='approved'
            AND left(coalesce(nullif(s.approved_start_time,''),s.available_start_time),5)<p_patch->>'approved_end_time'
            AND left(coalesce(nullif(s.approved_end_time,''),s.available_end_time),5)>p_patch->>'approved_start_time'
        ) THEN RETURN jsonb_build_object('error','shift_overlap'); END IF;
        PERFORM 1 FROM public.users WHERE id=old_record->>'tutor_id' AND role IN ('master','admin','tutor','trainee') FOR SHARE;
        IF NOT FOUND THEN RETURN jsonb_build_object('error','conflict'); END IF;
      END IF;
      UPDATE public.tutor_shifts SET status=new_status, approved_start_time=p_patch->>'approved_start_time',
        approved_end_time=p_patch->>'approved_end_time',admin_note=p_patch->>'admin_note',updated_by=owner_login,
        updated_at=now() WHERE id=target AND branch_id=school;
    END IF;
    GET DIAGNOSTICS changed = ROW_COUNT;
    IF changed <> 1 THEN RAISE EXCEPTION 'Review update was not confirmed'; END IF;
    INSERT INTO public.agent_review_events(kind,record_id,version,branch_id,key_id,owner_id,action,decision_hash,previous_status,result_status)
      VALUES (p_kind,target,p_version,school,p_key,p_owner,p_action,p_hash,old_record->>'status',new_status) RETURNING * INTO event;
  END IF;
  RETURN jsonb_build_object('confirmed',true,'replayed',replay,'recordId',target,'branchId',school,'action',event.action,
                            'status',event.result_status,'decidedAt',event.decided_at,'version',event.version);
END;
$$;
REVOKE ALL ON FUNCTION public.agent_master_review(uuid,text,text,jsonb,text,text,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agent_master_review(uuid,text,text,jsonb,text,text,text,jsonb) TO service_role;

ALTER TABLE public.agent_access_keys ADD CONSTRAINT agent_access_keys_scopes_v2
  CHECK (cardinality(scopes) BETWEEN 1 AND 25 AND scopes <@ ARRAY[
    'directory:read', 'inventory:read', 'courses:read', 'attendance:read',
    'shifts:read', 'requests:read', 'progress:write', 'shifts:write',
    'requests:write', 'accounts:read', 'accounts:write', 'certificates:read',
    'certificates:write', 'exams:read', 'exams:write', 'parts:write',
    'expenses:read', 'expenses:write', 'course-checkin:write',
    'applications-review:read', 'applications-review:write', 'expenses-review:read', 'expenses-review:write',
    'shifts-review:read', 'shifts-review:write'
  ]::text[]) NOT VALID;
ALTER TABLE public.agent_access_keys VALIDATE CONSTRAINT agent_access_keys_scopes_v2;
ALTER TABLE public.agent_access_keys DROP CONSTRAINT agent_access_keys_scopes_check;
ALTER TABLE public.agent_access_keys RENAME CONSTRAINT agent_access_keys_scopes_v2 TO agent_access_keys_scopes_check;
COMMIT;
