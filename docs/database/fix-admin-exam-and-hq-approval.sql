-- Hotfix migration (idempotent): allow Branch Admin Exam submissions (accountUser +
-- legacy requestedQty=1/confirmedQty=1 compatibility) and allow Head-Office Admin
-- (role='admin', branchId='main') to approve & confirm payment on main's own requests.
-- Safe to run directly in Supabase SQL Editor; preserves all RLS policies and cross-branch guards.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';

CREATE OR REPLACE FUNCTION portal_guard.operation_pending_items(items jsonb, app_type text) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
BEGIN
  IF jsonb_typeof(items) IS DISTINCT FROM 'array' OR jsonb_array_length(items)=0 THEN RETURN false; END IF;
  RETURN NOT EXISTS(SELECT 1 FROM jsonb_array_elements(items) item WHERE jsonb_typeof(item) IS DISTINCT FROM 'object'
    OR (
      coalesce(item->'confirmedQty','0'::jsonb) NOT IN ('0'::jsonb,'null'::jsonb)
      AND NOT (app_type='Exam' AND item->'requestedQty'='1'::jsonb AND item->'confirmedQty'='1'::jsonb)
    )
    OR (app_type IS DISTINCT FROM 'Exam' AND nullif(item->>'accountUser','') IS NOT NULL)
    OR nullif(item->>'accountPass','') IS NOT NULL);
END $$;

CREATE OR REPLACE FUNCTION portal_guard.operation_pending_items(items jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path='' AS $$
  SELECT portal_guard.operation_pending_items(items, NULL::text)
$$;

CREATE OR REPLACE FUNCTION portal_guard.operation_write_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
  a jsonb; old_row jsonb; new_row jsonb; changed_row jsonb; home text; old_status text; new_status text;
  admin_actor boolean; tutor_actor boolean;
BEGIN
  -- Existing private Agent RPCs and maintenance remain on service_role. No
  -- caller-provided JWT/header role is used here to decide this bypass.
  IF current_user IN ('service_role','postgres') THEN
    IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;
  a := (SELECT portal_guard.actor());
  IF NOT portal_guard.operation_role(a,ARRAY['master','admin','tutor']) THEN RAISE EXCEPTION 'Portal operation denied' USING ERRCODE='42501'; END IF;
  old_row := CASE WHEN TG_OP='INSERT' THEN NULL ELSE to_jsonb(OLD) END;
  new_row := CASE WHEN TG_OP='DELETE' THEN NULL ELSE to_jsonb(NEW) END;
  changed_row := coalesce(new_row,old_row);
  admin_actor := a->>'role'='admin'; tutor_actor := a->>'role'='tutor';
  IF TG_OP='UPDATE' AND old_row->'id' IS DISTINCT FROM new_row->'id' THEN RAISE EXCEPTION 'Record identity is immutable' USING ERRCODE='42501'; END IF;

  IF TG_TABLE_NAME='inventory_items' THEN
    IF a->>'role'<>'master' THEN RAISE EXCEPTION 'Master catalogue permission required' USING ERRCODE='42501'; END IF;
  ELSIF TG_TABLE_NAME='stocks' THEN
    IF NOT portal_guard.operation_branch(a,changed_row->>'branch_id',ARRAY['master','admin','tutor'])
      OR (TG_OP='UPDATE' AND (old_row->'branch_id' IS DISTINCT FROM new_row->'branch_id' OR old_row->'item_id' IS DISTINCT FROM new_row->'item_id'))
      OR (TG_OP='DELETE' AND a->>'role'<>'master') THEN RAISE EXCEPTION 'Stock scope denied' USING ERRCODE='42501'; END IF;
    IF tutor_actor AND ((TG_OP='UPDATE' AND old_row-ARRAY['quantity'] IS DISTINCT FROM new_row-ARRAY['quantity'])
      OR (TG_OP='INSERT' AND (new_row->'min_threshold' IS DISTINCT FROM '10'::jsonb OR new_row->'is_threshold_enabled' IS DISTINCT FROM 'true'::jsonb))) THEN
      RAISE EXCEPTION 'Tutor may change home operational quantity only' USING ERRCODE='42501';
    END IF;
  ELSIF TG_TABLE_NAME='stock_movements' THEN
    IF TG_OP='UPDATE' OR (TG_OP='DELETE' AND a->>'role'<>'master') THEN RAISE EXCEPTION 'Ledger mutation denied' USING ERRCODE='42501'; END IF;
    IF TG_OP='INSERT' AND (NOT portal_guard.operation_branch(a,new_row->>'branch_id',ARRAY['master','admin','tutor'])
      OR nullif(a->>'username','') IS NULL OR new_row->>'operator' IS DISTINCT FROM a->>'username'
      OR (tutor_actor AND (new_row->>'type' IN ('Distribution','Recovery')) IS NOT TRUE)) THEN
      RAISE EXCEPTION 'Ledger write scope denied' USING ERRCODE='42501';
    END IF;
  ELSIF TG_TABLE_NAME='stocktake_records' THEN
    IF NOT portal_guard.operation_branch(a,changed_row->>'branchId',ARRAY['master','admin'])
      OR (TG_OP='UPDATE' AND old_row-ARRAY['recoveryAmount','cumulativeVariance'] IS DISTINCT FROM new_row-ARRAY['recoveryAmount','cumulativeVariance'])
      OR (TG_OP='DELETE' AND a->>'role'<>'master') THEN RAISE EXCEPTION 'Stocktake scope denied' USING ERRCODE='42501'; END IF;
  ELSIF TG_TABLE_NAME='applications' THEN
    IF a->>'role'='master' THEN
      IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
    END IF;
    home := a->>'branchId'; old_status := old_row->>'status'; new_status := new_row->>'status';
    IF changed_row->>'fromBranchId' IS DISTINCT FROM home THEN RAISE EXCEPTION 'Application origin denied' USING ERRCODE='42501'; END IF;
    IF TG_OP='INSERT' THEN
      IF NOT admin_actor OR new_status IS DISTINCT FROM 'Pending' OR NOT portal_guard.operation_pending_items(new_row->'items', new_row->>'type')
        OR nullif(new_row->>'referenceId','') IS NOT NULL OR nullif(new_row->>'reference_id','') IS NOT NULL
        OR nullif(new_row->>'shippedAt','') IS NOT NULL THEN RAISE EXCEPTION 'Only unapproved home requests may be created' USING ERRCODE='42501'; END IF;
    ELSIF TG_OP='DELETE' THEN
      IF NOT admin_actor OR old_status IS DISTINCT FROM 'Pending' THEN RAISE EXCEPTION 'Only pending home requests may be withdrawn' USING ERRCODE='42501'; END IF;
    ELSE
      IF old_row->'fromBranchId' IS DISTINCT FROM new_row->'fromBranchId' OR old_row->'toBranchId' IS DISTINCT FROM new_row->'toBranchId'
        OR old_row->'type' IS DISTINCT FROM new_row->'type' OR old_row->'createdAt' IS DISTINCT FROM new_row->'createdAt' THEN
        RAISE EXCEPTION 'Application identity is immutable' USING ERRCODE='42501';
      END IF;
      IF admin_actor AND old_status='Pending' AND new_status='Pending' AND portal_guard.operation_pending_items(new_row->'items', old_row->>'type')
        AND old_row-ARRAY['items','delivery_date','delivery_time','delivery_contact','delivery_phone','delivery_method','recipient_name','recipient_phone','tracking_number']
          IS NOT DISTINCT FROM new_row-ARRAY['items','delivery_date','delivery_time','delivery_contact','delivery_phone','delivery_method','recipient_name','recipient_phone','tracking_number'] THEN RETURN NEW; END IF;
      -- Head-office Admin (branchId='main') may approve and confirm payment for
      -- main's own applications; non-main branch Admins remain forbidden from self-approval.
      IF admin_actor AND home='main' AND old_status='Pending' AND new_status='Pending Payment'
        AND old_row-ARRAY['status','referenceId','reference_id','items'] IS NOT DISTINCT FROM new_row-ARRAY['status','referenceId','reference_id','items']
        AND jsonb_typeof(new_row->'items')='array' AND jsonb_array_length(new_row->'items')>0 THEN RETURN NEW; END IF;
      IF admin_actor AND home='main' AND old_status='Pending Payment' AND new_status='Partially Confirmed'
        AND old_row-'status' IS NOT DISTINCT FROM new_row-'status' THEN RETURN NEW; END IF;
      -- Fulfillment is not approval: only an already-paid own request can be
      -- dispatched. Preserve its student/item/quantity facts and approval fields.
      IF admin_actor AND old_status='Partially Confirmed' AND new_status='Shipped' AND old_row->>'type' IN ('Account','Certificate','Exam')
        AND old_row-ARRAY['status','shippedAt','items'] IS NOT DISTINCT FROM new_row-ARRAY['status','shippedAt','items']
        AND portal_guard.operation_items_match(old_row->'items',new_row->'items',ARRAY['accountUser','accountPass','expectedDate','metaDate']) THEN RETURN NEW; END IF;
      -- Whole-batch TQUK exam-date requests retain every approved student and
      -- course field. Partial splits need a trusted transactional workflow.
      IF admin_actor AND old_row->>'type'='TQUK' AND old_status='Completed' AND new_status='Partially Confirmed'
        AND old_row-ARRAY['status','items'] IS NOT DISTINCT FROM new_row-ARRAY['status','items']
        AND portal_guard.operation_items_match(old_row->'items',new_row->'items',ARRAY['examDate','examTime']) THEN RETURN NEW; END IF;
      IF ((old_status IN ('Confirmed','Shipped') AND new_status='Completed') OR (old_status='Completed' AND new_status='Shipped'))
        AND old_row-'status' IS NOT DISTINCT FROM new_row-'status'
        AND portal_guard.operation_dispatch_state(old_row->>'id',home,new_status='Completed') THEN RETURN NEW; END IF;
      RAISE EXCEPTION 'Application approval or protected field change denied' USING ERRCODE='42501';
    END IF;
  ELSIF TG_TABLE_NAME='distribution_records' THEN
    IF NOT portal_guard.operation_branch(a,changed_row->>'branch_id',ARRAY['master','admin','tutor'])
      OR (TG_OP='INSERT' AND tutor_actor) THEN RAISE EXCEPTION 'Distribution scope denied' USING ERRCODE='42501'; END IF;
    IF TG_OP<>'INSERT' AND old_row->>'id' LIKE 'DIST-REC-%' AND (TG_OP='DELETE' OR old_row->'status' IS DISTINCT FROM new_row->'status') THEN
      RAISE EXCEPTION 'Stocktake recovery requires reconciliation' USING ERRCODE='42501';
    END IF;
    IF TG_OP='UPDATE' AND a->>'role'<>'master' AND old_row-ARRAY['status','distributed_at','operator','remarks','expected_date']
      IS DISTINCT FROM new_row-ARRAY['status','distributed_at','operator','remarks','expected_date'] THEN
      RAISE EXCEPTION 'Distribution identity is immutable' USING ERRCODE='42501';
    END IF;
    IF TG_OP='UPDATE' AND tutor_actor AND old_row->'expected_date' IS DISTINCT FROM new_row->'expected_date' THEN
      RAISE EXCEPTION 'Distribution scheduling requires management' USING ERRCODE='42501';
    END IF;
    IF TG_OP='INSERT' AND nullif(new_row->>'application_id','') IS NOT NULL AND NOT EXISTS(
      SELECT 1 FROM public.applications application WHERE application.id=new_row->>'application_id'
        AND application."fromBranchId"=new_row->>'branch_id') THEN
      RAISE EXCEPTION 'Distribution application origin mismatch' USING ERRCODE='42501';
    END IF;
    IF TG_OP<>'DELETE' AND ((new_row->>'status' IN ('Pending','Distributed')) IS NOT TRUE
      OR (new_row->>'status'='Distributed' AND new_row->>'operator' IS DISTINCT FROM a->>'username'
        AND (TG_OP='INSERT' OR old_row->>'status' IS DISTINCT FROM new_row->>'status'))) THEN
      RAISE EXCEPTION 'Distribution operator or status denied' USING ERRCODE='42501';
    END IF;
  ELSIF TG_TABLE_NAME='demo_assets' THEN
    IF NOT portal_guard.operation_branch(a,changed_row->>'branch_id',ARRAY['master','admin','tutor'])
      OR (TG_OP='UPDATE' AND old_row->'branch_id' IS DISTINCT FROM new_row->'branch_id')
      OR (TG_OP='DELETE' AND a->>'role'<>'master') THEN RAISE EXCEPTION 'Asset scope denied' USING ERRCODE='42501'; END IF;
    IF TG_OP<>'DELETE' AND NOT portal_guard.staff_actor_name(a,new_row->>'updated_by') THEN RAISE EXCEPTION 'Asset operator denied' USING ERRCODE='42501'; END IF;
  ELSIF TG_TABLE_NAME='demo_asset_logs' THEN
    IF TG_OP<>'INSERT' OR NOT portal_guard.staff_actor_name(a,new_row->>'operator')
      OR NOT EXISTS(SELECT 1 FROM public.demo_assets d WHERE d.id::text=new_row->>'asset_id'
        AND portal_guard.operation_branch(a,d.branch_id,ARRAY['master','admin','tutor'])) THEN
      RAISE EXCEPTION 'Asset log scope denied' USING ERRCODE='42501';
    END IF;
  ELSIF TG_TABLE_NAME='competition_registrations' THEN
    IF NOT portal_guard.operation_branch(a,changed_row->>'branch_id',ARRAY['master','admin']) THEN RAISE EXCEPTION 'Registration scope denied' USING ERRCODE='42501'; END IF;
    IF admin_actor THEN
      IF TG_OP='INSERT' AND (new_row->>'status' IS DISTINCT FROM 'Pending' OR nullif(new_row->>'reference_id','') IS NOT NULL) THEN
        RAISE EXCEPTION 'Registration approval denied' USING ERRCODE='42501';
      ELSIF TG_OP='UPDATE' AND (old_row->>'status' IS DISTINCT FROM 'Pending' OR new_row->>'status' IS DISTINCT FROM 'Pending'
        OR old_row-ARRAY['student_name','field_data'] IS DISTINCT FROM new_row-ARRAY['student_name','field_data']) THEN
        RAISE EXCEPTION 'Approved registration is protected' USING ERRCODE='42501';
      ELSIF TG_OP='DELETE' AND old_row->>'status' IS DISTINCT FROM 'Pending' THEN
        RAISE EXCEPTION 'Approved registration cannot be withdrawn' USING ERRCODE='42501';
      END IF;
    END IF;
  ELSE RAISE EXCEPTION 'Unsupported Portal operation' USING ERRCODE='42501';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;

REVOKE ALL ON FUNCTION portal_guard.operation_pending_items(jsonb),
  portal_guard.operation_pending_items(jsonb,text),
  portal_guard.operation_write_guard() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION portal_guard.operation_pending_items(jsonb),
  portal_guard.operation_pending_items(jsonb,text),
  portal_guard.operation_write_guard() TO anon;

NOTIFY pgrst, 'reload schema';
COMMIT;
