-- Master course management. Run after master-agent-review.sql.
-- No existing courses, sessions, evidence, keys or grants are rewritten.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';

CREATE FUNCTION public.agent_course_date(value text) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  RETURN value ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND to_char(value::date,'YYYY-MM-DD')=value;
EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN RETURN false;
END $$;

-- A nonempty assistant array is authoritative; empty arrays use the legacy slot.
-- Malformed or ambiguous assignment data returns NULL, never an empty staff list.
CREATE FUNCTION public.agent_course_staff_ids(value jsonb) RETURNS text[]
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE result text[] := '{}'; assistants jsonb := value->'assistant_tutors'; item jsonb; who text; state text;
BEGIN
  IF jsonb_typeof(value)<>'object' THEN RETURN NULL; END IF;
  state := coalesce(nullif(value->>'main_tutor_status',''),'assigned');
  IF state NOT IN ('assigned','leave_requested','vacant') THEN RETURN NULL; END IF;
  who := value->>'main_tutor_id';
  IF state<>'vacant' AND nullif(who,'') IS NOT NULL THEN result:=array_append(result,who); END IF;
  IF jsonb_typeof(assistants)='string' THEN assistants:=(assistants#>>'{}')::jsonb; END IF;
  IF assistants IS NOT NULL AND assistants<>'null'::jsonb AND jsonb_typeof(assistants)<>'array' THEN RETURN NULL; END IF;
  IF jsonb_typeof(assistants)='array' AND jsonb_array_length(assistants)>0 THEN
    IF jsonb_array_length(assistants)>20 THEN RETURN NULL; END IF;
    FOR item IN SELECT * FROM jsonb_array_elements(assistants) LOOP
      IF jsonb_typeof(item)<>'object' THEN RETURN NULL; END IF;
      state:=coalesce(nullif(item->>'status',''),'assigned');
      IF state NOT IN ('assigned','leave_requested','vacant','not_needed') THEN RETURN NULL; END IF;
      who:=item->>'tutor_id';
      IF state IN ('assigned','leave_requested') AND nullif(who,'') IS NOT NULL THEN result:=array_append(result,who); END IF;
    END LOOP;
  ELSE
    state:=coalesce(nullif(value->>'assistant_tutor_status',''),'assigned');
    IF state NOT IN ('assigned','leave_requested','vacant','not_needed') THEN RETURN NULL; END IF;
    who:=value->>'assistant_tutor_id';
    IF state IN ('assigned','leave_requested') AND nullif(who,'') IS NOT NULL THEN result:=array_append(result,who); END IF;
  END IF;
  IF EXISTS(SELECT 1 FROM unnest(result) x WHERE length(x)>200 OR x='*' OR x<>btrim(x) OR x~'[[:cntrl:]]')
    OR cardinality(result)<>(SELECT count(DISTINCT x) FROM unnest(result) x) THEN RETURN NULL; END IF;
  RETURN result;
EXCEPTION WHEN invalid_text_representation THEN RETURN NULL;
END $$;

CREATE FUNCTION public.agent_course_staff_allowed(value jsonb, branch jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT coalesce(value->>'role' IN ('master','admin','tutor','trainee') AND (
    value->>'role'='master' OR nullif(value->>'branchId','') IS NULL
    OR lower(value->>'branchId') IN ('main','fortress-hill','fortress_hill') OR branch->>'type'='main'
    OR position('總校' IN branch->>'name')>0 OR position('MAIN' IN branch->>'name')>0
    OR position('炮台山' IN branch->>'name')>0 OR position('FORTRESS' IN branch->>'name')>0
  ),false)
$$;

CREATE FUNCTION public.agent_course_protected(value jsonb, at_time timestamptz) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF public.agent_course_date(value->>'session_date') IS NOT TRUE
    OR coalesce(value->>'start_time','') !~ '^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]{1,6})?)?$' THEN RETURN true; END IF;
  RETURN ((value->>'session_date')::date+(value->>'start_time')::time) AT TIME ZONE 'Asia/Hong_Kong' <= at_time
    OR coalesce(value->>'is_checked_in','false')<>'false'
    OR nullif(btrim(value->>'check_in_time'),'') IS NOT NULL
    OR nullif(btrim(value->>'check_in_tutor_id'),'') IS NOT NULL
    OR nullif(btrim(value->>'check_in_tutor_name'),'') IS NOT NULL
    OR nullif(btrim(value->>'progress_note'),'') IS NOT NULL
    OR coalesce(value->'progress_photos','null'::jsonb) NOT IN ('null'::jsonb,'[]'::jsonb);
END $$;

CREATE FUNCTION public.agent_course_row_valid(value jsonb, is_session boolean) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = '' AS $$
DECLARE field text; array_value jsonb; item jsonb; assistant jsonb; numeric_value jsonb;
BEGIN
  IF jsonb_typeof(value)<>'object' OR nullif(btrim(value->>'id'),'') IS NULL OR length(value->>'id')>200
    OR nullif(btrim(value->>'course_name'),'') IS NULL OR length(value->>'course_name')>300
    OR coalesce(value->>'start_time','')!~'^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]{1,6})?)?$'
    OR coalesce(value->>'end_time','')!~'^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]{1,6})?)?$'
    OR (value->>'end_time')::time<=(value->>'start_time')::time
    OR public.agent_course_staff_ids(value) IS NULL THEN RETURN false; END IF;
  IF is_session THEN
    IF public.agent_course_date(value->>'session_date') IS NOT TRUE THEN RETURN false; END IF;
  ELSE
    IF public.agent_course_date(value->>'start_date') IS NOT TRUE OR public.agent_course_date(value->>'end_date') IS NOT TRUE
      OR value->>'end_date'<value->>'start_date' OR coalesce(value->>'recurrence','') NOT IN ('single','weekly','specific_dates') THEN RETURN false; END IF;
    IF value->'weekdays' IS NOT NULL AND value->'weekdays'<>'null'::jsonb THEN
      IF jsonb_typeof(value->'weekdays')<>'array' OR jsonb_array_length(value->'weekdays')>7 THEN RETURN false; END IF;
      IF EXISTS(SELECT 1 FROM jsonb_array_elements(value->'weekdays') v WHERE jsonb_typeof(v)<>'number' OR v::text!~'^[0-6]$') THEN RETURN false; END IF;
    END IF;
  END IF;
  FOREACH field IN ARRAY ARRAY['base_duration','meal_break_duration','main_tutor_rate','main_tutor_hour_subsidy','main_tutor_rate_subsidy',
    'main_tutor_extra_subsidy','assistant_tutor_rate','assistant_tutor_hour_subsidy','assistant_tutor_rate_subsidy','assistant_tutor_extra_subsidy'] LOOP
    numeric_value:=value->field;
    IF numeric_value IS NOT NULL AND numeric_value<>'null'::jsonb AND (jsonb_typeof(numeric_value)<>'number' OR (numeric_value#>>'{}')::numeric<0) THEN RETURN false; END IF;
  END LOOP;
  IF value->'base_duration' IS NULL OR value->'base_duration'='null'::jsonb OR (value->>'base_duration')::numeric<=0 OR (value->>'base_duration')::numeric>24 THEN RETURN false; END IF;
  IF coalesce((value->>'meal_break_duration')::numeric,0)>(value->>'base_duration')::numeric THEN RETURN false; END IF;
  FOREACH field IN ARRAY ARRAY['main_tutor_rate_tiers','assistant_tutor_rate_tiers'] LOOP
    array_value:=value->field;
    IF jsonb_typeof(array_value)='string' THEN array_value:=(array_value#>>'{}')::jsonb; END IF;
    IF array_value IS NULL OR array_value='null'::jsonb THEN CONTINUE; END IF;
    IF jsonb_typeof(array_value)<>'array' OR jsonb_array_length(array_value)>50 THEN RETURN false; END IF;
    FOR item IN SELECT * FROM jsonb_array_elements(array_value) LOOP
      IF jsonb_typeof(item)<>'object' OR jsonb_typeof(item->'hours') IS DISTINCT FROM 'number' OR jsonb_typeof(item->'rate') IS DISTINCT FROM 'number'
        OR (item->>'hours')::numeric<0 OR (item->>'rate')::numeric<0 THEN RETURN false; END IF;
    END LOOP;
  END LOOP;
  array_value:=value->'assistant_tutors';
  IF jsonb_typeof(array_value)='string' THEN array_value:=(array_value#>>'{}')::jsonb; END IF;
  IF jsonb_typeof(array_value)='array' THEN
    FOR assistant IN SELECT * FROM jsonb_array_elements(array_value) LOOP
      FOREACH field IN ARRAY ARRAY['rate','hour_subsidy','rate_subsidy','extra_subsidy'] LOOP
        numeric_value:=assistant->field;
        IF numeric_value IS NOT NULL AND numeric_value<>'null'::jsonb AND (jsonb_typeof(numeric_value)<>'number' OR (numeric_value#>>'{}')::numeric<0) THEN RETURN false; END IF;
      END LOOP;
      array_value:=assistant->'rate_tiers';
      IF jsonb_typeof(array_value)='string' THEN array_value:=(array_value#>>'{}')::jsonb; END IF;
      IF array_value IS NULL OR array_value='null'::jsonb THEN CONTINUE; END IF;
      IF jsonb_typeof(array_value)<>'array' OR jsonb_array_length(array_value)>50 THEN RETURN false; END IF;
      FOR item IN SELECT * FROM jsonb_array_elements(array_value) LOOP
        IF jsonb_typeof(item)<>'object' OR jsonb_typeof(item->'hours') IS DISTINCT FROM 'number' OR jsonb_typeof(item->'rate') IS DISTINCT FROM 'number'
          OR (item->>'hours')::numeric<0 OR (item->>'rate')::numeric<0 THEN RETURN false; END IF;
      END LOOP;
    END LOOP;
  END IF;
  RETURN true;
EXCEPTION WHEN invalid_text_representation OR datetime_field_overflow OR invalid_datetime_format THEN RETURN false;
END $$;

-- A single statement snapshot includes hidden evidence in the hash, never the public projection.
CREATE FUNCTION public.agent_course_snapshot(target text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT jsonb_build_object('course',to_jsonb(c),'sessions',coalesce(s.items,'[]'::jsonb),
    'version',encode(sha256(convert_to(jsonb_build_array(c.xmin::text,to_jsonb(c),coalesce(s.revisions,'[]'::jsonb))::text,'UTF8')),'hex'))
  FROM public.school_courses c LEFT JOIN LATERAL (
    SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) AS items,
      jsonb_agg(jsonb_build_array(x.id,x.xmin::text) ORDER BY x.id) AS revisions
    FROM public.school_course_sessions x WHERE x.course_id=c.id
  ) s ON true WHERE c.id=target
$$;

CREATE FUNCTION public.agent_master_courses(p_key uuid,p_owner text,p_mode text,p_args jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' SET timezone='UTC' SET lock_timeout='3s' SET statement_timeout='12s' AS $$
DECLARE
  owner_name text; owner_branch text; grants jsonb; scopes text[]; operation text; required_scope text;
  target text:=p_args->>'courseId'; action text:=p_args->>'action'; expected_version text:=p_args->>'version'; decision_hash text:=p_args->>'hash';
  max_rows integer:=26; start_row integer:=0; result jsonb; snapshot jsonb; current_course jsonb; proposed_course jsonb;
  incoming jsonb; previous jsonb; candidate jsonb; affected jsonb:='[]'::jsonb; all_sessions jsonb; old_sessions jsonb; other jsonb;
  staff_ids text[]; other_staff text[]; ids text[]:='{}'; tutor text; lock_key text; changed integer; stamp text:=to_char(clock_timestamp(),'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  event public.agent_review_events%ROWTYPE; now_at timestamptz:=clock_timestamp(); key_name text;
  common_fields text[]:=ARRAY['course_name','start_time','end_time','base_duration','meal_break_duration','main_tutor_id','main_tutor_rate',
    'main_tutor_hour_subsidy','main_tutor_rate_subsidy','main_tutor_extra_subsidy','main_tutor_subsidy_reason','main_tutor_rate_tiers',
    'assistant_tutors','assistant_tutor_id','assistant_tutor_rate','assistant_tutor_hour_subsidy','assistant_tutor_rate_subsidy',
    'assistant_tutor_extra_subsidy','assistant_tutor_subsidy_reason','assistant_tutor_rate_tiers'];
  course_fields text[]; session_fields text[];
  evidence_fields text[]:=ARRAY['is_checked_in','check_in_time','check_in_tutor_id','check_in_tutor_name','progress_note','progress_photos'];
  assignments text[]:=ARRAY['main_tutor_id','assistant_tutor_id','assistant_tutors'];
  columns_sql text; setters_sql text;
BEGIN
  IF p_mode IS NULL OR p_mode NOT IN ('list','get','staff','validate','apply','reconcile') OR jsonb_typeof(p_args) IS DISTINCT FROM 'object'
    OR octet_length(p_args::text)>262144 THEN RETURN jsonb_build_object('error','invalid'); END IF;
  SELECT coalesce(nullif(u.full_name,''),u.username),u."branchId",k.grant_snapshot,k.scopes INTO owner_name,owner_branch,grants,scopes
    FROM public.agent_access_keys k JOIN public.users u ON u.id=k.owner_id JOIN public.branches b ON b.id=u."branchId"
    WHERE k.id=p_key AND k.owner_id=p_owner AND k.revoked_at IS NULL AND k.expires_at>clock_timestamp() AND u.role='master'
      AND (k.grant_snapshot->'branchIds') ? u."branchId" AND (k.grant_snapshot->'userIds') ? p_owner
    FOR SHARE OF u,k,b;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','forbidden'); END IF;
  FOREACH operation IN ARRAY CASE WHEN p_mode IN ('validate','apply','reconcile') THEN ARRAY['read','write'] ELSE ARRAY['read'] END LOOP
    required_scope:='courses-manage:'||operation;
    IF (required_scope=ANY(scopes) AND grants->'scopeGrants'->required_scope->'branchIds'='["*"]'::jsonb
      AND grants->'scopeGrants'->required_scope->'userIds'='["*"]'::jsonb) IS NOT TRUE THEN RETURN jsonb_build_object('error','forbidden'); END IF;
  END LOOP;
  IF p_mode IN ('list','staff') THEN
    IF p_args ? 'limit' AND (jsonb_typeof(p_args->'limit')<>'number' OR (p_args->>'limit')!~'^[0-9]{1,3}$')
      OR p_args ? 'offset' AND (jsonb_typeof(p_args->'offset')<>'number' OR (p_args->>'offset')!~'^[0-9]{1,5}$')
      OR length(coalesce(p_args->>'search',''))>200 THEN RETURN jsonb_build_object('error','invalid'); END IF;
    max_rows:=coalesce((p_args->>'limit')::int,26); start_row:=coalesce((p_args->>'offset')::int,0);
    IF max_rows<1 OR max_rows>101 OR start_row>10000 THEN RETURN jsonb_build_object('error','invalid'); END IF;
    IF p_mode='staff' THEN
      IF p_args ? 'userIds' AND (jsonb_typeof(p_args->'userIds')<>'array' OR jsonb_array_length(p_args->'userIds')>100) THEN RETURN jsonb_build_object('error','invalid'); END IF;
      SELECT coalesce(jsonb_agg(x.row ORDER BY x.id),'[]'::jsonb) INTO result FROM (
        SELECT u.id,jsonb_build_object('id',u.id,'username',u.username,'full_name',u.full_name,'branchId',u."branchId",'role',u.role) AS row
        FROM public.users u LEFT JOIN public.branches b ON b.id=u."branchId"
        WHERE public.agent_course_staff_allowed(to_jsonb(u),to_jsonb(b))
          AND (NOT p_args ? 'userIds' OR (p_args->'userIds') ? u.id)
          AND (nullif(p_args->>'search','') IS NULL OR position(lower(p_args->>'search') IN lower(coalesce(u.full_name,'')||' '||u.username))>0)
        ORDER BY u.id LIMIT max_rows OFFSET start_row
      ) x;
    ELSE
      IF p_args ? 'fromDate' AND public.agent_course_date(p_args->>'fromDate') IS NOT TRUE
        OR p_args ? 'toDate' AND public.agent_course_date(p_args->>'toDate') IS NOT TRUE
        OR p_args->>'fromDate'>p_args->>'toDate' THEN RETURN jsonb_build_object('error','invalid'); END IF;
      SELECT coalesce(jsonb_agg(x.row ORDER BY x.id),'[]'::jsonb) INTO result FROM (
        SELECT c.id,to_jsonb(c) AS row FROM public.school_courses c
        WHERE (NOT p_args ? 'fromDate' OR c.end_date>=p_args->>'fromDate') AND (NOT p_args ? 'toDate' OR c.start_date<=p_args->>'toDate')
          AND (nullif(p_args->>'search','') IS NULL OR position(lower(p_args->>'search') IN lower(c.course_name))>0)
        ORDER BY c.id LIMIT max_rows OFFSET start_row
      ) x;
    END IF;
    RETURN jsonb_build_object('rows',result,'asOf',stamp);
  END IF;
  IF nullif(btrim(target),'') IS NULL OR length(target)>200 OR target~'[[:cntrl:]]' THEN RETURN jsonb_build_object('error','invalid'); END IF;
  IF p_mode='get' THEN
    snapshot:=public.agent_course_snapshot(target);
    IF snapshot IS NULL THEN RETURN jsonb_build_object('error','missing'); END IF;
    SELECT coalesce(jsonb_agg((v-evidence_fields) || jsonb_build_object(
      'hasProgress',nullif(btrim(v->>'progress_note'),'') IS NOT NULL OR coalesce(v->'progress_photos','null'::jsonb) NOT IN ('null'::jsonb,'[]'::jsonb),
      'hasCheckIn',coalesce(v->>'is_checked_in','false')<>'false' OR nullif(btrim(v->>'check_in_time'),'') IS NOT NULL
        OR nullif(btrim(v->>'check_in_tutor_id'),'') IS NOT NULL OR nullif(btrim(v->>'check_in_tutor_name'),'') IS NOT NULL,
      'isProtected',public.agent_course_protected(v,now_at)) ORDER BY v->>'id'),'[]'::jsonb) INTO result FROM jsonb_array_elements(snapshot->'sessions') v;
    RETURN jsonb_build_object('course',snapshot->'course','sessions',result,'version',snapshot->'version','asOf',stamp);
  END IF;
  IF action IS NULL OR action NOT IN ('create','edit') OR decision_hash IS NULL OR decision_hash!~'^[a-f0-9]{64}$'
    OR expected_version IS NULL OR (action='create' AND expected_version<>'new') OR (action='edit' AND expected_version!~'^[a-f0-9]{64}$') THEN
    RETURN jsonb_build_object('error','invalid'); END IF;
  IF p_mode='apply' THEN
    IF NOT pg_try_advisory_xact_lock(hashtextextended(jsonb_build_array('agent-course',target)::text,0)) THEN RETURN jsonb_build_object('error','busy'); END IF;
  END IF;
  SELECT * INTO event FROM public.agent_review_events WHERE kind='courses' AND record_id=target AND version=expected_version;
  IF FOUND THEN
    IF event.key_id<>p_key OR event.owner_id<>p_owner OR event.action<>action OR event.decision_hash<>decision_hash OR event.branch_id<>owner_branch THEN RETURN jsonb_build_object('error','conflict'); END IF;
    RETURN jsonb_build_object('confirmed',true,'replayed',true,'courseId',target,'version',event.version,'action',event.action,'decidedAt',event.decided_at);
  END IF;
  IF p_mode='reconcile' THEN RETURN jsonb_build_object('error','missing'); END IF;
  course_fields:=common_fields||ARRAY['start_date','end_date','recurrence','weekdays'];
  session_fields:=common_fields||ARRAY['course_id','session_date','main_tutor_status','assistant_tutor_status','is_public_pool','notes'];
  IF jsonb_typeof(p_args->'course') IS DISTINCT FROM 'object' OR jsonb_typeof(p_args->'sessions') IS DISTINCT FROM 'array'
    OR jsonb_array_length(p_args->'sessions')>200 OR (action='create' AND jsonb_array_length(p_args->'sessions')=0)
    OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_args->'course') k WHERE NOT k=ANY(course_fields||ARRAY['id','created_at','created_by'])) THEN RETURN jsonb_build_object('error','invalid'); END IF;
  IF p_mode='apply' THEN
    PERFORM 1 FROM public.school_courses WHERE id=target FOR UPDATE;
    PERFORM 1 FROM public.school_course_sessions WHERE course_id=target ORDER BY id FOR UPDATE;
  END IF;
  snapshot:=public.agent_course_snapshot(target);
  IF action='create' AND snapshot IS NOT NULL OR action='edit' AND (snapshot IS NULL OR snapshot->>'version'<>expected_version) THEN RETURN jsonb_build_object('error','conflict'); END IF;
  current_course:=coalesce(snapshot->'course','{}'::jsonb); old_sessions:=coalesce(snapshot->'sessions','[]'::jsonb);
  IF p_args->'course' ? 'id' AND p_args->'course'->>'id' IS DISTINCT FROM target THEN RETURN jsonb_build_object('error','invalid'); END IF;
  proposed_course:=current_course||((p_args->'course')-ARRAY['created_at','created_by'])||jsonb_build_object('id',target);
  IF public.agent_course_row_valid(proposed_course,false) IS NOT TRUE THEN RETURN jsonb_build_object('error','invalid'); END IF;
  IF action='edit' AND (proposed_course->>'start_date'>current_course->>'start_date' OR proposed_course->>'end_date'<current_course->>'end_date') THEN RETURN jsonb_build_object('error','protected'); END IF;
  IF action='create' THEN proposed_course:=proposed_course||jsonb_build_object('created_at',stamp,'created_by',owner_name); END IF;
  -- An untouched departed tutor in an existing template is retained; new/reassigned staff must be eligible.
  IF action='create' OR EXISTS(SELECT 1 FROM unnest(assignments) k WHERE proposed_course->k IS DISTINCT FROM current_course->k) THEN
    FOREACH tutor IN ARRAY public.agent_course_staff_ids(proposed_course) LOOP
      PERFORM 1 FROM public.users u LEFT JOIN public.branches b ON b.id=u."branchId" WHERE u.id=tutor AND public.agent_course_staff_allowed(to_jsonb(u),to_jsonb(b));
      IF NOT FOUND THEN RETURN jsonb_build_object('error','staff'); END IF;
    END LOOP;
  END IF;
  FOR incoming IN SELECT * FROM jsonb_array_elements(p_args->'sessions') LOOP
    IF jsonb_typeof(incoming)<>'object' OR nullif(btrim(incoming->>'id'),'') IS NULL OR length(incoming->>'id')>200
      OR incoming->>'id'=ANY(ids) OR EXISTS(SELECT 1 FROM jsonb_object_keys(incoming) k WHERE NOT k=ANY(session_fields||evidence_fields||ARRAY['id'])) THEN RETURN jsonb_build_object('error','invalid'); END IF;
    ids:=array_append(ids,incoming->>'id'); previous:=NULL;
    SELECT v INTO previous FROM jsonb_array_elements(old_sessions) v WHERE v->>'id'=incoming->>'id';
    IF previous IS NULL AND EXISTS(SELECT 1 FROM public.school_course_sessions WHERE id=incoming->>'id') THEN RETURN jsonb_build_object('error','conflict'); END IF;
    IF incoming ? 'course_id' AND incoming->>'course_id' IS DISTINCT FROM target THEN RETURN jsonb_build_object('error','invalid'); END IF;
    FOREACH key_name IN ARRAY evidence_fields LOOP
      IF incoming ? key_name AND (previous IS NOT NULL AND incoming->key_name IS DISTINCT FROM previous->key_name
        OR previous IS NULL AND incoming->key_name NOT IN ('null'::jsonb,'false'::jsonb,'""'::jsonb,'[]'::jsonb)) THEN RETURN jsonb_build_object('error','protected'); END IF;
    END LOOP;
    candidate:=coalesce(previous,'{}'::jsonb)||(incoming-evidence_fields)||jsonb_build_object('course_id',target);
    IF previous IS NOT NULL AND candidate=previous THEN CONTINUE; END IF;
    IF previous IS NOT NULL AND public.agent_course_protected(previous,now_at) THEN RETURN jsonb_build_object('error','protected'); END IF;
    IF public.agent_course_row_valid(candidate,true) IS NOT TRUE THEN RETURN jsonb_build_object('error','invalid'); END IF;
    IF public.agent_course_protected(candidate-evidence_fields,now_at) THEN RETURN jsonb_build_object('error','protected'); END IF;
    IF candidate->>'session_date'<proposed_course->>'start_date' OR candidate->>'session_date'>proposed_course->>'end_date' THEN RETURN jsonb_build_object('error','invalid'); END IF;
    staff_ids:=public.agent_course_staff_ids(candidate);
    FOREACH tutor IN ARRAY staff_ids LOOP
      PERFORM 1 FROM public.users u LEFT JOIN public.branches b ON b.id=u."branchId" WHERE u.id=tutor AND public.agent_course_staff_allowed(to_jsonb(u),to_jsonb(b));
      IF NOT FOUND THEN RETURN jsonb_build_object('error','staff'); END IF;
    END LOOP;
    affected:=affected||jsonb_build_array(candidate);
  END LOOP;
  -- Ordered tutor/day locks share the Agent shift approval namespace. No table locks.
  IF p_mode='apply' THEN
    FOR lock_key IN SELECT DISTINCT jsonb_build_array('agent-shift',tutor_id,v->>'session_date')::text
      FROM jsonb_array_elements(affected) v CROSS JOIN LATERAL unnest(public.agent_course_staff_ids(v)) tutor_id ORDER BY 1 LOOP
      IF NOT pg_try_advisory_xact_lock(hashtextextended(lock_key,0)) THEN RETURN jsonb_build_object('error','busy'); END IF;
    END LOOP;
    -- Keep eligible user rows stable until commit (row locks, not a global table lock).
    PERFORM 1 FROM public.users u WHERE u.id IN (
      SELECT unnest(public.agent_course_staff_ids(v)) FROM jsonb_array_elements(affected) v
      UNION SELECT unnest(public.agent_course_staff_ids(proposed_course))
    ) ORDER BY u.id FOR SHARE;
    PERFORM 1 FROM public.branches b WHERE b.id IN (
      SELECT u."branchId" FROM public.users u WHERE u.id IN (
        SELECT unnest(public.agent_course_staff_ids(v)) FROM jsonb_array_elements(affected) v
        UNION SELECT unnest(public.agent_course_staff_ids(proposed_course))
      )
    ) ORDER BY b.id FOR SHARE;
    IF action='edit' AND public.agent_course_snapshot(target)->>'version'<>expected_version THEN RETURN jsonb_build_object('error','conflict'); END IF;
    FOR candidate IN SELECT * FROM jsonb_array_elements(affected)
      UNION ALL SELECT proposed_course WHERE action='create' OR EXISTS(SELECT 1 FROM unnest(assignments) k WHERE proposed_course->k IS DISTINCT FROM current_course->k)
    LOOP
      FOREACH tutor IN ARRAY public.agent_course_staff_ids(candidate) LOOP
        PERFORM 1 FROM public.users u LEFT JOIN public.branches b ON b.id=u."branchId" WHERE u.id=tutor AND public.agent_course_staff_allowed(to_jsonb(u),to_jsonb(b));
        IF NOT FOUND THEN RETURN jsonb_build_object('error','staff'); END IF;
      END LOOP;
    END LOOP;
  END IF;
  all_sessions:=affected;
  SELECT all_sessions||coalesce(jsonb_agg(v),'[]'::jsonb) INTO all_sessions FROM jsonb_array_elements(old_sessions) v
    WHERE NOT EXISTS(SELECT 1 FROM jsonb_array_elements(affected) a WHERE a->>'id'=v->>'id');
  -- Recheck only affected intervals; unrelated historical conflicts do not block a safe edit.
  FOR candidate IN SELECT * FROM jsonb_array_elements(affected) LOOP
    staff_ids:=public.agent_course_staff_ids(candidate);
    IF EXISTS(SELECT 1 FROM jsonb_array_elements(all_sessions) v WHERE v->>'id'<>candidate->>'id' AND v->>'session_date'=candidate->>'session_date') THEN RETURN jsonb_build_object('error','overlap'); END IF;
    IF cardinality(staff_ids)=0 THEN CONTINUE; END IF;
    FOR other IN
      SELECT jsonb_build_object('id',s.id,'session_date',s.session_date,'start_time',s.start_time,'end_time',s.end_time,
        'main_tutor_id',s.main_tutor_id,'main_tutor_status',s.main_tutor_status,'assistant_tutor_id',s.assistant_tutor_id,
        'assistant_tutor_status',s.assistant_tutor_status,'assistant_tutors',s.assistant_tutors)
      FROM public.school_course_sessions s WHERE s.session_date=candidate->>'session_date'
        AND s.course_id<>target
      UNION ALL SELECT v FROM jsonb_array_elements(all_sessions) v WHERE v->>'id'<>candidate->>'id' AND v->>'session_date'=candidate->>'session_date'
    LOOP
      other_staff:=public.agent_course_staff_ids(other);
      IF other_staff IS NULL THEN RETURN jsonb_build_object('error','overlap_uncertain'); END IF;
      IF cardinality(other_staff)=0 THEN CONTINUE; END IF;
      IF coalesce(other->>'start_time','')!~'^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]{1,6})?)?$'
        OR coalesce(other->>'end_time','')!~'^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]{1,6})?)?$' THEN
        IF staff_ids && other_staff THEN RETURN jsonb_build_object('error','overlap_uncertain'); END IF;
        CONTINUE;
      END IF;
      IF (other->>'start_time')::time>=(candidate->>'end_time')::time OR (other->>'end_time')::time<=(candidate->>'start_time')::time THEN CONTINUE; END IF;
      IF EXISTS(SELECT 1 FROM unnest(other_staff) x WHERE NOT EXISTS(SELECT 1 FROM public.users u WHERE u.id=x)) THEN RETURN jsonb_build_object('error','overlap_uncertain'); END IF;
      IF staff_ids && other_staff THEN RETURN jsonb_build_object('error','overlap'); END IF;
    END LOOP;
    IF EXISTS(SELECT 1 FROM public.tutor_shifts s WHERE s.tutor_id=ANY(staff_ids) AND s.shift_date=(candidate->>'session_date')::date AND s.status='approved'
      AND (coalesce(nullif(s.approved_start_time,''),s.available_start_time,'')!~'^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]{1,6})?)?$'
        OR coalesce(nullif(s.approved_end_time,''),s.available_end_time,'')!~'^([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9](\.[0-9]{1,6})?)?$')) THEN RETURN jsonb_build_object('error','overlap_uncertain'); END IF;
    IF EXISTS(SELECT 1 FROM public.tutor_shifts s WHERE s.tutor_id=ANY(staff_ids) AND s.shift_date=(candidate->>'session_date')::date AND s.status='approved'
      AND coalesce(nullif(s.approved_start_time,''),s.available_start_time)::time<(candidate->>'end_time')::time
      AND coalesce(nullif(s.approved_end_time,''),s.available_end_time)::time>(candidate->>'start_time')::time) THEN RETURN jsonb_build_object('error','overlap'); END IF;
  END LOOP;
  IF action='edit' AND proposed_course=current_course AND jsonb_array_length(affected)=0 THEN RETURN jsonb_build_object('error','no_changes'); END IF;
  -- Recheck the clock after locks/reads; a lesson may have started while waiting.
  now_at:=clock_timestamp();
  IF EXISTS(SELECT 1 FROM jsonb_array_elements(affected) v WHERE public.agent_course_protected(v-evidence_fields,now_at)) THEN RETURN jsonb_build_object('error','protected'); END IF;
  IF p_mode='validate' THEN RETURN jsonb_build_object('valid',true,'courseId',target,'version',expected_version,'changedSessions',jsonb_array_length(affected)); END IF;
  -- Explicit fixed identifier lists are the only dynamic SQL; caller keys never become identifiers.
  SELECT string_agg(format('%I',k),','),string_agg(format('%1$I=x.%1$I',k),',') INTO columns_sql,setters_sql FROM unnest(course_fields) k;
  IF action='create' THEN
    EXECUTE format('INSERT INTO public.school_courses(id,%s,created_at,created_by) SELECT id,%s,created_at,created_by FROM jsonb_populate_record(NULL::public.school_courses,$1)',columns_sql,columns_sql) USING proposed_course;
  ELSE
    EXECUTE format('UPDATE public.school_courses c SET %s FROM jsonb_populate_record(NULL::public.school_courses,$1) x WHERE c.id=$2',setters_sql) USING proposed_course,target;
  END IF;
  GET DIAGNOSTICS changed=ROW_COUNT; IF changed<>1 THEN RAISE EXCEPTION 'Course write not confirmed'; END IF;
  SELECT string_agg(format('%I',k),','),string_agg(format('%1$I=x.%1$I',k),',') INTO columns_sql,setters_sql FROM unnest(session_fields) k;
  FOR candidate IN SELECT * FROM jsonb_array_elements(affected) LOOP
    IF EXISTS(SELECT 1 FROM public.school_course_sessions WHERE id=candidate->>'id') THEN
      EXECUTE format('UPDATE public.school_course_sessions s SET %s FROM jsonb_populate_record(NULL::public.school_course_sessions,$1) x WHERE s.id=$2 AND s.course_id=$3',setters_sql) USING candidate,candidate->>'id',target;
    ELSE
      EXECUTE format('INSERT INTO public.school_course_sessions(id,%s) SELECT id,%s FROM jsonb_populate_record(NULL::public.school_course_sessions,$1)',columns_sql,columns_sql) USING candidate;
    END IF;
    GET DIAGNOSTICS changed=ROW_COUNT; IF changed<>1 THEN RAISE EXCEPTION 'Session write not confirmed'; END IF;
  END LOOP;
  INSERT INTO public.agent_review_events(kind,record_id,version,branch_id,key_id,owner_id,action,decision_hash,previous_status,result_status)
    VALUES('courses',target,expected_version,owner_branch,p_key,p_owner,action,decision_hash,CASE action WHEN 'create' THEN 'new' ELSE 'existing' END,'saved') RETURNING * INTO event;
  RETURN jsonb_build_object('confirmed',true,'replayed',false,'courseId',target,'version',event.version,'action',event.action,'decidedAt',event.decided_at);
END $$;

REVOKE ALL ON FUNCTION public.agent_course_date(text),public.agent_course_staff_ids(jsonb),public.agent_course_staff_allowed(jsonb,jsonb),
  public.agent_course_protected(jsonb,timestamptz),public.agent_course_row_valid(jsonb,boolean),public.agent_course_snapshot(text),
  public.agent_master_courses(uuid,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.agent_course_date(text),public.agent_course_staff_ids(jsonb),public.agent_course_staff_allowed(jsonb,jsonb),
  public.agent_course_protected(jsonb,timestamptz),public.agent_course_row_valid(jsonb,boolean),public.agent_course_snapshot(text),
  public.agent_master_courses(uuid,text,text,jsonb) TO service_role;

ALTER TABLE public.agent_access_keys ADD CONSTRAINT agent_access_keys_scopes_courses
  CHECK(cardinality(scopes) BETWEEN 1 AND 27 AND scopes <@ ARRAY[
    'directory:read','inventory:read','courses:read','attendance:read','shifts:read','requests:read','progress:write','shifts:write','requests:write',
    'accounts:read','accounts:write','certificates:read','certificates:write','exams:read','exams:write','parts:write','expenses:read','expenses:write','course-checkin:write',
    'applications-review:read','applications-review:write','expenses-review:read','expenses-review:write','shifts-review:read','shifts-review:write',
    'courses-manage:read','courses-manage:write']::text[]) NOT VALID;
ALTER TABLE public.agent_access_keys VALIDATE CONSTRAINT agent_access_keys_scopes_courses;
ALTER TABLE public.agent_access_keys DROP CONSTRAINT agent_access_keys_scopes_check;
ALTER TABLE public.agent_access_keys RENAME CONSTRAINT agent_access_keys_scopes_courses TO agent_access_keys_scopes_check;
COMMIT;
