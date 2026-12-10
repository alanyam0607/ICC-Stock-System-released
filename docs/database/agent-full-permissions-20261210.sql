-- Full Agent API Permissions & Modules Upgrade (2026-12-10)
-- Additive, idempotent, service_role-only transactional RPCs and scope upgrades.
-- Keeps token_sha256 and password_fingerprint untouched on all existing personal keys.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- 1. Upgrade agent_access_keys scopes CHECK constraint to all 45 scopes
ALTER TABLE public.agent_access_keys ADD CONSTRAINT agent_access_keys_scopes_full_v2
  CHECK (
    cardinality(scopes) BETWEEN 1 AND 45
    AND scopes <@ ARRAY[
      'directory:read','inventory:read','stock-ledger:read','stock-ledger-all:read',
      'stock-restock:write','stock-adjust:write','stock-transfer:write','sales:write',
      'courses:read','attendance:read','shifts:read','requests:read',
      'distributions:read','distributions:write','competitions:read','competitions:write',
      'demo-assets:read','demo-assets:write','progress:write','shifts:write',
      'branch-shifts:write','requests:write','hq-applications:write',
      'accounts:read','accounts:write','certificates:read','certificates:write',
      'exams:read','exams:write','parts:write','expenses:read','expenses:write',
      'course-checkin:write','my-course-leave:write',
      'applications-review:read','applications-review:write',
      'expenses-review:read','expenses-review:write',
      'shifts-review:read','shifts-review:write',
      'competitions-review:read','competitions-review:write',
      'courses-manage:read','courses-manage:write','course-leave:write'
    ]::text[]
  ) NOT VALID;
ALTER TABLE public.agent_access_keys VALIDATE CONSTRAINT agent_access_keys_scopes_full_v2;
ALTER TABLE public.agent_access_keys DROP CONSTRAINT IF EXISTS agent_access_keys_scopes_check;
ALTER TABLE public.agent_access_keys RENAME CONSTRAINT agent_access_keys_scopes_full_v2 TO agent_access_keys_scopes_check;

-- 2. Append-only idempotency receipt table for all Agent transactional workflows
CREATE TABLE IF NOT EXISTS public.agent_workflow_events (
  key_id uuid NOT NULL,
  workflow text NOT NULL CHECK (length(btrim(workflow)) BETWEEN 1 AND 64),
  idempotency_hash text NOT NULL CHECK (idempotency_hash ~ '^[a-f0-9]{64}$'),
  owner_id text NOT NULL,
  intent_hash text NOT NULL CHECK (intent_hash ~ '^[a-f0-9]{64}$'),
  receipt jsonb NOT NULL CHECK (jsonb_typeof(receipt) = 'object'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (key_id, workflow, idempotency_hash)
);
ALTER TABLE public.agent_workflow_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.agent_workflow_events FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON public.agent_workflow_events TO service_role;
COMMENT ON TABLE public.agent_workflow_events IS
  'Immutable idempotency receipts for Agent API workflows. Never stores raw credentials or bearer tokens.';

-- 3. Upgrade agent_application_action_events + agent_master_application_action (distribute + ship)
ALTER TABLE public.agent_application_action_events
  ADD COLUMN IF NOT EXISTS distribution_ids text[] NOT NULL DEFAULT ARRAY[]::text[];
ALTER TABLE public.agent_application_action_events
  ADD COLUMN IF NOT EXISTS movement_ids text[] NOT NULL DEFAULT ARRAY[]::text[];
ALTER TABLE public.agent_application_action_events
  ADD COLUMN IF NOT EXISTS tracking_number text;
ALTER TABLE public.agent_application_action_events
  DROP CONSTRAINT IF EXISTS agent_application_action_events_action_check;
ALTER TABLE public.agent_application_action_events
  ADD CONSTRAINT agent_application_action_events_action_check
  CHECK (action IN ('confirm_payment','fill_credentials','distribute','ship'));

CREATE OR REPLACE FUNCTION public.agent_master_application_action(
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
  owner_login text;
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
  distribution_rows jsonb := '[]'::jsonb;
  distribution_ids text[] := ARRAY[]::text[];
  distribution_row jsonb;
  distribution_expected jsonb;
  distribution_stored jsonb;
  distribution_id text;
  distribution_item text;
  distribution_qty integer;
  distribution_date text;
  distribution_timestamp text;
  distribution_student text;
  distribution_remarks text;
  distribution_user text;
  distribution_pass text;
  requested_qty bigint;
  confirmed_qty bigint;
  read_rows jsonb;
  warehouse_ids jsonb;
  supplier_branch text;
  supplier_is_warehouse boolean := false;
  ship_tracking text := NULL;
  ship_movement_ids text[] := ARRAY[]::text[];
  ship_item_category text;
  branch_lock_id text;
  src_qty integer;
  dst_qty integer;
  src_after integer;
  dst_after integer;
  mov_out_id text;
  mov_in_id text;
  trim_chars text := E' \t\n\r\f' || chr(11) || U&'\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
BEGIN
  IF jsonb_typeof(p_query) IS DISTINCT FROM 'object' OR octet_length(p_query::text)>4096
    OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_query) AS k
      WHERE k NOT IN ('recordId','branchId','status','type','limit','offset')) THEN
    RETURN jsonb_build_object('error','invalid');
  END IF;
  SELECT u."branchId",b.type,u.username,k.grant_snapshot,k.scopes
    INTO owner_branch,owner_branch_type,owner_login,grants,scopes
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
  SELECT coalesce(jsonb_agg(b.id ORDER BY b.id),'[]'::jsonb) INTO warehouse_ids
    FROM public.branches b WHERE b.type='warehouse';

  IF p_version IS NULL THEN
    IF p_hash IS NOT NULL OR p_action IS NOT NULL OR p_patch IS NOT NULL OR p_idempotency_key IS NOT NULL THEN
      RETURN jsonb_build_object('error','invalid');
    END IF;
    result := public.agent_master_review(p_key,p_owner,'applications',p_query);
    IF result ? 'error' THEN RETURN result; END IF;
    WITH page AS (
      SELECT value, ordinality, value->'record'->>'id' AS id,
        value->'record'->>'type' IN ('Account','Certificate','Exam')
          AND value->'record'->>'status'='Partially Confirmed' AS eligible
      FROM jsonb_array_elements(result->'rows') WITH ORDINALITY
    ), candidates AS (
      SELECT id FROM page WHERE eligible
    ), dispatched AS (
      SELECT e.record_id AS id FROM public.agent_application_action_events e
        JOIN candidates c ON c.id=e.record_id WHERE e.action='distribute'
      UNION SELECT d.application_id FROM public.distribution_records d JOIN candidates c ON c.id=d.application_id
      UNION SELECT d."orderId" FROM public.distribution_records d JOIN candidates c ON c.id=d."orderId"
    )
    SELECT coalesce(jsonb_agg(r.value || jsonb_build_object('distributionBlocked',
      NOT r.eligible OR r.id IN (SELECT id FROM dispatched)) ORDER BY r.ordinality),'[]'::jsonb)
      INTO read_rows FROM page r;
    RETURN result || jsonb_build_object('rows',read_rows,'isHeadOfficeMaster',owner_branch_type='main',
      'reviewerBranchId',owner_branch,'warehouseBranchIds',warehouse_ids);
  END IF;

  IF owner_branch_type IS DISTINCT FROM 'main' THEN RETURN jsonb_build_object('error','forbidden'); END IF;
  IF EXISTS(SELECT 1 FROM jsonb_object_keys(p_query) AS k WHERE k NOT IN ('recordId','branchId'))
    OR jsonb_typeof(p_query->'recordId') IS DISTINCT FROM 'string'
    OR jsonb_typeof(p_query->'branchId') IS DISTINCT FROM 'string'
    OR length(target) NOT BETWEEN 1 AND 200 OR target<>btrim(target,trim_chars) OR target='*' OR target~'[[:cntrl:]]'
    OR length(school) NOT BETWEEN 1 AND 200 OR school<>btrim(school,trim_chars) OR school='*' OR school~'[[:cntrl:]]'
    OR p_version !~ '^[a-f0-9]{64}$' OR p_hash IS NULL OR p_hash !~ '^[a-f0-9]{64}$'
    OR p_action IS NULL OR p_action NOT IN ('confirm_payment','fill_credentials','distribute','ship')
    OR p_idempotency_key IS NULL OR p_idempotency_key !~ '^[A-Za-z0-9_-]{16,128}$' THEN
    RETURN jsonb_build_object('error','invalid');
  END IF;
  IF p_patch IS NOT NULL AND (jsonb_typeof(p_patch) IS DISTINCT FROM 'object' OR octet_length(p_patch::text)>65536) THEN
    RETURN jsonb_build_object('error','invalid');
  END IF;
  key_hash := encode(sha256(convert_to(p_idempotency_key,'UTF8')),'hex');
  IF p_patch IS NOT NULL THEN
    supplied_patch_hash := encode(sha256(convert_to(jsonb_build_array(p_idempotency_key,p_patch)::text,'UTF8')),'hex');
    IF NOT pg_try_advisory_xact_lock(hashtextextended(
      jsonb_build_array('agent-application-action',p_key,key_hash)::text,0)) THEN
      RETURN jsonb_build_object('error','busy');
    END IF;
  END IF;
  SELECT * INTO receipt FROM public.agent_application_action_events
    WHERE key_id=p_key AND idempotency_hash=key_hash;
  IF FOUND THEN
    IF receipt.owner_id IS DISTINCT FROM p_owner OR receipt.record_id IS DISTINCT FROM target
      OR receipt.branch_id IS DISTINCT FROM school
      OR (receipt.destination_branch_id IS DISTINCT FROM owner_branch
        AND NOT EXISTS(SELECT 1 FROM public.branches b WHERE b.id=receipt.destination_branch_id AND b.type='warehouse'))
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
    supplier_branch := before_row->>'toBranchId';
    SELECT EXISTS(SELECT 1 FROM public.branches b WHERE b.id=supplier_branch AND b.type='warehouse')
      INTO supplier_is_warehouse;
    IF supplier_branch IS DISTINCT FROM owner_branch
      AND NOT (before_row->>'type'='Material' AND supplier_is_warehouse) THEN
      RETURN jsonb_build_object('error','forbidden');
    END IF;
    PERFORM 1 FROM public.branches b WHERE b.id=school FOR SHARE;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','conflict'); END IF;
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
    distribution_timestamp := to_char(clock_timestamp(),'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');

    IF p_action='confirm_payment' THEN
      new_status := CASE WHEN before_row->>'type'='TQUK' THEN 'Confirmed' ELSE 'Partially Confirmed' END;
      IF before_row->>'status' IS DISTINCT FROM 'Pending Payment'
        OR p_patch IS DISTINCT FROM jsonb_build_object('status',new_status) THEN
        RETURN jsonb_build_object('error','invalid');
      END IF;
    ELSIF p_action='fill_credentials' THEN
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
    ELSIF p_action='distribute' THEN
      new_status := 'Shipped';
      IF before_row->>'type' NOT IN ('Account','Certificate','Exam')
        OR before_row->>'status' IS DISTINCT FROM 'Partially Confirmed' THEN
        RETURN jsonb_build_object('error','distribution_unavailable');
      END IF;
      IF p_patch IS DISTINCT FROM jsonb_build_object('status','Shipped') THEN
        RETURN jsonb_build_object('error','invalid');
      END IF;
      IF EXISTS(SELECT 1 FROM public.agent_application_action_events e WHERE e.record_id=target AND e.action='distribute')
        OR EXISTS(SELECT 1 FROM public.distribution_records d WHERE d.application_id=target OR d."orderId"=target) THEN
        RETURN jsonb_build_object('error','already_distributed');
      END IF;
      item_index := 0;
      FOR original_item IN SELECT value FROM jsonb_array_elements(new_items) LOOP
        IF before_row->>'type'='Account' THEN
          FOREACH credential_field IN ARRAY ARRAY['accountUser','accountPass'] LOOP
            existing_value := original_item->>credential_field;
            IF jsonb_typeof(original_item->credential_field) IS DISTINCT FROM 'string'
              OR nullif(btrim(existing_value,trim_chars),'') IS NULL THEN
              RETURN jsonb_build_object('error','credentials_incomplete');
            END IF;
          END LOOP;
        END IF;
        distribution_item := original_item->>'itemId';
        IF jsonb_typeof(original_item->'itemId') IS DISTINCT FROM 'string'
          OR length(distribution_item) NOT BETWEEN 1 AND 200 OR distribution_item='*'
          OR distribution_item<>btrim(distribution_item,trim_chars) OR distribution_item~'[[:cntrl:]]' THEN
          RETURN jsonb_build_object('error','distribution_unavailable');
        END IF;
        PERFORM 1 FROM public.inventory_items i WHERE i.id=distribution_item FOR SHARE;
        IF NOT FOUND THEN RETURN jsonb_build_object('error','distribution_unavailable'); END IF;
        requested_qty := 0; confirmed_qty := 0;
        FOREACH credential_field IN ARRAY ARRAY['requestedQty','confirmedQty'] LOOP
          IF original_item ? credential_field AND jsonb_typeof(original_item->credential_field)<>'null' THEN
            IF jsonb_typeof(original_item->credential_field) IS DISTINCT FROM 'number'
              OR original_item->>credential_field !~ '^(0|[1-9][0-9]{0,9})$'
              OR (original_item->>credential_field)::bigint>2147483647 THEN
              RETURN jsonb_build_object('error','distribution_unavailable');
            END IF;
            IF credential_field='requestedQty' THEN requested_qty := (original_item->>credential_field)::bigint;
            ELSE confirmed_qty := (original_item->>credential_field)::bigint; END IF;
          END IF;
        END LOOP;
        distribution_qty := CASE WHEN confirmed_qty>0 THEN confirmed_qty WHEN requested_qty>0 THEN requested_qty ELSE 1 END;
        IF original_item ? 'studentName' AND jsonb_typeof(original_item->'studentName') NOT IN ('null','string')
          OR original_item ? 'expectedDate' AND jsonb_typeof(original_item->'expectedDate') NOT IN ('null','string')
          OR original_item ? 'metaDate' AND jsonb_typeof(original_item->'metaDate') NOT IN ('null','string') THEN
          RETURN jsonb_build_object('error','distribution_unavailable');
        END IF;
        distribution_student := coalesce(nullif(btrim(coalesce(original_item->>'studentName',''),trim_chars),''),'未填姓名');
        IF before_row->>'type'='Exam' THEN
          distribution_date := coalesce(nullif(original_item->>'metaDate',''),nullif(original_item->>'expectedDate',''),'未定');
          distribution_remarks := CASE
            WHEN nullif(btrim(coalesce(original_item->>'courseName',''),trim_chars),'') IS NOT NULL
            THEN '考試課程: ' || btrim(original_item->>'courseName',trim_chars)
            ELSE NULL END;
        ELSE
          distribution_date := coalesce(nullif(original_item->>'expectedDate',''),'未定');
          distribution_remarks := NULL;
        END IF;
        IF distribution_date ~ '^[0-9]{2}/[0-9]{2}/[0-9]{4}$' THEN
          distribution_date := to_char(make_date(substr(distribution_date,7,4)::integer,
            substr(distribution_date,4,2)::integer,substr(distribution_date,1,2)::integer),'YYYY-MM-DD');
        END IF;
        distribution_user := CASE WHEN before_row->>'type'='Account'
          THEN original_item->>'accountUser'
          ELSE nullif(btrim(coalesce(original_item->>'accountUser',''),trim_chars),'') END;
        distribution_pass := CASE WHEN before_row->>'type'='Account' THEN original_item->>'accountPass' ELSE NULL END;
        distribution_id := 'AGENT-DIST-' || encode(sha256(convert_to(jsonb_build_array(target,item_index)::text,'UTF8')),'hex');
        distribution_ids := array_append(distribution_ids,distribution_id);
        distribution_row := jsonb_build_object('id',distribution_id,'studentName',distribution_student,
          'orderId',target,'item_id',distribution_item,'branch_id',school,'qty',distribution_qty,
          'status','Pending','created_at',distribution_timestamp,'application_id',target,
          'expected_date',distribution_date,'account_user',distribution_user,'account_pass',distribution_pass,
          'remarks',distribution_remarks);
        distribution_rows := distribution_rows || jsonb_build_array(distribution_row);
        item_index := item_index+1;
      END LOOP;
      INSERT INTO public.distribution_records
        SELECT * FROM jsonb_populate_recordset(NULL::public.distribution_records,distribution_rows);
      GET DIAGNOSTICS changed=ROW_COUNT;
      IF changed<>cardinality(distribution_ids) THEN RAISE EXCEPTION 'Distribution rows were not confirmed'; END IF;
      SELECT jsonb_agg(to_jsonb(d) ORDER BY d.id) INTO distribution_stored
        FROM public.distribution_records d WHERE d.id=ANY(distribution_ids);
      SELECT jsonb_agg(to_jsonb(d) ORDER BY d.id) INTO distribution_expected
        FROM jsonb_populate_recordset(NULL::public.distribution_records,distribution_rows) d;
      IF distribution_stored IS DISTINCT FROM distribution_expected THEN RAISE EXCEPTION 'Distribution rows differed from the protected snapshot'; END IF;
    ELSE
      -- p_action = 'ship' (Material or Part)
      new_status := 'Shipped';
      IF before_row->>'type' NOT IN ('Material','Part')
        OR before_row->>'status' IS DISTINCT FROM 'Partially Confirmed' THEN
        RETURN jsonb_build_object('error','ship_unavailable');
      END IF;
      IF p_patch->>'status' IS DISTINCT FROM 'Shipped'
        OR EXISTS(SELECT 1 FROM jsonb_object_keys(p_patch) k WHERE k NOT IN ('status','trackingNumber')) THEN
        RETURN jsonb_build_object('error','invalid');
      END IF;
      IF p_patch ? 'trackingNumber' THEN
        IF jsonb_typeof(p_patch->'trackingNumber') IS DISTINCT FROM 'string'
          OR length(btrim(p_patch->>'trackingNumber',trim_chars)) NOT BETWEEN 1 AND 100
          OR p_patch->>'trackingNumber' ~ '[[:cntrl:]]' THEN
          RETURN jsonb_build_object('error','invalid');
        END IF;
        ship_tracking := btrim(p_patch->>'trackingNumber',trim_chars);
      END IF;
      IF before_row->>'type'='Material' THEN
        IF supplier_branch IS NULL OR supplier_branch=school THEN
          RETURN jsonb_build_object('error','ship_unavailable');
        END IF;
        PERFORM 1 FROM public.branches b WHERE b.id IN (supplier_branch,school) ORDER BY b.id FOR SHARE;
        FOR original_item IN SELECT value FROM jsonb_array_elements(new_items) LOOP
          IF coalesce((original_item->>'isNonStock')::boolean,false) THEN CONTINUE; END IF;
          distribution_item := original_item->>'itemId';
          IF jsonb_typeof(original_item->'itemId') IS DISTINCT FROM 'string'
            OR length(distribution_item) NOT BETWEEN 1 AND 200 THEN
            RETURN jsonb_build_object('error','ship_unavailable');
          END IF;
          SELECT i.category INTO ship_item_category FROM public.inventory_items i WHERE i.id=distribution_item FOR SHARE;
          IF NOT FOUND THEN RETURN jsonb_build_object('error','ship_unavailable'); END IF;
          IF ship_item_category IN ('Account','Certificate','Exam','Non-Stock','Part') THEN CONTINUE; END IF;
          requested_qty := 0; confirmed_qty := 0;
          FOREACH credential_field IN ARRAY ARRAY['requestedQty','confirmedQty'] LOOP
            IF original_item ? credential_field AND jsonb_typeof(original_item->credential_field)='number' THEN
              IF credential_field='requestedQty' THEN requested_qty := (original_item->>credential_field)::bigint;
              ELSE confirmed_qty := (original_item->>credential_field)::bigint; END IF;
            END IF;
          END LOOP;
          distribution_qty := CASE WHEN confirmed_qty>0 THEN confirmed_qty WHEN requested_qty>0 THEN requested_qty ELSE 0 END;
          IF distribution_qty <= 0 THEN CONTINUE; END IF;
          -- Deterministic branch lock order to avoid deadlocks
          FOR branch_lock_id IN SELECT unnest(ARRAY[supplier_branch,school]) AS bid ORDER BY 1 LOOP
            PERFORM 1 FROM public.stocks s WHERE s.branch_id=branch_lock_id AND s.item_id=distribution_item FOR UPDATE;
          END LOOP;
          SELECT s.quantity INTO src_qty FROM public.stocks s WHERE s.branch_id=supplier_branch AND s.item_id=distribution_item;
          IF FOUND THEN
            src_after := src_qty - distribution_qty;
            UPDATE public.stocks SET quantity=src_after WHERE branch_id=supplier_branch AND item_id=distribution_item;
          ELSE
            src_after := -distribution_qty;
            INSERT INTO public.stocks(branch_id,item_id,quantity,min_threshold,is_threshold_enabled)
              VALUES(supplier_branch,distribution_item,src_after,10,true);
          END IF;
          SELECT s.quantity INTO dst_qty FROM public.stocks s WHERE s.branch_id=school AND s.item_id=distribution_item;
          IF FOUND THEN
            dst_after := dst_qty + distribution_qty;
            UPDATE public.stocks SET quantity=dst_after WHERE branch_id=school AND item_id=distribution_item;
          ELSE
            dst_after := distribution_qty;
            INSERT INTO public.stocks(branch_id,item_id,quantity,min_threshold,is_threshold_enabled)
              VALUES(school,distribution_item,dst_after,10,true);
          END IF;
          mov_out_id := 'MOV-AGENT-SHIP-OUT-' || gen_random_uuid()::text;
          mov_in_id := 'MOV-AGENT-SHIP-IN-' || gen_random_uuid()::text;
          INSERT INTO public.stock_movements(id,date,type,change,operator,note,result_qty,branch_id,item_id)
            VALUES(mov_out_id,distribution_timestamp,'Transfer Out',-distribution_qty,owner_login,
              '[Agent API ship] ' || target || ' -> ' || school,src_after,supplier_branch,distribution_item);
          INSERT INTO public.stock_movements(id,date,type,change,operator,note,result_qty,branch_id,item_id)
            VALUES(mov_in_id,distribution_timestamp,'Transfer In',distribution_qty,owner_login,
              '[Agent API ship] ' || target || ' <- ' || supplier_branch,dst_after,school,distribution_item);
          ship_movement_ids := array_append(array_append(ship_movement_ids,mov_out_id),mov_in_id);
        END LOOP;
      END IF;
    END IF;

    expected_row := before_row || jsonb_build_object('status',new_status,'items',new_items)
      || CASE WHEN p_action IN ('distribute','ship') THEN jsonb_build_object('shippedAt',distribution_timestamp) ELSE '{}'::jsonb END
      || CASE WHEN p_action='ship' AND ship_tracking IS NOT NULL THEN jsonb_build_object('tracking_number',ship_tracking) ELSE '{}'::jsonb END;
    UPDATE public.applications SET status=new_status,items=new_items,
      "shippedAt"=CASE WHEN p_action IN ('distribute','ship') THEN distribution_timestamp ELSE "shippedAt" END,
      tracking_number=CASE WHEN p_action='ship' AND ship_tracking IS NOT NULL THEN ship_tracking ELSE tracking_number END
      WHERE id=target AND "fromBranchId"=school;
    GET DIAGNOSTICS changed=ROW_COUNT;
    IF changed<>1 THEN RAISE EXCEPTION 'Application action was not confirmed'; END IF;
    SELECT to_jsonb(a) INTO stored_row FROM public.applications a WHERE a.id=target;
    IF stored_row IS DISTINCT FROM expected_row THEN RAISE EXCEPTION 'Application action differed from the protected snapshot'; END IF;
    INSERT INTO public.agent_application_action_events(key_id,idempotency_hash,owner_id,record_id,branch_id,
      destination_branch_id,version,action,decision_hash,patch_hash,previous_status,result_status,distribution_ids,movement_ids,tracking_number)
      VALUES(p_key,key_hash,p_owner,target,school,supplier_branch,p_version,p_action,p_hash,supplied_patch_hash,
        before_row->>'status',new_status,distribution_ids,ship_movement_ids,ship_tracking) RETURNING * INTO receipt;
    IF NOT FOUND THEN RAISE EXCEPTION 'Application action receipt was not confirmed'; END IF;
  END IF;

  RETURN jsonb_build_object('confirmed',true,'replayed',replay,'recordId',receipt.record_id,
    'branchId',receipt.branch_id,'action',receipt.action,'status',receipt.result_status,
    'decidedAt',receipt.decided_at,'version',receipt.version,'hash',receipt.decision_hash,
    'idempotencyKey',p_idempotency_key)
    || CASE WHEN receipt.action='distribute' THEN
      jsonb_build_object('distributionCount',cardinality(receipt.distribution_ids),'distributionIds',to_jsonb(receipt.distribution_ids))
      ELSE '{}'::jsonb END
    || CASE WHEN receipt.action='ship' THEN
      jsonb_build_object('movementIds',to_jsonb(receipt.movement_ids))
      || CASE WHEN receipt.tracking_number IS NOT NULL THEN jsonb_build_object('trackingNumber',receipt.tracking_number) ELSE '{}'::jsonb END
      ELSE '{}'::jsonb END;
EXCEPTION WHEN OTHERS THEN
  IF p_action='distribute' THEN
    RETURN jsonb_build_object('error','distribution_unavailable');
  ELSIF p_action='ship' THEN
    RETURN jsonb_build_object('error','ship_unavailable');
  END IF;
  RAISE;
END;
$$;
REVOKE ALL ON FUNCTION public.agent_master_application_action(uuid,text,jsonb,text,text,text,jsonb,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.agent_master_application_action(uuid,text,jsonb,text,text,text,jsonb,text) TO service_role;

-- Prevent duplicate distribution inserts from stale Portal tabs after atomic Agent dispatch
CREATE OR REPLACE FUNCTION public.agent_account_distribution_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = '' SET lock_timeout = '3s'
AS $$
DECLARE linked_id text;
BEGIN
  FOR linked_id IN SELECT a.id FROM public.applications a
    WHERE a.type IN ('Account','Certificate','Exam') AND (a.id=NEW.application_id OR a.id=NEW."orderId")
    ORDER BY a.id FOR UPDATE LOOP
    IF EXISTS(SELECT 1 FROM public.agent_application_action_events e
      WHERE e.record_id=linked_id AND e.action='distribute') THEN
      RAISE EXCEPTION USING ERRCODE='23505', MESSAGE='Application has already been distributed';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.agent_account_distribution_guard() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS agent_account_distribution_guard ON public.distribution_records;
CREATE TRIGGER agent_account_distribution_guard BEFORE INSERT ON public.distribution_records
FOR EACH ROW EXECUTE FUNCTION public.agent_account_distribution_guard();

-- 4. Staff workflow RPC: my_lesson_leave, withdraw_my_shift, review_branch_shift, review_hq_application
CREATE OR REPLACE FUNCTION public.agent_staff_workflow_action(
  p_key uuid, p_owner text, p_mode text, p_args jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = '' SET timezone = 'UTC' SET lock_timeout = '3s' SET statement_timeout = '12s'
AS $$
DECLARE
  owner_role text;
  owner_branch text;
  owner_branch_type text;
  owner_username text;
  owner_full_name text;
  owner_tutor_id text;
  grants jsonb;
  scopes text[];
  req_key text := p_args->>'idempotencyKey';
  key_hash text;
  intent_hash text;
  wf_name text;
  prior public.agent_workflow_events%ROWTYPE;
  receipt jsonb;
  stamp text := to_char(clock_timestamp(),'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  session_row jsonb;
  assistants jsonb;
  orig_assistants jsonb;
  main_match boolean := false;
  asst_match_idx integer := NULL;
  asst_match_count integer := 0;
  matched_role text;
  legacy_asst_match boolean := false;
  cur_status text;
  shift_row public.tutor_shifts%ROWTYPE;
  branch_ids jsonb;
  user_ids jsonb;
  final_note text;
  reviewer_name text;
  new_status text;
  app_row public.applications%ROWTYPE;
  is_all_electronic boolean;
  ref_val text;
  updated_items jsonb;
  changed integer;
BEGIN
  IF p_key IS NULL OR p_owner IS NULL OR p_mode NOT IN ('my_lesson_leave','withdraw_my_shift','review_branch_shift','review_hq_application')
    OR jsonb_typeof(p_args) IS DISTINCT FROM 'object' OR octet_length(p_args::text) > 16384
    OR req_key IS NULL OR req_key !~ '^[A-Za-z0-9_-]{16,128}$' THEN
    RETURN jsonb_build_object('error','invalid');
  END IF;

  SELECT u.role, u."branchId", b.type, u.username, coalesce(u.full_name,''), coalesce(u.tutor_id,''), k.grant_snapshot, k.scopes
    INTO owner_role, owner_branch, owner_branch_type, owner_username, owner_full_name, owner_tutor_id, grants, scopes
    FROM public.agent_access_keys k
    JOIN public.users u ON u.id = k.owner_id
    JOIN public.branches b ON b.id = u."branchId"
    WHERE k.id = p_key AND k.owner_id = p_owner AND k.revoked_at IS NULL AND k.expires_at > clock_timestamp()
      AND u.role IN ('master','admin','tutor','trainee')
      AND (k.grant_snapshot->'branchIds') ? u."branchId"
      AND (k.grant_snapshot->'userIds') ? p_owner
    FOR SHARE OF u, k, b;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','forbidden'); END IF;

  wf_name := 'staff_' || p_mode;
  key_hash := encode(sha256(convert_to(req_key,'UTF8')),'hex');
  intent_hash := encode(sha256(convert_to(jsonb_build_array(wf_name, p_owner, p_args - 'reviewedAt')::text,'UTF8')),'hex');

  IF NOT pg_try_advisory_xact_lock(hashtextextended(jsonb_build_array(wf_name, p_key, key_hash)::text, 0)) THEN
    RETURN jsonb_build_object('error','idempotency_conflict');
  END IF;

  SELECT * INTO prior FROM public.agent_workflow_events
    WHERE key_id = p_key AND workflow = wf_name AND idempotency_hash = key_hash;
  IF FOUND THEN
    IF prior.owner_id IS DISTINCT FROM p_owner OR prior.intent_hash IS DISTINCT FROM intent_hash THEN
      RETURN jsonb_build_object('error','idempotency_conflict');
    END IF;
    RETURN prior.receipt || jsonb_build_object('replayed', true);
  END IF;

  IF p_mode = 'my_lesson_leave' THEN
    user_ids := grants->'scopeGrants'->'my-course-leave:write'->'userIds';
    IF NOT ('my-course-leave:write' = ANY(scopes) AND user_ids IS NOT NULL AND (user_ids ? '*' OR user_ids ? p_owner)) THEN
      RETURN jsonb_build_object('error','forbidden');
    END IF;
    SELECT to_jsonb(s) INTO session_row FROM public.school_course_sessions s WHERE s.id = p_args->>'sessionId' FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','missing'); END IF;
    IF public.agent_course_protected(session_row, clock_timestamp()) THEN
      RETURN jsonb_build_object('error','protected');
    END IF;

    IF nullif(btrim(coalesce(session_row->>'main_tutor_id','')),'') IS NOT NULL
      AND lower(btrim(session_row->>'main_tutor_id')) IN (
        lower(btrim(p_owner)),
        nullif(lower(btrim(owner_username)),''),
        nullif(lower(btrim(owner_tutor_id)),'')
      ) THEN
      main_match := true;
    END IF;

    orig_assistants := session_row->'assistant_tutors';
    assistants := orig_assistants;
    IF jsonb_typeof(assistants) = 'string' THEN
      BEGIN assistants := (assistants #>> '{}')::jsonb; EXCEPTION WHEN OTHERS THEN assistants := '[]'::jsonb; END;
    END IF;
    IF jsonb_typeof(assistants) = 'array' AND jsonb_array_length(assistants) > 0 THEN
      SELECT count(*)::int, min((n-1)::int) INTO asst_match_count, asst_match_idx
        FROM jsonb_array_elements(assistants) WITH ORDINALITY x(item, n)
        WHERE nullif(btrim(coalesce(item->>'tutor_id','')),'') IS NOT NULL
          AND lower(btrim(item->>'tutor_id')) IN (
            lower(btrim(p_owner)),
            nullif(lower(btrim(owner_username)),''),
            nullif(lower(btrim(owner_tutor_id)),'')
          );
    ELSIF nullif(btrim(coalesce(session_row->>'assistant_tutor_id','')),'') IS NOT NULL
      AND lower(btrim(session_row->>'assistant_tutor_id')) IN (
        lower(btrim(p_owner)),
        nullif(lower(btrim(owner_username)),''),
        nullif(lower(btrim(owner_tutor_id)),'')
      ) THEN
      legacy_asst_match := true;
      asst_match_count := 1;
    END IF;

    IF p_args ? 'role' THEN
      matched_role := p_args->>'role';
      IF matched_role NOT IN ('main','assistant') THEN RETURN jsonb_build_object('error','invalid'); END IF;
    ELSIF main_match AND asst_match_count > 0 THEN
      RETURN jsonb_build_object('error','ambiguous_role');
    ELSIF main_match THEN
      matched_role := 'main';
    ELSIF asst_match_count > 0 THEN
      matched_role := 'assistant';
    ELSE
      RETURN jsonb_build_object('error','not_assigned');
    END IF;

    IF matched_role = 'main' THEN
      IF NOT main_match THEN RETURN jsonb_build_object('error','not_assigned'); END IF;
      cur_status := coalesce(nullif(lower(btrim(session_row->>'main_tutor_status')),''),'assigned');
      IF cur_status = 'leave_requested' THEN RETURN jsonb_build_object('error','already_requested'); END IF;
      IF cur_status <> 'assigned' THEN RETURN jsonb_build_object('error','not_assigned'); END IF;
      UPDATE public.school_course_sessions SET main_tutor_status = 'leave_requested' WHERE id = p_args->>'sessionId';
    ELSE
      IF asst_match_count <> 1 THEN RETURN jsonb_build_object('error','not_assigned'); END IF;
      IF legacy_asst_match THEN
        cur_status := coalesce(nullif(lower(btrim(session_row->>'assistant_tutor_status')),''),'assigned');
        IF cur_status = 'leave_requested' THEN RETURN jsonb_build_object('error','already_requested'); END IF;
        IF cur_status <> 'assigned' THEN RETURN jsonb_build_object('error','not_assigned'); END IF;
        UPDATE public.school_course_sessions SET assistant_tutor_status = 'leave_requested' WHERE id = p_args->>'sessionId';
      ELSE
        cur_status := coalesce(nullif(lower(btrim(assistants->asst_match_idx->>'status')),''),'assigned');
        IF cur_status = 'leave_requested' THEN RETURN jsonb_build_object('error','already_requested'); END IF;
        IF cur_status <> 'assigned' THEN RETURN jsonb_build_object('error','not_assigned'); END IF;
        assistants := jsonb_set(assistants, ARRAY[asst_match_idx::text, 'status'], '"leave_requested"'::jsonb, true);
        UPDATE public.school_course_sessions
          SET assistant_tutors = CASE WHEN jsonb_typeof(orig_assistants) = 'string' THEN to_jsonb(assistants::text) ELSE assistants END,
              assistant_tutor_status = CASE
                WHEN asst_match_idx = 0 AND (
                  nullif(btrim(coalesce(session_row->>'assistant_tutor_id','')),'') IS NULL
                  OR lower(btrim(session_row->>'assistant_tutor_id')) = 'none'
                  OR lower(btrim(session_row->>'assistant_tutor_id')) IN (
                    lower(btrim(p_owner)),
                    nullif(lower(btrim(owner_username)),''),
                    nullif(lower(btrim(owner_tutor_id)),'')
                  )
                ) THEN 'leave_requested'
                ELSE assistant_tutor_status END
          WHERE id = p_args->>'sessionId';
      END IF;
    END IF;
    receipt := jsonb_build_object('confirmed',true,'replayed',false,'sessionId',p_args->>'sessionId',
      'courseId',session_row->>'course_id','role',matched_role,'status','leave_requested','decidedAt',stamp);

  ELSIF p_mode = 'withdraw_my_shift' THEN
    branch_ids := grants->'scopeGrants'->'shifts:write'->'branchIds';
    user_ids := grants->'scopeGrants'->'shifts:write'->'userIds';
    IF NOT ('shifts:write' = ANY(scopes) AND branch_ids IS NOT NULL AND user_ids IS NOT NULL
      AND (user_ids ? '*' OR user_ids ? p_owner)) THEN
      RETURN jsonb_build_object('error','forbidden');
    END IF;
    SELECT * INTO shift_row FROM public.tutor_shifts WHERE id = p_args->>'shiftId' FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','missing'); END IF;
    IF shift_row.tutor_id IS DISTINCT FROM p_owner
      OR NOT (branch_ids ? '*' OR branch_ids ? shift_row.branch_id) THEN
      RETURN jsonb_build_object('error','forbidden');
    END IF;
    IF shift_row.status IS DISTINCT FROM 'pending' THEN
      RETURN jsonb_build_object('error','not_pending');
    END IF;
    DELETE FROM public.tutor_shifts WHERE id = shift_row.id;
    GET DIAGNOSTICS changed = ROW_COUNT;
    IF changed <> 1 THEN RAISE EXCEPTION 'Shift withdrawal not confirmed'; END IF;
    receipt := jsonb_build_object('confirmed',true,'replayed',false,'shiftId',shift_row.id,
      'branchId',shift_row.branch_id,'shiftDate',shift_row.shift_date::text,'status','withdrawn','decidedAt',stamp);

  ELSIF p_mode = 'review_branch_shift' THEN
    branch_ids := grants->'scopeGrants'->'branch-shifts:write'->'branchIds';
    IF owner_role NOT IN ('master','admin')
      OR NOT ('shifts:read' = ANY(scopes) AND 'branch-shifts:write' = ANY(scopes))
      OR branch_ids IS NULL THEN
      RETURN jsonb_build_object('error','forbidden');
    END IF;
    SELECT * INTO shift_row FROM public.tutor_shifts WHERE id = p_args->>'shiftId' FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','missing'); END IF;
    IF NOT (branch_ids ? '*' OR branch_ids ? shift_row.branch_id) THEN
      RETURN jsonb_build_object('error','forbidden');
    END IF;
    IF owner_role <> 'master'
      AND shift_row.branch_id IS DISTINCT FROM owner_branch
      AND NOT (owner_branch IN ('main','fortress-hill') AND shift_row.branch_id IN ('main','fortress-hill')) THEN
      RETURN jsonb_build_object('error','forbidden');
    END IF;
    IF shift_row.status IS DISTINCT FROM 'pending' THEN
      RETURN jsonb_build_object('error','not_pending');
    END IF;
    reviewer_name := coalesce(nullif(btrim(owner_full_name),''), owner_username);
    final_note := replace(coalesce(p_args->>'encodedNoteTemplate',''), '__REVIEWER__', reviewer_name);
    IF p_args->>'action' = 'approve' THEN
      IF p_args->>'approvedStartTime' IS NULL OR p_args->>'approvedEndTime' IS NULL
        OR p_args->>'approvedStartTime' >= p_args->>'approvedEndTime'
        OR p_args->>'approvedWorkType' NOT IN ('teaching','misc','both') THEN
        RETURN jsonb_build_object('error','invalid');
      END IF;
      PERFORM 1 FROM public.tutor_shifts s
        WHERE s.tutor_id = shift_row.tutor_id AND s.shift_date = shift_row.shift_date
          AND s.id <> shift_row.id AND s.status = 'approved'
        ORDER BY s.id FOR UPDATE;
      IF EXISTS (
        SELECT 1 FROM public.tutor_shifts s
        WHERE s.tutor_id = shift_row.tutor_id AND s.shift_date = shift_row.shift_date
          AND s.id <> shift_row.id AND s.status = 'approved'
          AND coalesce(s.approved_start_time, s.available_start_time) < (p_args->>'approvedEndTime')
          AND coalesce(s.approved_end_time, s.available_end_time) > (p_args->>'approvedStartTime')
      ) THEN
        RETURN jsonb_build_object('error','shift_overlap');
      END IF;
      new_status := 'approved';
      UPDATE public.tutor_shifts
        SET status = 'approved',
            approved_start_time = p_args->>'approvedStartTime',
            approved_end_time = p_args->>'approvedEndTime',
            admin_note = final_note,
            updated_at = clock_timestamp(),
            updated_by = owner_username
        WHERE id = shift_row.id;
    ELSIF p_args->>'action' = 'reject' THEN
      new_status := 'declined';
      UPDATE public.tutor_shifts
        SET status = 'declined',
            approved_start_time = NULL,
            approved_end_time = NULL,
            admin_note = final_note,
            updated_at = clock_timestamp(),
            updated_by = owner_username
        WHERE id = shift_row.id;
    ELSE
      RETURN jsonb_build_object('error','invalid');
    END IF;
    receipt := jsonb_build_object('confirmed',true,'replayed',false,'shiftId',shift_row.id,
      'tutorId',shift_row.tutor_id,'branchId',shift_row.branch_id,'status',new_status,'decidedAt',stamp);

  ELSE
    -- review_hq_application
    branch_ids := grants->'scopeGrants'->'hq-applications:write'->'branchIds';
    IF owner_role NOT IN ('master','admin') OR owner_branch_type IS DISTINCT FROM 'main'
      OR NOT ('requests:read' = ANY(scopes) AND 'hq-applications:write' = ANY(scopes))
      OR branch_ids IS NULL OR NOT (branch_ids ? '*' OR branch_ids ? owner_branch) THEN
      RETURN jsonb_build_object('error','forbidden');
    END IF;
    SELECT * INTO app_row FROM public.applications WHERE id = p_args->>'recordId' FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','missing'); END IF;
    IF app_row."fromBranchId" IS DISTINCT FROM owner_branch OR app_row."toBranchId" IS DISTINCT FROM owner_branch THEN
      RETURN jsonb_build_object('error','forbidden');
    END IF;
    IF p_args->>'action' = 'approve' THEN
      IF app_row.status IS DISTINCT FROM 'Pending' THEN
        RETURN jsonb_build_object('error','state_conflict');
      END IF;
      IF jsonb_typeof(app_row.items) IS DISTINCT FROM 'array' OR jsonb_array_length(app_row.items) = 0 THEN
        RETURN jsonb_build_object('error','invalid');
      END IF;
      ref_val := nullif(btrim(coalesce(p_args->>'referenceId','')),'');
      is_all_electronic := app_row.type = 'Certificate'
        AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements(app_row.items) i WHERE (i->>'isPhysical')::boolean IS TRUE);
      IF NOT is_all_electronic AND ref_val IS NULL THEN
        RETURN jsonb_build_object('error','reference_required');
      END IF;
      SELECT jsonb_agg(item || jsonb_build_object('confirmedQty', coalesce((item->>'requestedQty')::int, 1)))
        INTO updated_items
        FROM jsonb_array_elements(app_row.items) item;
      new_status := 'Pending Payment';
      UPDATE public.applications
        SET status = new_status,
            items = updated_items,
            "referenceId" = coalesce(ref_val, "referenceId"),
            reference_id = coalesce(ref_val, reference_id)
        WHERE id = app_row.id;
    ELSIF p_args->>'action' = 'confirm_payment' THEN
      IF app_row.status IS DISTINCT FROM 'Pending Payment' THEN
        RETURN jsonb_build_object('error','state_conflict');
      END IF;
      new_status := CASE WHEN app_row.type = 'TQUK' THEN 'Confirmed' ELSE 'Partially Confirmed' END;
      UPDATE public.applications SET status = new_status WHERE id = app_row.id;
    ELSE
      RETURN jsonb_build_object('error','invalid');
    END IF;
    receipt := jsonb_build_object('confirmed',true,'replayed',false,'recordId',app_row.id,
      'branchId',owner_branch,'action',p_args->>'action','status',new_status,'decidedAt',stamp);
  END IF;

  INSERT INTO public.agent_workflow_events(key_id, workflow, idempotency_hash, owner_id, intent_hash, receipt)
    VALUES(p_key, wf_name, key_hash, p_owner, intent_hash, receipt);
  RETURN receipt;
END;
$$;
REVOKE ALL ON FUNCTION public.agent_staff_workflow_action(uuid,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.agent_staff_workflow_action(uuid,text,text,jsonb) TO service_role;

-- 5. Distribution handover RPC (zero-delta stock movement, auto-completes linked application)
CREATE OR REPLACE FUNCTION public.agent_distribution_handover(
  p_key uuid, p_owner text, p_args jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = '' SET timezone = 'UTC' SET lock_timeout = '3s' SET statement_timeout = '12s'
AS $$
DECLARE
  owner_role text;
  owner_branch text;
  owner_branch_type text;
  owner_username text;
  grants jsonb;
  scopes text[];
  branch_ids jsonb;
  req_key text := p_args->>'idempotencyKey';
  dist_id text := p_args->>'distributionId';
  key_hash text;
  intent_hash text;
  prior public.agent_workflow_events%ROWTYPE;
  dist_row public.distribution_records%ROWTYPE;
  cur_stock integer := 0;
  mov_id text;
  stamp text := to_char(clock_timestamp(),'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  app_completed boolean := false;
  receipt jsonb;
BEGIN
  IF p_key IS NULL OR p_owner IS NULL OR jsonb_typeof(p_args) IS DISTINCT FROM 'object'
    OR dist_id IS NULL OR length(btrim(dist_id)) NOT BETWEEN 1 AND 200
    OR req_key IS NULL OR req_key !~ '^[A-Za-z0-9_-]{16,128}$' THEN
    RETURN jsonb_build_object('error','invalid');
  END IF;
  IF dist_id LIKE 'DIST-REC-%' THEN RETURN jsonb_build_object('error','recovery_locked'); END IF;

  SELECT u.role, u."branchId", b.type, u.username, k.grant_snapshot, k.scopes
    INTO owner_role, owner_branch, owner_branch_type, owner_username, grants, scopes
    FROM public.agent_access_keys k
    JOIN public.users u ON u.id = k.owner_id
    JOIN public.branches b ON b.id = u."branchId"
    WHERE k.id = p_key AND k.owner_id = p_owner AND k.revoked_at IS NULL AND k.expires_at > clock_timestamp()
      AND u.role IN ('master','admin','tutor')
      AND (k.grant_snapshot->'branchIds') ? u."branchId"
      AND (k.grant_snapshot->'userIds') ? p_owner
    FOR SHARE OF u, k, b;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','forbidden'); END IF;
  branch_ids := grants->'scopeGrants'->'distributions:write'->'branchIds';
  IF (owner_role <> 'master' AND owner_branch_type = 'warehouse')
    OR NOT ('distributions:read' = ANY(scopes) AND 'distributions:write' = ANY(scopes))
    OR branch_ids IS NULL THEN
    RETURN jsonb_build_object('error','forbidden');
  END IF;

  key_hash := encode(sha256(convert_to(req_key,'UTF8')),'hex');
  intent_hash := encode(sha256(convert_to(jsonb_build_array('distribution_handover', p_owner, p_args)::text,'UTF8')),'hex');
  IF NOT pg_try_advisory_xact_lock(hashtextextended(jsonb_build_array('distribution_handover', p_key, key_hash)::text, 0)) THEN
    RETURN jsonb_build_object('error','idempotency_conflict');
  END IF;

  SELECT * INTO prior FROM public.agent_workflow_events
    WHERE key_id = p_key AND workflow = 'distribution_handover' AND idempotency_hash = key_hash;
  IF FOUND THEN
    IF prior.owner_id IS DISTINCT FROM p_owner OR prior.intent_hash IS DISTINCT FROM intent_hash THEN
      RETURN jsonb_build_object('error','idempotency_conflict');
    END IF;
    RETURN prior.receipt || jsonb_build_object('replayed', true);
  END IF;

  SELECT * INTO dist_row FROM public.distribution_records WHERE id = dist_id FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','missing'); END IF;
  IF NOT (branch_ids ? '*' OR branch_ids ? dist_row.branch_id)
    OR (owner_role <> 'master' AND dist_row.branch_id IS DISTINCT FROM owner_branch) THEN
    RETURN jsonb_build_object('error','forbidden');
  END IF;
  IF dist_row.status = 'Distributed' THEN RETURN jsonb_build_object('error','already_distributed'); END IF;
  IF dist_row.status IS DISTINCT FROM 'Pending' THEN RETURN jsonb_build_object('error','invalid'); END IF;

  UPDATE public.distribution_records
    SET status = 'Distributed',
        distributed_at = stamp,
        operator = owner_username,
        remarks = coalesce(nullif(btrim(coalesce(p_args->>'remarks','')),''), remarks)
    WHERE id = dist_row.id;

  SELECT coalesce(s.quantity, 0) INTO cur_stock
    FROM public.stocks s WHERE s.branch_id = dist_row.branch_id AND s.item_id = dist_row.item_id;
  cur_stock := coalesce(cur_stock, 0);
  mov_id := 'MOV-AGENT-DIST-' || gen_random_uuid()::text;
  INSERT INTO public.stock_movements(id, date, type, change, operator, note, result_qty, branch_id, item_id)
    VALUES(mov_id, stamp, 'Distribution', 0, owner_username,
      '[領取完成] 學生: ' || dist_row."studentName" || ' (' || dist_row."orderId" || ')',
      cur_stock, dist_row.branch_id, dist_row.item_id);

  IF nullif(btrim(coalesce(dist_row.application_id,'')),'') IS NOT NULL THEN
    PERFORM 1 FROM public.applications a WHERE a.id = dist_row.application_id FOR UPDATE;
    IF NOT EXISTS(
      SELECT 1 FROM public.distribution_records d
      WHERE d.application_id = dist_row.application_id AND d.status = 'Pending'
    ) THEN
      UPDATE public.applications
        SET status = 'Completed'
        WHERE id = dist_row.application_id AND status IN ('Confirmed','Shipped');
      IF FOUND THEN app_completed := true; END IF;
    END IF;
  END IF;

  receipt := jsonb_build_object('confirmed',true,'replayed',false,'distributionId',dist_row.id,
    'branchId',dist_row.branch_id,'status','Distributed','movementId',mov_id,
    'applicationCompleted',app_completed,'decidedAt',stamp);
  INSERT INTO public.agent_workflow_events(key_id, workflow, idempotency_hash, owner_id, intent_hash, receipt)
    VALUES(p_key, 'distribution_handover', key_hash, p_owner, intent_hash, receipt);
  RETURN receipt;
END;
$$;
REVOKE ALL ON FUNCTION public.agent_distribution_handover(uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.agent_distribution_handover(uuid,text,jsonb) TO service_role;

-- 6. Master cross-branch / warehouse stock transfer RPC (plan, apply, reconcile)
CREATE OR REPLACE FUNCTION public.agent_master_stock_transfer(
  p_key uuid, p_owner text, p_mode text, p_args jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = '' SET timezone = 'UTC' SET lock_timeout = '3s' SET statement_timeout = '12s'
AS $$
DECLARE
  owner_login text;
  grants jsonb;
  scopes text[];
  required_scope text;
  from_branch text := p_args->>'fromBranchId';
  to_branch text := p_args->>'toBranchId';
  reason_text text := btrim(coalesce(p_args->>'reason',''));
  supplied_version text := p_args->>'version';
  req_key text := p_args->>'idempotencyKey';
  key_hash text;
  intent jsonb;
  intent_hash text;
  prior public.agent_workflow_events%ROWTYPE;
  from_branch_name text;
  to_branch_name text;
  item_entry jsonb;
  item_id_val text;
  qty_val integer;
  item_name text;
  item_sku text;
  item_cat text;
  branch_lock text;
  from_before integer;
  to_before integer;
  from_after integer;
  to_after integer;
  version_parts jsonb := '[]'::jsonb;
  preview_items jsonb := '[]'::jsonb;
  current_version text;
  mov_out_ids text[] := ARRAY[]::text[];
  mov_in_ids text[] := ARRAY[]::text[];
  mov_out_id text;
  mov_in_id text;
  stamp text := to_char(clock_timestamp(),'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  receipt jsonb;
BEGIN
  IF p_key IS NULL OR p_owner IS NULL OR p_mode NOT IN ('plan','apply','reconcile')
    OR jsonb_typeof(p_args) IS DISTINCT FROM 'object' OR octet_length(p_args::text) > 32768
    OR from_branch IS NULL OR to_branch IS NULL OR length(reason_text) NOT BETWEEN 1 AND 500
    OR jsonb_typeof(p_args->'items') IS DISTINCT FROM 'array'
    OR jsonb_array_length(p_args->'items') NOT BETWEEN 1 AND 50 THEN
    RETURN jsonb_build_object('error','invalid');
  END IF;
  IF from_branch = to_branch THEN RETURN jsonb_build_object('error','same_branch'); END IF;

  SELECT u.username, k.grant_snapshot, k.scopes
    INTO owner_login, grants, scopes
    FROM public.agent_access_keys k
    JOIN public.users u ON u.id = k.owner_id
    JOIN public.branches b ON b.id = u."branchId"
    WHERE k.id = p_key AND k.owner_id = p_owner AND k.revoked_at IS NULL AND k.expires_at > clock_timestamp()
      AND u.role = 'master'
      AND (k.grant_snapshot->'branchIds') ? u."branchId"
      AND (k.grant_snapshot->'userIds') ? p_owner
    FOR SHARE OF u, k, b;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','forbidden'); END IF;
  FOREACH required_scope IN ARRAY ARRAY['inventory:read','stock-transfer:write'] LOOP
    IF (required_scope = ANY(scopes)
      AND grants->'scopeGrants'->required_scope->'branchIds' = '["*"]'::jsonb
      AND grants->'scopeGrants'->required_scope->'userIds' = '["*"]'::jsonb) IS NOT TRUE THEN
      RETURN jsonb_build_object('error','forbidden');
    END IF;
  END LOOP;

  intent := jsonb_build_object('fromBranchId',from_branch,'toBranchId',to_branch,'items',p_args->'items','reason',reason_text);
  IF p_mode <> 'plan' THEN
    IF req_key IS NULL OR req_key !~ '^[A-Za-z0-9_-]{16,128}$'
      OR supplied_version IS NULL OR supplied_version !~ '^[a-f0-9]{64}$'
      OR p_args->'confirm' IS DISTINCT FROM 'true'::jsonb THEN
      RETURN jsonb_build_object('error','invalid');
    END IF;
    key_hash := encode(sha256(convert_to(req_key,'UTF8')),'hex');
    intent_hash := encode(sha256(convert_to(jsonb_build_array('stock_transfer', p_owner, intent, supplied_version)::text,'UTF8')),'hex');
    IF NOT pg_try_advisory_xact_lock(hashtextextended(jsonb_build_array('stock_transfer', p_key, key_hash)::text, 0)) THEN
      RETURN jsonb_build_object('error','conflict');
    END IF;
    SELECT * INTO prior FROM public.agent_workflow_events
      WHERE key_id = p_key AND workflow = 'stock_transfer' AND idempotency_hash = key_hash;
    IF FOUND THEN
      IF prior.owner_id IS DISTINCT FROM p_owner OR prior.intent_hash IS DISTINCT FROM intent_hash THEN
        RETURN jsonb_build_object('error','idempotency_conflict');
      END IF;
      RETURN prior.receipt || jsonb_build_object('replayed', true);
    END IF;
    IF p_mode = 'reconcile' THEN RETURN jsonb_build_object('error','missing'); END IF;
  END IF;

  PERFORM 1 FROM public.branches b WHERE b.id IN (from_branch, to_branch) ORDER BY b.id FOR SHARE;
  SELECT name INTO from_branch_name FROM public.branches WHERE id = from_branch;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','missing'); END IF;
  SELECT name INTO to_branch_name FROM public.branches WHERE id = to_branch;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','missing'); END IF;

  -- Iterate items in sorted itemId order for deterministic version hashing and deadlock-free locks
  FOR item_entry IN
    SELECT elem FROM jsonb_array_elements(p_args->'items') elem ORDER BY elem->>'itemId' ASC
  LOOP
    item_id_val := item_entry->>'itemId';
    qty_val := (item_entry->>'quantity')::integer;
    IF item_id_val IS NULL OR qty_val IS NULL OR qty_val < 1 OR qty_val > 10000 THEN
      RETURN jsonb_build_object('error','invalid');
    END IF;
    SELECT i.name, split_part(i.sku,':::',1), i.category INTO item_name, item_sku, item_cat
      FROM public.inventory_items i WHERE i.id = item_id_val FOR SHARE;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','missing'); END IF;
    IF item_cat IN ('Account','Certificate','Exam','Non-Stock','Part') THEN
      RETURN jsonb_build_object('error','category');
    END IF;
    FOR branch_lock IN SELECT unnest(ARRAY[from_branch, to_branch]) AS b ORDER BY 1 LOOP
      IF p_mode = 'apply' THEN
        PERFORM 1 FROM public.stocks s WHERE s.branch_id = branch_lock AND s.item_id = item_id_val FOR UPDATE;
      ELSE
        PERFORM 1 FROM public.stocks s WHERE s.branch_id = branch_lock AND s.item_id = item_id_val FOR SHARE;
      END IF;
    END LOOP;
    SELECT coalesce(s.quantity, 0) INTO from_before FROM public.stocks s WHERE s.branch_id = from_branch AND s.item_id = item_id_val;
    from_before := coalesce(from_before, 0);
    SELECT coalesce(s.quantity, 0) INTO to_before FROM public.stocks s WHERE s.branch_id = to_branch AND s.item_id = item_id_val;
    to_before := coalesce(to_before, 0);
    from_after := from_before - qty_val;
    to_after := to_before + qty_val;
    version_parts := version_parts || jsonb_build_array(jsonb_build_object('itemId',item_id_val,'fromBefore',from_before,'toBefore',to_before,'qty',qty_val));
    preview_items := preview_items || jsonb_build_array(jsonb_build_object(
      'itemId',item_id_val,'itemName',item_name,'sku',item_sku,'quantity',qty_val,
      'fromBefore',from_before,'fromAfter',from_after,'toBefore',to_before,'toAfter',to_after
    ));
  END LOOP;

  current_version := encode(sha256(convert_to(jsonb_build_array('agent-stock-transfer-v1', p_key, p_owner, intent, version_parts)::text,'UTF8')),'hex');
  IF p_mode = 'plan' THEN
    RETURN jsonb_build_object(
      'fromBranchId',from_branch,'fromBranchName',from_branch_name,
      'toBranchId',to_branch,'toBranchName',to_branch_name,
      'reason',reason_text,'items',preview_items,'version',current_version,'plannedAt',stamp
    );
  END IF;
  IF supplied_version IS DISTINCT FROM current_version THEN
    RETURN jsonb_build_object('error','conflict');
  END IF;

  FOR item_entry IN SELECT elem FROM jsonb_array_elements(preview_items) elem LOOP
    item_id_val := item_entry->>'itemId';
    qty_val := (item_entry->>'quantity')::integer;
    from_after := (item_entry->>'fromAfter')::integer;
    to_after := (item_entry->>'toAfter')::integer;
    UPDATE public.stocks SET quantity = from_after WHERE branch_id = from_branch AND item_id = item_id_val;
    IF NOT FOUND THEN
      INSERT INTO public.stocks(branch_id,item_id,quantity,min_threshold,is_threshold_enabled)
        VALUES(from_branch,item_id_val,from_after,10,true);
    END IF;
    UPDATE public.stocks SET quantity = to_after WHERE branch_id = to_branch AND item_id = item_id_val;
    IF NOT FOUND THEN
      INSERT INTO public.stocks(branch_id,item_id,quantity,min_threshold,is_threshold_enabled)
        VALUES(to_branch,item_id_val,to_after,10,true);
    END IF;
    mov_out_id := 'MOV-AGENT-XFER-OUT-' || gen_random_uuid()::text;
    mov_in_id := 'MOV-AGENT-XFER-IN-' || gen_random_uuid()::text;
    INSERT INTO public.stock_movements(id,date,type,change,operator,note,result_qty,branch_id,item_id)
      VALUES(mov_out_id,stamp,'Transfer Out',-qty_val,owner_login,
        '[調配轉出 -> ' || to_branch_name || '] ' || reason_text,from_after,from_branch,item_id_val);
    INSERT INTO public.stock_movements(id,date,type,change,operator,note,result_qty,branch_id,item_id)
      VALUES(mov_in_id,stamp,'Transfer In',qty_val,owner_login,
        '[調配轉入 <- ' || from_branch_name || '] ' || reason_text,to_after,to_branch,item_id_val);
    mov_out_ids := array_append(mov_out_ids, mov_out_id);
    mov_in_ids := array_append(mov_in_ids, mov_in_id);
  END LOOP;

  receipt := jsonb_build_object(
    'confirmed',true,'replayed',false,
    'fromBranchId',from_branch,'fromBranchName',from_branch_name,
    'toBranchId',to_branch,'toBranchName',to_branch_name,
    'reason',reason_text,'version',current_version,'items',preview_items,
    'movementOutIds',to_jsonb(mov_out_ids),'movementInIds',to_jsonb(mov_in_ids),
    'decidedAt',stamp
  );
  INSERT INTO public.agent_workflow_events(key_id, workflow, idempotency_hash, owner_id, intent_hash, receipt)
    VALUES(p_key, 'stock_transfer', key_hash, p_owner, intent_hash, receipt);
  RETURN receipt;
END;
$$;
REVOKE ALL ON FUNCTION public.agent_master_stock_transfer(uuid,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.agent_master_stock_transfer(uuid,text,text,jsonb) TO service_role;

-- 7. Record material sale RPC (deducts stock, logs Sale movement, creates Pending distribution_records)
CREATE OR REPLACE FUNCTION public.agent_record_material_sale(
  p_key uuid, p_owner text, p_args jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = '' SET timezone = 'UTC' SET lock_timeout = '3s' SET statement_timeout = '12s'
AS $$
DECLARE
  owner_role text;
  owner_branch text;
  owner_username text;
  grants jsonb;
  scopes text[];
  branch_ids jsonb;
  target_branch text := p_args->>'branchId';
  target_branch_type text;
  student_name text := btrim(coalesce(p_args->>'studentName',''));
  order_id text := btrim(coalesce(p_args->>'orderId',''));
  expected_date text := coalesce(nullif(btrim(coalesce(p_args->>'expectedDate','')),''),'未定');
  allow_negative boolean := coalesce((p_args->>'allowNegativeStock')::boolean, false);
  req_key text := p_args->>'idempotencyKey';
  key_hash text;
  intent_hash text;
  prior public.agent_workflow_events%ROWTYPE;
  item_entry jsonb;
  item_id_val text;
  qty_val integer;
  item_cat text;
  cur_qty integer;
  after_qty integer;
  mov_id text;
  dist_id text;
  mov_ids text[] := ARRAY[]::text[];
  dist_ids text[] := ARRAY[]::text[];
  stamp text := to_char(clock_timestamp(),'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  receipt jsonb;
BEGIN
  IF p_key IS NULL OR p_owner IS NULL OR jsonb_typeof(p_args) IS DISTINCT FROM 'object'
    OR target_branch IS NULL OR length(student_name) NOT BETWEEN 1 AND 200
    OR length(order_id) NOT BETWEEN 1 AND 200
    OR jsonb_typeof(p_args->'items') IS DISTINCT FROM 'array'
    OR jsonb_array_length(p_args->'items') NOT BETWEEN 1 AND 50
    OR req_key IS NULL OR req_key !~ '^[A-Za-z0-9_-]{16,128}$' THEN
    RETURN jsonb_build_object('error','invalid');
  END IF;

  SELECT u.role, u."branchId", u.username, k.grant_snapshot, k.scopes
    INTO owner_role, owner_branch, owner_username, grants, scopes
    FROM public.agent_access_keys k
    JOIN public.users u ON u.id = k.owner_id
    JOIN public.branches b ON b.id = u."branchId"
    WHERE k.id = p_key AND k.owner_id = p_owner AND k.revoked_at IS NULL AND k.expires_at > clock_timestamp()
      AND u.role IN ('master','admin')
      AND (k.grant_snapshot->'branchIds') ? u."branchId"
      AND (k.grant_snapshot->'userIds') ? p_owner
    FOR SHARE OF u, k, b;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','forbidden'); END IF;
  branch_ids := grants->'scopeGrants'->'sales:write'->'branchIds';
  IF NOT ('inventory:read' = ANY(scopes) AND 'sales:write' = ANY(scopes))
    OR branch_ids IS NULL OR NOT (branch_ids ? '*' OR branch_ids ? target_branch)
    OR (owner_role <> 'master' AND target_branch IS DISTINCT FROM owner_branch) THEN
    RETURN jsonb_build_object('error','forbidden');
  END IF;
  SELECT b.type INTO target_branch_type FROM public.branches b WHERE b.id = target_branch FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','missing'); END IF;
  IF target_branch_type = 'warehouse' THEN RETURN jsonb_build_object('error','forbidden'); END IF;

  key_hash := encode(sha256(convert_to(req_key,'UTF8')),'hex');
  intent_hash := encode(sha256(convert_to(jsonb_build_array('material_sale', p_owner, p_args)::text,'UTF8')),'hex');
  IF NOT pg_try_advisory_xact_lock(hashtextextended(jsonb_build_array('material_sale', p_key, key_hash)::text, 0)) THEN
    RETURN jsonb_build_object('error','idempotency_conflict');
  END IF;
  SELECT * INTO prior FROM public.agent_workflow_events
    WHERE key_id = p_key AND workflow = 'material_sale' AND idempotency_hash = key_hash;
  IF FOUND THEN
    IF prior.owner_id IS DISTINCT FROM p_owner OR prior.intent_hash IS DISTINCT FROM intent_hash THEN
      RETURN jsonb_build_object('error','idempotency_conflict');
    END IF;
    RETURN prior.receipt || jsonb_build_object('replayed', true);
  END IF;

  -- First pass: validate categories and lock stock rows in sorted item_id order
  FOR item_entry IN SELECT elem FROM jsonb_array_elements(p_args->'items') elem ORDER BY elem->>'itemId' ASC LOOP
    item_id_val := item_entry->>'itemId';
    qty_val := (item_entry->>'quantity')::integer;
    IF item_id_val IS NULL OR qty_val IS NULL OR qty_val < 1 OR qty_val > 10000 THEN
      RETURN jsonb_build_object('error','invalid');
    END IF;
    SELECT i.category INTO item_cat FROM public.inventory_items i WHERE i.id = item_id_val FOR SHARE;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','missing'); END IF;
    IF item_cat IN ('Account','Certificate','Exam','Non-Stock','Part') THEN
      RETURN jsonb_build_object('error','category');
    END IF;
    SELECT coalesce(s.quantity, 0) INTO cur_qty FROM public.stocks s
      WHERE s.branch_id = target_branch AND s.item_id = item_id_val FOR UPDATE;
    cur_qty := coalesce(cur_qty, 0);
    IF NOT allow_negative AND cur_qty - qty_val < 0 THEN
      RETURN jsonb_build_object('error','insufficient_stock');
    END IF;
  END LOOP;

  -- Second pass: apply deductions, Sale movements, and Pending distribution records
  FOR item_entry IN SELECT elem FROM jsonb_array_elements(p_args->'items') elem LOOP
    item_id_val := item_entry->>'itemId';
    qty_val := (item_entry->>'quantity')::integer;
    SELECT s.quantity INTO cur_qty FROM public.stocks s WHERE s.branch_id = target_branch AND s.item_id = item_id_val;
    IF FOUND THEN
      after_qty := cur_qty - qty_val;
      UPDATE public.stocks SET quantity = after_qty WHERE branch_id = target_branch AND item_id = item_id_val;
    ELSE
      after_qty := -qty_val;
      INSERT INTO public.stocks(branch_id,item_id,quantity,min_threshold,is_threshold_enabled)
        VALUES(target_branch,item_id_val,after_qty,10,true);
    END IF;
    mov_id := 'MOV-AGENT-SALE-' || gen_random_uuid()::text;
    dist_id := 'DIST-AGENT-SALE-' || gen_random_uuid()::text;
    INSERT INTO public.stock_movements(id,date,type,change,operator,note,result_qty,branch_id,item_id)
      VALUES(mov_id,stamp,'Sale',-qty_val,owner_username,
        '[教材銷售] 學生: ' || student_name || ' (單號: ' || order_id || ')',after_qty,target_branch,item_id_val);
    INSERT INTO public.distribution_records(id,"studentName","orderId",item_id,branch_id,qty,status,created_at,operator,expected_date)
      VALUES(dist_id,student_name,order_id,item_id_val,target_branch,qty_val,'Pending',stamp,owner_username,expected_date);
    mov_ids := array_append(mov_ids, mov_id);
    dist_ids := array_append(dist_ids, dist_id);
  END LOOP;

  receipt := jsonb_build_object('confirmed',true,'replayed',false,'branchId',target_branch,
    'studentName',student_name,'orderId',order_id,'movementIds',to_jsonb(mov_ids),
    'distributionIds',to_jsonb(dist_ids),'decidedAt',stamp);
  INSERT INTO public.agent_workflow_events(key_id, workflow, idempotency_hash, owner_id, intent_hash, receipt)
    VALUES(p_key, 'material_sale', key_hash, p_owner, intent_hash, receipt);
  RETURN receipt;
END;
$$;
REVOKE ALL ON FUNCTION public.agent_record_material_sale(uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.agent_record_material_sale(uuid,text,jsonb) TO service_role;

-- 8. Competitions RPC (submit, list_review, decide)
CREATE OR REPLACE FUNCTION public.agent_competition_action(
  p_key uuid, p_owner text, p_mode text, p_args jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = '' SET timezone = 'UTC' SET lock_timeout = '3s' SET statement_timeout = '12s'
AS $$
DECLARE
  owner_role text;
  owner_branch text;
  grants jsonb;
  scopes text[];
  branch_ids jsonb;
  req_key text := p_args->>'idempotencyKey';
  key_hash text;
  intent_hash text;
  wf_name text;
  prior public.agent_workflow_events%ROWTYPE;
  comp_row public.competitions%ROWTYPE;
  reg_row public.competition_registrations%ROWTYPE;
  target_branch text;
  target_branch_type text;
  envelope jsonb;
  fields_arr jsonb;
  field_def jsonb;
  field_vals jsonb;
  f_val text;
  hk_today date := (clock_timestamp() AT TIME ZONE 'Asia/Hong_Kong')::date;
  comp_ids text[];
  current_count integer;
  prefix text;
  num_type text;
  max_seq integer;
  comp_number text;
  attempt integer;
  reg_id text;
  stamp text := to_char(clock_timestamp(),'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  q_limit integer;
  q_offset integer;
  q_status text;
  review_rows jsonb;
  row_count_total integer;
  next_off integer;
  cur_version text;
  new_status text;
  final_ref text;
  receipt jsonb;
BEGIN
  IF p_key IS NULL OR p_owner IS NULL OR p_mode NOT IN ('submit','list_review','decide')
    OR jsonb_typeof(p_args) IS DISTINCT FROM 'object' OR octet_length(p_args::text) > 32768 THEN
    RETURN jsonb_build_object('error','invalid');
  END IF;

  SELECT u.role, u."branchId", k.grant_snapshot, k.scopes
    INTO owner_role, owner_branch, grants, scopes
    FROM public.agent_access_keys k
    JOIN public.users u ON u.id = k.owner_id
    JOIN public.branches b ON b.id = u."branchId"
    WHERE k.id = p_key AND k.owner_id = p_owner AND k.revoked_at IS NULL AND k.expires_at > clock_timestamp()
      AND u.role IN ('master','admin')
      AND (k.grant_snapshot->'branchIds') ? u."branchId"
      AND (k.grant_snapshot->'userIds') ? p_owner
    FOR SHARE OF u, k, b;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','forbidden'); END IF;

  IF p_mode = 'list_review' THEN
    IF owner_role <> 'master'
      OR NOT ('competitions-review:read' = ANY(scopes)
        AND grants->'scopeGrants'->'competitions-review:read'->'branchIds' = '["*"]'::jsonb
        AND grants->'scopeGrants'->'competitions-review:read'->'userIds' = '["*"]'::jsonb) THEN
      RETURN jsonb_build_object('error','forbidden');
    END IF;
    q_limit := least(greatest(coalesce((p_args->>'limit')::int, 25), 1), 100);
    q_offset := least(greatest(coalesce((p_args->>'offset')::int, 0), 0), 10000);
    q_status := p_args->>'status';
    WITH filtered AS (
      SELECT r, c.title AS comp_title, b.name AS branch_name,
        encode(sha256(convert_to(jsonb_build_array('agent-comp-review-v1', to_jsonb(r))::text,'UTF8')),'hex') AS ver
      FROM public.competition_registrations r
      LEFT JOIN public.competitions c ON c.id = r.competition_id
      LEFT JOIN public.branches b ON b.id = r.branch_id
      WHERE (p_args->>'recordId' IS NULL OR r.id = p_args->>'recordId')
        AND (p_args->>'competitionId' IS NULL OR r.competition_id = p_args->>'competitionId')
        AND (p_args->>'branchId' IS NULL OR r.branch_id = p_args->>'branchId')
        AND (
          CASE
            WHEN q_status = 'all' OR p_args->>'recordId' IS NOT NULL THEN true
            WHEN q_status IS NOT NULL THEN r.status = q_status
            ELSE r.status IN ('Pending','Pending Payment')
          END
        )
      ORDER BY r.created_at DESC NULLS LAST, r.id ASC
      LIMIT q_limit + 1 OFFSET q_offset
    ), bounded AS (
      SELECT * FROM filtered LIMIT q_limit
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'record', to_jsonb(r),
      'competitionTitle', comp_title,
      'branchName', branch_name,
      'version', ver
    )), '[]'::jsonb), (SELECT count(*)::int FROM filtered)
    INTO review_rows, row_count_total
    FROM bounded;
    next_off := CASE WHEN row_count_total > q_limit THEN q_offset + q_limit ELSE NULL END;
    RETURN jsonb_build_object('rows', review_rows, 'nextOffset', next_off, 'asOf', stamp);
  END IF;

  IF req_key IS NULL OR req_key !~ '^[A-Za-z0-9_-]{16,128}$' THEN
    RETURN jsonb_build_object('error','invalid');
  END IF;
  wf_name := 'competition_' || p_mode;
  key_hash := encode(sha256(convert_to(req_key,'UTF8')),'hex');
  intent_hash := encode(sha256(convert_to(jsonb_build_array(wf_name, p_owner, p_args)::text,'UTF8')),'hex');
  IF NOT pg_try_advisory_xact_lock(hashtextextended(jsonb_build_array(wf_name, p_key, key_hash)::text, 0)) THEN
    RETURN jsonb_build_object('error','idempotency_conflict');
  END IF;
  SELECT * INTO prior FROM public.agent_workflow_events
    WHERE key_id = p_key AND workflow = wf_name AND idempotency_hash = key_hash;
  IF FOUND THEN
    IF prior.owner_id IS DISTINCT FROM p_owner OR prior.intent_hash IS DISTINCT FROM intent_hash THEN
      RETURN jsonb_build_object('error','idempotency_conflict');
    END IF;
    RETURN prior.receipt || jsonb_build_object('replayed', true);
  END IF;

  IF p_mode = 'submit' THEN
    branch_ids := grants->'scopeGrants'->'competitions:write'->'branchIds';
    target_branch := p_args->>'branchId';
    IF NOT ('competitions:read' = ANY(scopes) AND 'competitions:write' = ANY(scopes))
      OR branch_ids IS NULL OR target_branch IS NULL
      OR NOT (branch_ids ? '*' OR branch_ids ? target_branch)
      OR (owner_role <> 'master' AND target_branch IS DISTINCT FROM owner_branch) THEN
      RETURN jsonb_build_object('error','forbidden');
    END IF;
    SELECT b.type INTO target_branch_type FROM public.branches b WHERE b.id = target_branch FOR SHARE;
    IF NOT FOUND OR target_branch_type = 'warehouse' THEN RETURN jsonb_build_object('error','forbidden'); END IF;

    SELECT * INTO comp_row FROM public.competitions WHERE id = p_args->>'competitionId' FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','missing'); END IF;
    IF jsonb_typeof(comp_row.custom_fields) = 'array' THEN
      envelope := jsonb_build_object('fields', comp_row.custom_fields);
    ELSIF jsonb_typeof(comp_row.custom_fields) = 'object' THEN
      envelope := comp_row.custom_fields;
    ELSE
      envelope := '{}'::jsonb;
    END IF;
    IF coalesce((envelope->>'is_archived')::boolean, false) THEN
      RETURN jsonb_build_object('error','archived');
    END IF;
    IF comp_row.deadline ~ '^\d{4}-\d{2}-\d{2}$' AND hk_today > comp_row.deadline::date THEN
      RETURN jsonb_build_object('error','closed');
    END IF;
    IF coalesce(envelope->>'open_date','') ~ '^\d{4}-\d{2}-\d{2}$' AND hk_today < (envelope->>'open_date')::date THEN
      RETURN jsonb_build_object('error','closed');
    END IF;

    field_vals := coalesce(p_args->'fieldValues', '{}'::jsonb);
    fields_arr := CASE WHEN jsonb_typeof(envelope->'fields') = 'array' THEN envelope->'fields' ELSE '[]'::jsonb END;
    FOR field_def IN SELECT elem FROM jsonb_array_elements(fields_arr) elem LOOP
      IF coalesce((field_def->>'required')::boolean, false) THEN
        f_val := nullif(btrim(coalesce(field_vals->>(field_def->>'id'), '')),'');
        IF f_val IS NULL THEN RETURN jsonb_build_object('error','missing_required_field'); END IF;
        IF field_def->>'type' = 'select' AND jsonb_typeof(field_def->'options') = 'array'
          AND jsonb_array_length(field_def->'options') > 0
          AND NOT EXISTS(SELECT 1 FROM jsonb_array_elements_text(field_def->'options') opt WHERE opt = f_val) THEN
          RETURN jsonb_build_object('error','missing_required_field');
        END IF;
      END IF;
    END LOOP;

    IF coalesce((envelope->>'is_shared')::boolean, false)
      AND jsonb_typeof(envelope->'shared_competition_ids') = 'array'
      AND jsonb_array_length(envelope->'shared_competition_ids') > 0 THEN
      SELECT array_agg(DISTINCT x ORDER BY x) INTO comp_ids
        FROM (
          SELECT comp_row.id AS x
          UNION SELECT elem FROM jsonb_array_elements_text(envelope->'shared_competition_ids') elem
        ) s;
      PERFORM 1 FROM public.competitions c WHERE c.id = ANY(comp_ids) ORDER BY c.id FOR UPDATE;
    ELSE
      comp_ids := ARRAY[comp_row.id];
    END IF;

    SELECT count(*)::int INTO current_count FROM public.competition_registrations WHERE competition_id = ANY(comp_ids);
    IF coalesce(comp_row.quota, 0) > 0 AND current_count >= comp_row.quota THEN
      RETURN jsonb_build_object('error','quota_full');
    END IF;

    prefix := coalesce(nullif(btrim(coalesce(envelope->>'prefix','')),''), 'COMP');
    num_type := CASE WHEN envelope->>'numbering_type' = 'random' THEN 'random' ELSE 'sequential' END;
    IF num_type = 'random' THEN
      FOR attempt IN 1..40 LOOP
        comp_number := prefix || '-' || lpad((floor(random() * 9000)::int + 1000)::text, 4, '0');
        EXIT WHEN NOT EXISTS(
          SELECT 1 FROM public.competition_registrations r
          WHERE r.competition_id = ANY(comp_ids) AND r.field_data->>'competition_number' = comp_number
        );
      END LOOP;
    ELSE
      SELECT coalesce(max((regexp_match(r.field_data->>'competition_number', '-([0-9]+)$'))[1]::int), 0)
        INTO max_seq
        FROM public.competition_registrations r
        WHERE r.competition_id = ANY(comp_ids);
      comp_number := prefix || '-' || lpad((max_seq + 1)::text, 4, '0');
    END IF;

    reg_id := 'REG-AGENT-' || gen_random_uuid()::text;
    INSERT INTO public.competition_registrations(id, competition_id, branch_id, student_name, field_data, status, created_at)
      VALUES(reg_id, comp_row.id, target_branch, btrim(p_args->>'studentName'),
        jsonb_build_object('values', field_vals, 'competition_number', comp_number),
        'Pending', clock_timestamp());
    receipt := jsonb_build_object('confirmed',true,'replayed',false,'id',reg_id,
      'competitionId',comp_row.id,'branchId',target_branch,'studentName',btrim(p_args->>'studentName'),
      'competitionNumber',comp_number,'status','Pending','createdAt',stamp);

  ELSE
    -- decide
    IF owner_role <> 'master'
      OR NOT ('competitions-review:read' = ANY(scopes) AND 'competitions-review:write' = ANY(scopes)
        AND grants->'scopeGrants'->'competitions-review:read'->'branchIds' = '["*"]'::jsonb
        AND grants->'scopeGrants'->'competitions-review:read'->'userIds' = '["*"]'::jsonb
        AND grants->'scopeGrants'->'competitions-review:write'->'branchIds' = '["*"]'::jsonb
        AND grants->'scopeGrants'->'competitions-review:write'->'userIds' = '["*"]'::jsonb) THEN
      RETURN jsonb_build_object('error','forbidden');
    END IF;
    SELECT * INTO reg_row FROM public.competition_registrations WHERE id = p_args->>'recordId' FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('error','missing'); END IF;
    IF reg_row.branch_id IS DISTINCT FROM p_args->>'branchId' THEN
      RETURN jsonb_build_object('error','conflict');
    END IF;
    cur_version := encode(sha256(convert_to(jsonb_build_array('agent-comp-review-v1', to_jsonb(reg_row))::text,'UTF8')),'hex');
    IF cur_version IS DISTINCT FROM p_args->>'version' THEN
      RETURN jsonb_build_object('error','conflict');
    END IF;
    IF p_args->>'action' = 'approve' THEN
      IF reg_row.status IS DISTINCT FROM 'Pending' THEN RETURN jsonb_build_object('error','state_conflict'); END IF;
      final_ref := nullif(btrim(coalesce(p_args->>'referenceId','')),'');
      IF final_ref IS NULL THEN RETURN jsonb_build_object('error','invalid'); END IF;
      new_status := 'Pending Payment';
      UPDATE public.competition_registrations SET status = new_status, reference_id = final_ref WHERE id = reg_row.id;
    ELSIF p_args->>'action' = 'confirm_payment' THEN
      IF reg_row.status IS DISTINCT FROM 'Pending Payment' THEN RETURN jsonb_build_object('error','state_conflict'); END IF;
      final_ref := reg_row.reference_id;
      new_status := 'Registered';
      UPDATE public.competition_registrations SET status = new_status WHERE id = reg_row.id;
    ELSE
      RETURN jsonb_build_object('error','invalid');
    END IF;
    receipt := jsonb_build_object('confirmed',true,'replayed',false,'recordId',reg_row.id,
      'branchId',reg_row.branch_id,'action',p_args->>'action','status',new_status,
      'referenceId',final_ref,'version',cur_version,'decidedAt',stamp);
  END IF;

  INSERT INTO public.agent_workflow_events(key_id, workflow, idempotency_hash, owner_id, intent_hash, receipt)
    VALUES(p_key, wf_name, key_hash, p_owner, intent_hash, receipt);
  RETURN receipt;
END;
$$;
REVOKE ALL ON FUNCTION public.agent_competition_action(uuid,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.agent_competition_action(uuid,text,text,jsonb) TO service_role;

-- 9. Demo assets checkout & return RPC
CREATE OR REPLACE FUNCTION public.agent_demo_asset_action(
  p_key uuid, p_owner text, p_mode text, p_args jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER
SET search_path = '' SET timezone = 'UTC' SET lock_timeout = '3s' SET statement_timeout = '12s'
AS $$
DECLARE
  owner_role text;
  owner_branch text;
  owner_branch_type text;
  owner_username text;
  owner_full_name text;
  grants jsonb;
  scopes text[];
  branch_ids jsonb;
  req_key text := p_args->>'idempotencyKey';
  key_hash text;
  intent_hash text;
  wf_name text;
  prior public.agent_workflow_events%ROWTYPE;
  asset_uuid uuid;
  asset_row public.demo_assets%ROWTYPE;
  branch_name text;
  actor_name text;
  hk_stamp text := to_char(clock_timestamp() AT TIME ZONE 'Asia/Hong_Kong', 'DD/MM/YYYY HH24:MI');
  stamp text := to_char(clock_timestamp(),'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  next_location text;
  next_return_date text;
  next_status text;
  next_notes text;
  log_note text;
  log_id uuid;
  receipt jsonb;
BEGIN
  IF p_key IS NULL OR p_owner IS NULL OR p_mode NOT IN ('checkout','return')
    OR jsonb_typeof(p_args) IS DISTINCT FROM 'object' OR octet_length(p_args::text) > 16384
    OR req_key IS NULL OR req_key !~ '^[A-Za-z0-9_-]{16,128}$' THEN
    RETURN jsonb_build_object('error','invalid');
  END IF;
  BEGIN
    asset_uuid := (p_args->>'assetId')::uuid;
  EXCEPTION WHEN OTHERS THEN
    RETURN jsonb_build_object('error','invalid');
  END;

  SELECT u.role, u."branchId", b.type, u.username, coalesce(u.full_name,''), k.grant_snapshot, k.scopes
    INTO owner_role, owner_branch, owner_branch_type, owner_username, owner_full_name, grants, scopes
    FROM public.agent_access_keys k
    JOIN public.users u ON u.id = k.owner_id
    JOIN public.branches b ON b.id = u."branchId"
    WHERE k.id = p_key AND k.owner_id = p_owner AND k.revoked_at IS NULL AND k.expires_at > clock_timestamp()
      AND u.role IN ('master','admin','tutor')
      AND (k.grant_snapshot->'branchIds') ? u."branchId"
      AND (k.grant_snapshot->'userIds') ? p_owner
    FOR SHARE OF u, k, b;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','forbidden'); END IF;
  branch_ids := grants->'scopeGrants'->'demo-assets:write'->'branchIds';
  IF (owner_role <> 'master' AND owner_branch_type = 'warehouse')
    OR NOT ('demo-assets:read' = ANY(scopes) AND 'demo-assets:write' = ANY(scopes))
    OR branch_ids IS NULL THEN
    RETURN jsonb_build_object('error','forbidden');
  END IF;

  wf_name := 'demo_asset_' || p_mode;
  key_hash := encode(sha256(convert_to(req_key,'UTF8')),'hex');
  intent_hash := encode(sha256(convert_to(jsonb_build_array(wf_name, p_owner, p_args)::text,'UTF8')),'hex');
  IF NOT pg_try_advisory_xact_lock(hashtextextended(jsonb_build_array(wf_name, p_key, key_hash)::text, 0)) THEN
    RETURN jsonb_build_object('error','idempotency_conflict');
  END IF;
  SELECT * INTO prior FROM public.agent_workflow_events
    WHERE key_id = p_key AND workflow = wf_name AND idempotency_hash = key_hash;
  IF FOUND THEN
    IF prior.owner_id IS DISTINCT FROM p_owner OR prior.intent_hash IS DISTINCT FROM intent_hash THEN
      RETURN jsonb_build_object('error','idempotency_conflict');
    END IF;
    RETURN prior.receipt || jsonb_build_object('replayed', true);
  END IF;

  SELECT * INTO asset_row FROM public.demo_assets WHERE id = asset_uuid FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error','missing'); END IF;
  IF NOT (branch_ids ? '*' OR branch_ids ? asset_row.branch_id)
    OR (owner_role <> 'master' AND asset_row.branch_id IS DISTINCT FROM owner_branch) THEN
    RETURN jsonb_build_object('error','forbidden');
  END IF;

  actor_name := coalesce(nullif(btrim(owner_full_name),''), owner_username);
  next_status := coalesce(nullif(p_args->>'status',''), asset_row.status);
  IF next_status NOT IN ('available','unavailable','unknown') THEN
    RETURN jsonb_build_object('error','invalid');
  END IF;
  log_note := nullif(btrim(coalesce(p_args->>'notes','')),'');
  next_notes := CASE WHEN p_args->>'notes' IS NOT NULL THEN p_args->>'notes' ELSE asset_row.notes END;

  IF p_mode = 'checkout' THEN
    next_location := btrim(coalesce(p_args->>'toLocation',''));
    IF length(next_location) NOT BETWEEN 1 AND 200 THEN RETURN jsonb_build_object('error','invalid'); END IF;
    next_return_date := nullif(btrim(coalesce(p_args->>'expectedReturnDate','')),'');
  ELSE
    SELECT b.name INTO branch_name FROM public.branches b WHERE b.id = asset_row.branch_id;
    next_location := coalesce(nullif(btrim(coalesce(branch_name,'')),''), asset_row.branch_id);
    next_return_date := NULL;
  END IF;

  UPDATE public.demo_assets
    SET current_location = next_location,
        expected_return_date = next_return_date,
        status = next_status,
        notes = next_notes,
        updated_at = hk_stamp,
        updated_by = actor_name
    WHERE id = asset_row.id;

  log_id := gen_random_uuid();
  INSERT INTO public.demo_asset_logs(id, asset_id, code, from_location, to_location, from_status, to_status, notes, operator, timestamp, created_at)
    VALUES(log_id, asset_row.id, asset_row.code, asset_row.current_location, next_location,
      asset_row.status, next_status, log_note, actor_name, hk_stamp, clock_timestamp());

  receipt := jsonb_build_object('confirmed',true,'replayed',false,'assetId',asset_row.id::text,
    'code',asset_row.code,'branchId',asset_row.branch_id,
    'fromLocation',asset_row.current_location,'toLocation',next_location,
    'status',next_status,'expectedReturnDate',next_return_date,
    'logId',log_id::text,'decidedAt',stamp);
  INSERT INTO public.agent_workflow_events(key_id, workflow, idempotency_hash, owner_id, intent_hash, receipt)
    VALUES(p_key, wf_name, key_hash, p_owner, intent_hash, receipt);
  RETURN receipt;
END;
$$;
REVOKE ALL ON FUNCTION public.agent_demo_asset_action(uuid,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.agent_demo_asset_action(uuid,text,text,jsonb) TO service_role;

COMMIT;
