-- Fragment: install inside portal-boundary.sql's guarded migration transaction.
-- Requires portal_guard.actor(): STABLE, server-ticket-bound JSONB or NULL.
-- portal-staff.sql supplies staff_actor_name() for exact current display names.
-- The parent migration enables RLS, removes old policies, grants only required
-- table verbs and revokes authenticated/PUBLIC access. No service_role changes.
-- These are authorization boundaries, not cross-table stock transactions.

CREATE FUNCTION portal_guard.operation_role(a jsonb, allowed text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path='' AS $$
  SELECT coalesce(jsonb_typeof(a)='object' AND nullif(a->>'id','') IS NOT NULL
    AND nullif(a->>'branchId','') IS NOT NULL AND a->>'role'=ANY(allowed),false)
$$;
CREATE FUNCTION portal_guard.operation_branch(a jsonb, target text, allowed text[]) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path='' AS $$
  SELECT portal_guard.operation_role(a,allowed)
    AND (a->>'role'='master' OR (target IS NOT NULL AND target=a->>'branchId'))
$$;
CREATE FUNCTION portal_guard.operation_items_match(before_items jsonb, after_items jsonb, editable text[]) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path='' AS $$
BEGIN
  IF jsonb_typeof(before_items) IS DISTINCT FROM 'array' OR jsonb_typeof(after_items) IS DISTINCT FROM 'array' THEN RETURN false; END IF;
  IF jsonb_array_length(before_items)<>jsonb_array_length(after_items) THEN RETURN false; END IF;
  RETURN NOT EXISTS(SELECT 1 FROM jsonb_array_elements(before_items) WITH ORDINALITY b(item,n)
    JOIN jsonb_array_elements(after_items) WITH ORDINALITY a(item,n) USING(n)
    WHERE jsonb_typeof(b.item) IS DISTINCT FROM 'object' OR jsonb_typeof(a.item) IS DISTINCT FROM 'object'
      OR b.item-editable IS DISTINCT FROM a.item-editable);
END $$;
CREATE FUNCTION portal_guard.operation_pending_items(items jsonb, app_type text) RETURNS boolean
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
CREATE FUNCTION portal_guard.operation_pending_items(items jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path='' AS $$
  SELECT portal_guard.operation_pending_items(items, NULL::text)
$$;

-- A bounded internal lookup verifies the whole class of dispatch rows, including
-- legacy rows which caller RLS might hide. The actor and application's origin
-- are checked before returning the boolean; no row or credentials are returned.
CREATE FUNCTION portal_guard.operation_dispatch_state(application_target text, home text, complete boolean) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
  SELECT portal_guard.operation_branch((SELECT portal_guard.actor()),home,ARRAY['master','admin','tutor'])
    AND EXISTS(SELECT 1 FROM public.applications a WHERE a.id=application_target AND a."fromBranchId"=home)
    AND EXISTS(SELECT 1 FROM public.distribution_records d WHERE d.application_id=application_target)
    AND NOT EXISTS(SELECT 1 FROM public.distribution_records d WHERE d.application_id=application_target
      AND (d.branch_id IS DISTINCT FROM home OR d.status NOT IN ('Pending','Distributed') OR d.status IS NULL))
    AND CASE WHEN complete THEN NOT EXISTS(SELECT 1 FROM public.distribution_records d WHERE d.application_id=application_target AND d.status<>'Distributed')
      ELSE EXISTS(SELECT 1 FROM public.distribution_records d WHERE d.application_id=application_target AND d.status='Pending') END
$$;

CREATE FUNCTION portal_guard.operation_write_guard() RETURNS trigger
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
      -- Head-office Admin (branchId='main') may manage the full lifecycle of
      -- main's own applications (including TQUK, Part, and self-branch Material);
      -- non-main branch Admins remain forbidden from self-approval.
      IF admin_actor AND home='main' AND old_status='Pending' AND new_status='Pending Payment'
        AND old_row-ARRAY['status','referenceId','reference_id','items'] IS NOT DISTINCT FROM new_row-ARRAY['status','referenceId','reference_id','items']
        AND jsonb_typeof(new_row->'items')='array' AND jsonb_array_length(new_row->'items')>0 THEN RETURN NEW; END IF;
      IF admin_actor AND home='main' AND old_status='Pending Payment' AND new_status='Partially Confirmed'
        AND old_row-'status' IS NOT DISTINCT FROM new_row-'status' THEN RETURN NEW; END IF;
      IF admin_actor AND home='main' AND old_row->>'type'='TQUK' AND old_status='Pending' AND new_status='Completed'
        AND old_row-ARRAY['status','items'] IS NOT DISTINCT FROM new_row-ARRAY['status','items']
        AND portal_guard.operation_items_match(old_row->'items',new_row->'items',ARRAY['expectedCompletionDate','courseNumber']) THEN RETURN NEW; END IF;
      IF admin_actor AND home='main' AND old_row->>'type'='TQUK' AND old_status='Partially Confirmed' AND new_status='Pending Payment'
        AND old_row-ARRAY['status','referenceId','reference_id'] IS NOT DISTINCT FROM new_row-ARRAY['status','referenceId','reference_id'] THEN RETURN NEW; END IF;
      IF admin_actor AND home='main' AND old_row->>'type'='TQUK' AND old_status='Pending Payment' AND new_status='Confirmed'
        AND old_row-'status' IS NOT DISTINCT FROM new_row-'status' THEN RETURN NEW; END IF;
      IF admin_actor AND home='main' AND old_row->>'type'='TQUK' AND old_status='Confirmed' AND new_status='Shipped'
        AND old_row-ARRAY['status','shippedAt'] IS NOT DISTINCT FROM new_row-ARRAY['status','shippedAt'] THEN RETURN NEW; END IF;
      IF admin_actor AND home='main' AND old_row->>'type'='Part' AND old_status='Partially Confirmed' AND new_status='Shipped'
        AND old_row-ARRAY['status','shippedAt'] IS NOT DISTINCT FROM new_row-ARRAY['status','shippedAt'] THEN RETURN NEW; END IF;
      IF admin_actor AND home='main' AND old_row->>'type'='Material' AND old_row->>'toBranchId'='main'
        AND old_status='Partially Confirmed' AND new_status='Shipped'
        AND old_row-ARRAY['status','shippedAt','tracking_number','items'] IS NOT DISTINCT FROM new_row-ARRAY['status','shippedAt','tracking_number','items']
        AND jsonb_typeof(new_row->'items')='array' AND jsonb_array_length(new_row->'items')>0 THEN RETURN NEW; END IF;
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

REVOKE ALL ON FUNCTION portal_guard.operation_role(jsonb,text[]),portal_guard.operation_branch(jsonb,text,text[]),
  portal_guard.operation_items_match(jsonb,jsonb,text[]),portal_guard.operation_pending_items(jsonb),portal_guard.operation_pending_items(jsonb,text),
  portal_guard.operation_dispatch_state(text,text,boolean),portal_guard.operation_write_guard() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION portal_guard.operation_role(jsonb,text[]),portal_guard.operation_branch(jsonb,text,text[]),
  portal_guard.operation_items_match(jsonb,jsonb,text[]),portal_guard.operation_pending_items(jsonb),portal_guard.operation_pending_items(jsonb,text),
  portal_guard.operation_dispatch_state(text,text,boolean),portal_guard.operation_write_guard() TO anon;

CREATE POLICY portal_items_read ON public.inventory_items FOR SELECT TO anon USING
  (portal_guard.operation_role((SELECT portal_guard.actor()),ARRAY['master','admin','tutor']));
CREATE POLICY portal_items_insert ON public.inventory_items FOR INSERT TO anon WITH CHECK
  (portal_guard.operation_role((SELECT portal_guard.actor()),ARRAY['master']));
CREATE POLICY portal_items_update ON public.inventory_items FOR UPDATE TO anon USING
  (portal_guard.operation_role((SELECT portal_guard.actor()),ARRAY['master'])) WITH CHECK
  (portal_guard.operation_role((SELECT portal_guard.actor()),ARRAY['master']));
CREATE POLICY portal_items_delete ON public.inventory_items FOR DELETE TO anon USING
  (portal_guard.operation_role((SELECT portal_guard.actor()),ARRAY['master']));

CREATE POLICY portal_stocks_read ON public.stocks FOR SELECT TO anon USING
  (portal_guard.operation_branch((SELECT portal_guard.actor()),branch_id,ARRAY['master','admin','tutor']));
CREATE POLICY portal_stocks_insert ON public.stocks FOR INSERT TO anon WITH CHECK
  (portal_guard.operation_branch((SELECT portal_guard.actor()),branch_id,ARRAY['master','admin','tutor']));
CREATE POLICY portal_stocks_update ON public.stocks FOR UPDATE TO anon USING
  (portal_guard.operation_branch((SELECT portal_guard.actor()),branch_id,ARRAY['master','admin','tutor'])) WITH CHECK
  (portal_guard.operation_branch((SELECT portal_guard.actor()),branch_id,ARRAY['master','admin','tutor']));
CREATE POLICY portal_stocks_delete ON public.stocks FOR DELETE TO anon USING
  (portal_guard.operation_role((SELECT portal_guard.actor()),ARRAY['master']));

CREATE POLICY portal_ledger_read ON public.stock_movements FOR SELECT TO anon USING
  (portal_guard.operation_branch((SELECT portal_guard.actor()),branch_id,ARRAY['master','admin']) OR
    (current_setting('request.method',true)='POST' AND operator=(SELECT portal_guard.actor())->>'username'
      AND portal_guard.operation_branch((SELECT portal_guard.actor()),branch_id,ARRAY['tutor'])));
-- The POST-only tutor SELECT supports INSERT RETURNING. The server gateway
-- forbids tutor upsert and embedded projections; ordinary GET remains denied.
CREATE POLICY portal_ledger_insert ON public.stock_movements FOR INSERT TO anon WITH CHECK
  (portal_guard.operation_branch((SELECT portal_guard.actor()),branch_id,ARRAY['master','admin','tutor']));
CREATE POLICY portal_ledger_delete ON public.stock_movements FOR DELETE TO anon USING
  (portal_guard.operation_role((SELECT portal_guard.actor()),ARRAY['master']));

CREATE POLICY portal_stocktake_read ON public.stocktake_records FOR SELECT TO anon USING
  (portal_guard.operation_branch((SELECT portal_guard.actor()),"branchId",ARRAY['master','admin']));
CREATE POLICY portal_stocktake_insert ON public.stocktake_records FOR INSERT TO anon WITH CHECK
  (portal_guard.operation_branch((SELECT portal_guard.actor()),"branchId",ARRAY['master','admin']));
CREATE POLICY portal_stocktake_update ON public.stocktake_records FOR UPDATE TO anon USING
  (portal_guard.operation_branch((SELECT portal_guard.actor()),"branchId",ARRAY['master','admin'])) WITH CHECK
  (portal_guard.operation_branch((SELECT portal_guard.actor()),"branchId",ARRAY['master','admin']));
CREATE POLICY portal_stocktake_delete ON public.stocktake_records FOR DELETE TO anon USING
  (portal_guard.operation_role((SELECT portal_guard.actor()),ARRAY['master']));

CREATE POLICY portal_applications_read ON public.applications FOR SELECT TO anon USING
  (portal_guard.operation_branch((SELECT portal_guard.actor()),"fromBranchId",ARRAY['master','admin','tutor']));
-- Tutor reads support timeout reconciliation; the gateway returns only safe
-- status/identity metadata with items:[], and never account credentials.
CREATE POLICY portal_applications_insert ON public.applications FOR INSERT TO anon WITH CHECK
  (portal_guard.operation_branch((SELECT portal_guard.actor()),"fromBranchId",ARRAY['master','admin']));
CREATE POLICY portal_applications_update ON public.applications FOR UPDATE TO anon USING
  (portal_guard.operation_branch((SELECT portal_guard.actor()),"fromBranchId",ARRAY['master','admin','tutor'])) WITH CHECK
  (portal_guard.operation_branch((SELECT portal_guard.actor()),"fromBranchId",ARRAY['master','admin','tutor']));
CREATE POLICY portal_applications_delete ON public.applications FOR DELETE TO anon USING
  (portal_guard.operation_branch((SELECT portal_guard.actor()),"fromBranchId",ARRAY['master','admin']));

CREATE POLICY portal_distribution_read ON public.distribution_records FOR SELECT TO anon USING
  (portal_guard.operation_branch((SELECT portal_guard.actor()),branch_id,ARRAY['master','admin','tutor']));
CREATE POLICY portal_distribution_insert ON public.distribution_records FOR INSERT TO anon WITH CHECK
  (portal_guard.operation_branch((SELECT portal_guard.actor()),branch_id,ARRAY['master','admin']));
CREATE POLICY portal_distribution_update ON public.distribution_records FOR UPDATE TO anon USING
  (portal_guard.operation_branch((SELECT portal_guard.actor()),branch_id,ARRAY['master','admin','tutor'])) WITH CHECK
  (portal_guard.operation_branch((SELECT portal_guard.actor()),branch_id,ARRAY['master','admin','tutor']));
CREATE POLICY portal_distribution_delete ON public.distribution_records FOR DELETE TO anon USING
  (portal_guard.operation_branch((SELECT portal_guard.actor()),branch_id,ARRAY['master','admin','tutor']));

CREATE POLICY portal_assets_read ON public.demo_assets FOR SELECT TO anon USING
  (portal_guard.operation_branch((SELECT portal_guard.actor()),branch_id,ARRAY['master','admin','tutor']));
CREATE POLICY portal_assets_insert ON public.demo_assets FOR INSERT TO anon WITH CHECK
  (portal_guard.operation_branch((SELECT portal_guard.actor()),branch_id,ARRAY['master','admin','tutor']));
CREATE POLICY portal_assets_update ON public.demo_assets FOR UPDATE TO anon USING
  (portal_guard.operation_branch((SELECT portal_guard.actor()),branch_id,ARRAY['master','admin','tutor'])) WITH CHECK
  (portal_guard.operation_branch((SELECT portal_guard.actor()),branch_id,ARRAY['master','admin','tutor']));
CREATE POLICY portal_assets_delete ON public.demo_assets FOR DELETE TO anon USING
  (portal_guard.operation_role((SELECT portal_guard.actor()),ARRAY['master']));
CREATE POLICY portal_asset_logs_read ON public.demo_asset_logs FOR SELECT TO anon USING
  (portal_guard.operation_role((SELECT portal_guard.actor()),ARRAY['master']) OR EXISTS(SELECT 1 FROM public.demo_assets d
    WHERE d.id=asset_id AND portal_guard.operation_branch((SELECT portal_guard.actor()),d.branch_id,ARRAY['admin','tutor'])));
CREATE POLICY portal_asset_logs_insert ON public.demo_asset_logs FOR INSERT TO anon WITH CHECK
  (EXISTS(SELECT 1 FROM public.demo_assets d WHERE d.id=asset_id
    AND portal_guard.operation_branch((SELECT portal_guard.actor()),d.branch_id,ARRAY['master','admin','tutor'])));

CREATE POLICY portal_registrations_read ON public.competition_registrations FOR SELECT TO anon USING
  (portal_guard.operation_branch((SELECT portal_guard.actor()),branch_id,ARRAY['master','admin']));
CREATE POLICY portal_registrations_insert ON public.competition_registrations FOR INSERT TO anon WITH CHECK
  (portal_guard.operation_branch((SELECT portal_guard.actor()),branch_id,ARRAY['master','admin']));
CREATE POLICY portal_registrations_update ON public.competition_registrations FOR UPDATE TO anon USING
  (portal_guard.operation_branch((SELECT portal_guard.actor()),branch_id,ARRAY['master','admin'])) WITH CHECK
  (portal_guard.operation_branch((SELECT portal_guard.actor()),branch_id,ARRAY['master','admin']));
CREATE POLICY portal_registrations_delete ON public.competition_registrations FOR DELETE TO anon USING
  (portal_guard.operation_branch((SELECT portal_guard.actor()),branch_id,ARRAY['master','admin']));

DO $$ DECLARE table_name text; BEGIN
  FOREACH table_name IN ARRAY ARRAY['inventory_items','stocks','stock_movements','stocktake_records','applications',
    'distribution_records','demo_assets','demo_asset_logs','competition_registrations'] LOOP
    EXECUTE format('CREATE TRIGGER portal_operation_write_guard BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION portal_guard.operation_write_guard()',table_name);
  END LOOP;
END $$;
