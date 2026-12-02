-- Additive Master request-for-leave operation. Run after master-agent-courses.sql.
-- No existing keys gain the new scope and no course/session data is migrated.
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='15s';

CREATE FUNCTION public.agent_master_course_leave(p_key uuid,p_owner text,p_mode text,p_args jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' SET timezone='UTC' SET lock_timeout='3s' SET statement_timeout='12s'
AS $$
DECLARE
  course_target text:=p_args->>'courseId'; session_target text:=p_args->>'sessionId'; tutor_target text:=p_args->>'tutorId';
  selected_role text:=p_args->>'role'; expected_version text:=p_args->>'version'; decision_hash text:=p_args->>'hash';
  owner_branch text; grants jsonb; scopes text[]; required_scope text; field_name text; event_action text;
  before_row jsonb; expected_row jsonb; stored_row jsonb; current_version text;
  assistants jsonb; original_assistants jsonb; assistant_index integer; target_count integer; old_state text;
  active_staff text[]; changed integer; event public.agent_review_events%ROWTYPE;
BEGIN
  IF p_mode IS NULL OR p_mode NOT IN ('apply','reconcile') OR jsonb_typeof(p_args) IS DISTINCT FROM 'object'
    OR octet_length(p_args::text)>4096
    OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_args) k WHERE k NOT IN ('courseId','sessionId','tutorId','role','version','hash')) THEN
    RETURN jsonb_build_object('error','invalid');
  END IF;
  FOREACH field_name IN ARRAY ARRAY['courseId','sessionId','tutorId'] LOOP
    IF jsonb_typeof(p_args->field_name) IS DISTINCT FROM 'string' OR nullif(btrim(p_args->>field_name),'') IS NULL
      OR length(p_args->>field_name)>200 OR p_args->>field_name<>btrim(p_args->>field_name)
      OR p_args->>field_name='*' OR p_args->>field_name~'[[:cntrl:]]' THEN RETURN jsonb_build_object('error','invalid'); END IF;
  END LOOP;
  IF selected_role IS NULL OR selected_role NOT IN ('main','assistant') OR expected_version IS NULL OR expected_version!~'^[a-f0-9]{64}$'
    OR decision_hash IS NULL OR decision_hash!~'^[a-f0-9]{64}$'
    OR lower(tutor_target) IN ('none','null','undefined','vacant','unassigned','unknown','待定','未指派','-','/') THEN
    RETURN jsonb_build_object('error','invalid');
  END IF;
  SELECT u."branchId",k.grant_snapshot,k.scopes INTO owner_branch,grants,scopes
    FROM public.agent_access_keys k JOIN public.users u ON u.id=k.owner_id JOIN public.branches b ON b.id=u."branchId"
    WHERE k.id=p_key AND k.owner_id=p_owner AND k.revoked_at IS NULL AND k.expires_at>clock_timestamp() AND u.role='master'
      AND (k.grant_snapshot->'branchIds') ? u."branchId" AND (k.grant_snapshot->'userIds') ? p_owner
    FOR SHARE OF u,k,b;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','forbidden'); END IF;
  FOREACH required_scope IN ARRAY ARRAY['courses-manage:read','course-leave:write'] LOOP
    IF (required_scope=ANY(scopes) AND grants->'scopeGrants'->required_scope->'branchIds'='["*"]'::jsonb
      AND grants->'scopeGrants'->required_scope->'userIds'='["*"]'::jsonb) IS NOT TRUE THEN RETURN jsonb_build_object('error','forbidden'); END IF;
  END LOOP;
  -- Bind every receipt to the exact course, role and tutor, not just a generic
  -- leave status. A different caller/decision cannot claim another request.
  event_action:=jsonb_build_array('request_leave',course_target,selected_role,tutor_target)::text;
  IF p_mode='apply' AND NOT pg_try_advisory_xact_lock(hashtextextended(jsonb_build_array('agent-course',course_target)::text,0)) THEN
    RETURN jsonb_build_object('error','busy');
  END IF;
  SELECT * INTO event FROM public.agent_review_events WHERE kind='course-leave' AND record_id=session_target AND version=expected_version;
  IF FOUND THEN
    IF event.key_id<>p_key OR event.owner_id<>p_owner OR event.branch_id<>owner_branch OR event.action<>event_action
      OR event.decision_hash<>decision_hash OR event.result_status<>'leave_requested' THEN RETURN jsonb_build_object('error','conflict'); END IF;
    RETURN jsonb_build_object('confirmed',true,'replayed',true,'courseId',course_target,'sessionId',session_target,
      'tutorId',tutor_target,'role',selected_role,'version',event.version,'hash',event.decision_hash,'status',event.result_status,'decidedAt',event.decided_at);
  END IF;
  IF p_mode='reconcile' THEN RETURN jsonb_build_object('error','missing'); END IF;

  -- Same lock order/namespace as course management. There is no global table
  -- lock and no schedule vacancy: leave_requested remains assigned pending review.
  PERFORM 1 FROM public.school_courses WHERE id=course_target FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','missing'); END IF;
  PERFORM 1 FROM public.school_course_sessions WHERE course_id=course_target ORDER BY id FOR UPDATE;
  SELECT to_jsonb(s) INTO before_row FROM public.school_course_sessions s WHERE s.id=session_target AND s.course_id=course_target;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','missing'); END IF;
  current_version:=public.agent_course_snapshot(course_target)->>'version';
  IF current_version IS DISTINCT FROM expected_version THEN RETURN jsonb_build_object('error','conflict'); END IF;
  IF public.agent_course_protected(before_row,clock_timestamp()) THEN RETURN jsonb_build_object('error','protected'); END IF;
  active_staff:=public.agent_course_staff_ids(before_row);
  IF active_staff IS NULL OR NOT tutor_target=ANY(active_staff) THEN RETURN jsonb_build_object('error','assignment'); END IF;
  -- Existing canonical assignment is sufficient. This is not a new assignment,
  -- so moving an otherwise active tutor's home branch does not block a leave request.
  PERFORM 1 FROM public.users WHERE id=tutor_target AND role IN ('master','admin','tutor','trainee') FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','assignment'); END IF;
  expected_row:=before_row;
  IF selected_role='main' THEN
    IF before_row->>'main_tutor_id' IS DISTINCT FROM tutor_target THEN RETURN jsonb_build_object('error','assignment'); END IF;
    old_state:=coalesce(nullif(before_row->>'main_tutor_status',''),'assigned');
    IF old_state='leave_requested' THEN RETURN jsonb_build_object('error','conflict'); END IF;
    IF old_state<>'assigned' THEN RETURN jsonb_build_object('error','assignment'); END IF;
    expected_row:=before_row||jsonb_build_object('main_tutor_status','leave_requested');
  ELSE
    original_assistants:=before_row->'assistant_tutors'; assistants:=original_assistants;
    IF jsonb_typeof(assistants)='string' THEN assistants:=(assistants#>>'{}')::jsonb; END IF;
    IF jsonb_typeof(assistants)='array' AND jsonb_array_length(assistants)>0 THEN
      SELECT count(*)::int,min((n-1)::int) INTO target_count,assistant_index
        FROM jsonb_array_elements(assistants) WITH ORDINALITY x(item,n)
        WHERE item->>'tutor_id'=tutor_target AND coalesce(nullif(item->>'status',''),'assigned') IN ('assigned','leave_requested');
      IF target_count<>1 THEN RETURN jsonb_build_object('error','assignment'); END IF;
      old_state:=coalesce(nullif(assistants->assistant_index->>'status',''),'assigned');
      IF old_state='leave_requested' THEN RETURN jsonb_build_object('error','conflict'); END IF;
      -- A contradictory first legacy mirror must be repaired in Portal; changing
      -- its status would otherwise label a different tutor as requesting leave.
      IF assistant_index=0 AND nullif(before_row->>'assistant_tutor_id','') IS NOT NULL
        AND before_row->>'assistant_tutor_id'<>tutor_target THEN RETURN jsonb_build_object('error','assignment'); END IF;
      assistants:=jsonb_set(assistants,ARRAY[assistant_index::text,'status'],'"leave_requested"'::jsonb,true);
      IF jsonb_typeof(original_assistants)='string' THEN assistants:=to_jsonb(assistants::text); END IF;
      expected_row:=before_row||jsonb_build_object('assistant_tutors',assistants);
      IF assistant_index=0 THEN expected_row:=expected_row||jsonb_build_object('assistant_tutor_status','leave_requested'); END IF;
    ELSE
      IF before_row->>'assistant_tutor_id' IS DISTINCT FROM tutor_target THEN RETURN jsonb_build_object('error','assignment'); END IF;
      old_state:=coalesce(nullif(before_row->>'assistant_tutor_status',''),'assigned');
      IF old_state='leave_requested' THEN RETURN jsonb_build_object('error','conflict'); END IF;
      IF old_state<>'assigned' THEN RETURN jsonb_build_object('error','assignment'); END IF;
      -- Retain the empty/null legacy representation and all pay mirrors.
      expected_row:=before_row||jsonb_build_object('assistant_tutor_status','leave_requested');
    END IF;
  END IF;
  IF public.agent_course_protected(before_row,clock_timestamp()) THEN RETURN jsonb_build_object('error','protected'); END IF;
  IF selected_role='main' THEN
    UPDATE public.school_course_sessions SET main_tutor_status='leave_requested' WHERE id=session_target AND course_id=course_target;
  ELSE
    UPDATE public.school_course_sessions SET assistant_tutors=expected_row->'assistant_tutors',
      assistant_tutor_status=expected_row->>'assistant_tutor_status' WHERE id=session_target AND course_id=course_target;
  END IF;
  GET DIAGNOSTICS changed=ROW_COUNT;
  IF changed<>1 THEN RAISE EXCEPTION 'Course leave write not confirmed'; END IF;
  SELECT to_jsonb(s) INTO stored_row FROM public.school_course_sessions s WHERE s.id=session_target AND s.course_id=course_target;
  IF stored_row IS DISTINCT FROM expected_row THEN RAISE EXCEPTION 'Course leave write differed from the protected snapshot'; END IF;
  INSERT INTO public.agent_review_events(kind,record_id,version,branch_id,key_id,owner_id,action,decision_hash,previous_status,result_status)
    VALUES('course-leave',session_target,expected_version,owner_branch,p_key,p_owner,event_action,decision_hash,old_state,'leave_requested') RETURNING * INTO event;
  RETURN jsonb_build_object('confirmed',true,'replayed',false,'courseId',course_target,'sessionId',session_target,
    'tutorId',tutor_target,'role',selected_role,'version',event.version,'hash',event.decision_hash,'status',event.result_status,'decidedAt',event.decided_at);
END $$;

REVOKE ALL ON FUNCTION public.agent_master_course_leave(uuid,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.agent_master_course_leave(uuid,text,text,jsonb) TO service_role;

ALTER TABLE public.agent_access_keys ADD CONSTRAINT agent_access_keys_scopes_course_leave
  CHECK(cardinality(scopes) BETWEEN 1 AND 28 AND scopes <@ ARRAY[
    'directory:read','inventory:read','courses:read','attendance:read','shifts:read','requests:read','progress:write','shifts:write','requests:write',
    'accounts:read','accounts:write','certificates:read','certificates:write','exams:read','exams:write','parts:write','expenses:read','expenses:write','course-checkin:write',
    'applications-review:read','applications-review:write','expenses-review:read','expenses-review:write','shifts-review:read','shifts-review:write',
    'courses-manage:read','courses-manage:write','course-leave:write']::text[]) NOT VALID;
ALTER TABLE public.agent_access_keys VALIDATE CONSTRAINT agent_access_keys_scopes_course_leave;
ALTER TABLE public.agent_access_keys DROP CONSTRAINT agent_access_keys_scopes_check;
ALTER TABLE public.agent_access_keys RENAME CONSTRAINT agent_access_keys_scopes_course_leave TO agent_access_keys_scopes_check;
COMMIT;
