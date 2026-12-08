-- Consolidated, idempotent Portal permission hotfix migration (2026-12-08).
-- Safe to run directly in Supabase SQL Editor even if earlier hotfixes were
-- already applied (or skipped). Changes zero user records and keeps all
-- Master-only, cross-branch, and salary/pay security boundaries enforced.
--
-- Covers:
--   1. School courses & sessions:
--      - Harden Tutor/Admin/Trainee leave requests (canonical id + unique
--        username/tutor_id match, normalized statuses, stale mirror tolerance).
--      - Restore Public Pool / substitute visibility and race-safe claiming
--        of genuinely vacant slots without allowing pay/progress tampering.
--   2. Attendance & Tutor Shifts:
--      - Share staff pool between Main HQ ('main') and Fortress Hill
--        ('fortress-hill') in both directions while keeping all other branches
--        strictly isolated.
--   3. Expense Claims:
--      - Allow non-main Tutors, Trainees and Branch Admins to submit, view,
--        edit and withdraw their own claims attributed to either their home
--        branch or 'main' (HQ), while keeping monetary approvals Master-only.
--      - Allow Main HQ / Fortress Hill Admins to collect physical receipts for
--        their shared pool without touching unrelated franchise branches.
--   4. Applications:
--      - Allow branch Admins to submit Exam applications (including legacy
--        confirmedQty=1 / accountUser).
--      - Allow HQ Admin (branchId='main') to manage main's own application
--        lifecycle (Account, Certificate, Exam, TQUK, Part, self-branch
--        Material) while keeping cross-branch approvals Master-only.

BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '20s';

-- ============================================================================
-- PART 1: Staff functions, trigger, and RLS policies
-- ============================================================================

CREATE OR REPLACE FUNCTION portal_guard.staff_actor_matches(a jsonb, candidate text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT a IS NOT DISTINCT FROM (select portal_guard.actor())
    AND coalesce(portal_guard.staff_active(a), false)
    AND nullif(btrim(candidate), '') IS NOT NULL
    AND (
      candidate = a->>'id'
      OR EXISTS(
        SELECT 1 FROM public.users u
        WHERE u.id = a->>'id'
          AND lower(btrim(candidate)) IN (
            lower(btrim(u.id)),
            nullif(lower(btrim(coalesce(u.username, ''))), ''),
            nullif(lower(btrim(coalesce(u.tutor_id, ''))), '')
          )
      )
    )
$$;

CREATE OR REPLACE FUNCTION portal_guard.staff_lesson_owned(a jsonb, row_data jsonb) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path = pg_catalog AS $$
DECLARE assistants jsonb;
BEGIN
  IF NOT coalesce(portal_guard.staff_active(a),false) OR a->>'role' NOT IN ('admin','tutor','trainee') THEN RETURN false; END IF;
  IF portal_guard.staff_actor_matches(a, row_data->>'main_tutor_id')
    AND coalesce(nullif(lower(btrim(row_data->>'main_tutor_status')),''),'assigned') IN ('assigned','leave_requested') THEN RETURN true; END IF;
  assistants := portal_guard.staff_assistants(row_data);
  IF assistants IS NULL THEN RETURN false; END IF;
  IF jsonb_array_length(assistants)>0 THEN
    RETURN EXISTS(SELECT 1 FROM jsonb_array_elements(assistants) e
      WHERE portal_guard.staff_actor_matches(a, e->>'tutor_id')
        AND coalesce(nullif(lower(btrim(e->>'status')),''),'assigned') IN ('assigned','leave_requested'));
  END IF;
  RETURN coalesce(portal_guard.staff_actor_matches(a, row_data->>'assistant_tutor_id')
    AND coalesce(nullif(lower(btrim(row_data->>'assistant_tutor_status')),''),'assigned') IN ('assigned','leave_requested'),false);
END $$;

CREATE OR REPLACE FUNCTION portal_guard.staff_lesson_public(a jsonb, row_data jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
DECLARE assistants jsonb;
BEGIN
  IF NOT coalesce(portal_guard.staff_active(a),false) OR a->>'role' NOT IN ('admin','tutor','trainee') THEN RETURN false; END IF;
  IF coalesce((row_data->>'is_public_pool')::boolean, false) IS NOT TRUE THEN RETURN false; END IF;
  IF nullif(btrim(coalesce(row_data->>'main_tutor_id','')),'') IS NULL
    AND coalesce(nullif(lower(btrim(row_data->>'main_tutor_status')),''),'vacant')='vacant' THEN RETURN true; END IF;
  assistants := portal_guard.staff_assistants(row_data);
  IF assistants IS NULL THEN RETURN false; END IF;
  IF jsonb_array_length(assistants)>0 THEN
    RETURN EXISTS(SELECT 1 FROM jsonb_array_elements(assistants) e
      WHERE nullif(btrim(coalesce(e->>'tutor_id','')),'') IS NULL
        AND coalesce(nullif(lower(btrim(e->>'status')),''),'vacant')='vacant');
  END IF;
  RETURN nullif(btrim(coalesce(row_data->>'assistant_tutor_id','')),'') IS NULL
    AND lower(btrim(coalesce(row_data->>'assistant_tutor_status','')))='vacant';
END $$;

CREATE OR REPLACE FUNCTION portal_guard.attendance_branch_allowed(actor_branch text, target_branch text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT coalesce(actor_branch,'')<>'' AND coalesce(target_branch,'')<>''
    AND (actor_branch=target_branch OR (actor_branch IN ('main','fortress-hill') AND target_branch IN ('main','fortress-hill')))
$$;

CREATE OR REPLACE FUNCTION portal_guard.expense_own_branch_allowed(actor_branch text, target_branch text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT coalesce(actor_branch,'')<>'' AND coalesce(target_branch,'')<>''
    AND (target_branch=actor_branch OR target_branch='main' OR portal_guard.attendance_branch_allowed(actor_branch, target_branch))
$$;

CREATE OR REPLACE FUNCTION portal_guard.attendance_subject(a jsonb, subject_id text, target_branch text, display_name text DEFAULT NULL) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT a IS NOT DISTINCT FROM (select portal_guard.actor()) AND coalesce(portal_guard.staff_active(a),false)
    AND (a->>'role'='master' OR portal_guard.attendance_branch_allowed(a->>'branchId',target_branch))
    AND EXISTS(SELECT 1 FROM public.users u WHERE u.id=subject_id AND u.role IN ('master','admin','tutor','trainee')
      AND (a->>'role'='master' OR portal_guard.attendance_branch_allowed(a->>'branchId',u."branchId"))
      AND (display_name IS NULL OR display_name=u.username OR display_name=u.full_name))
$$;

CREATE OR REPLACE FUNCTION portal_guard.staff_write() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  a jsonb; n jsonb; o jsonb; allowed text[]; old_assts jsonb; new_assts jsonb; merged jsonb;
  old_slot jsonb; new_slot jsonb; slot_index integer;
  leave_changed boolean := false; claim_changed boolean := false;
  is_owned boolean := false; is_public boolean := false;
  old_receipt jsonb; new_receipt jsonb;
BEGIN
  IF current_user<>'anon' THEN IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF; END IF;
  a := portal_guard.actor();
  IF NOT coalesce(portal_guard.staff_active(a),false) THEN RAISE EXCEPTION 'Verified Portal identity required' USING ERRCODE='42501'; END IF;
  IF a->>'role'='master' THEN IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF; END IF;
  IF TG_OP<>'DELETE' THEN n := to_jsonb(NEW); END IF;
  IF TG_OP<>'INSERT' THEN o := to_jsonb(OLD); END IF;

  IF TG_TABLE_NAME='attendance_logs' THEN
    IF a->>'role' NOT IN ('admin','terminal') OR coalesce(a->>'branchId','')=''
      OR NOT portal_guard.attendance_branch_allowed(a->>'branchId', coalesce(n->>'branch_id',o->>'branch_id'))
      OR (o IS NOT NULL AND NOT portal_guard.attendance_branch_allowed(a->>'branchId', o->>'branch_id')) THEN
      RAISE EXCEPTION 'Attendance scope denied' USING ERRCODE='42501';
    END IF;
    IF TG_OP='DELETE' THEN
      IF a->>'role'<>'admin' THEN RAISE EXCEPTION 'Attendance deletion denied' USING ERRCODE='42501'; END IF;
      RETURN OLD;
    END IF;
    IF coalesce(n->>'type','') NOT IN ('IN','OUT') OR n->>'timestamp' IS NULL OR coalesce((n->>'lunch_minutes')::integer,0)<0
      OR (n->>'type'='IN' AND coalesce((n->>'lunch_minutes')::integer,0)<>0) THEN
      RAISE EXCEPTION 'Invalid attendance data' USING ERRCODE='42501';
    END IF;
    IF TG_OP='INSERT' THEN
      IF NOT portal_guard.attendance_subject(a,n->>'user_id',n->>'branch_id',n->>'username')
        OR nullif(n->>'verified_by','') IS NOT NULL OR n->>'verified_at' IS NOT NULL THEN
        RAISE EXCEPTION 'Attendance actor or verification denied' USING ERRCODE='42501';
      END IF;
    ELSE
      IF a->>'role'<>'admin' OR (n-ARRAY['timestamp','original_timestamp','purpose','lunch_minutes','verified_by','verified_at'])
          IS DISTINCT FROM (o-ARRAY['timestamp','original_timestamp','purpose','lunch_minutes','verified_by','verified_at']) THEN
        RAISE EXCEPTION 'Attendance fields denied' USING ERRCODE='42501';
      END IF;
      IF n->>'verified_by' IS DISTINCT FROM o->>'verified_by' AND nullif(n->>'verified_by','') IS NOT NULL
        AND NOT portal_guard.staff_actor_name(a,n->>'verified_by') THEN RAISE EXCEPTION 'Reviewer mismatch' USING ERRCODE='42501'; END IF;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME='tutor_shifts' THEN
    IF a->>'role' NOT IN ('admin','tutor','trainee') OR coalesce(a->>'branchId','')=''
      OR NOT portal_guard.attendance_branch_allowed(a->>'branchId', coalesce(n->>'branch_id',o->>'branch_id'))
      OR (o IS NOT NULL AND NOT portal_guard.attendance_branch_allowed(a->>'branchId', o->>'branch_id'))
      OR (a->>'role'<>'admin' AND coalesce(n->>'tutor_id',o->>'tutor_id') IS DISTINCT FROM a->>'id') THEN
      RAISE EXCEPTION 'Shift scope denied' USING ERRCODE='42501';
    END IF;
    IF TG_OP='DELETE' THEN
      IF a->>'role'<>'admin' AND o->>'status'<>'pending' THEN RAISE EXCEPTION 'Reviewed shift deletion denied' USING ERRCODE='42501'; END IF;
      RETURN OLD;
    END IF;
    IF TG_OP='INSERT' AND NOT portal_guard.attendance_subject(a,n->>'tutor_id',n->>'branch_id',n->>'tutor_name') THEN
      RAISE EXCEPTION 'Shift subject denied' USING ERRCODE='42501';
    END IF;
    IF coalesce(n->>'status','') NOT IN ('pending','approved','declined','cancelled') OR n->>'updated_by' IS DISTINCT FROM a->>'username' THEN
      RAISE EXCEPTION 'Shift state or actor denied' USING ERRCODE='42501';
    END IF;
    IF TG_OP='UPDATE' AND (n-ARRAY['shift_date','available_start_time','available_end_time','approved_start_time','approved_end_time','status','tutor_note','admin_note','updated_at','updated_by'])
      IS DISTINCT FROM (o-ARRAY['shift_date','available_start_time','available_end_time','approved_start_time','approved_end_time','status','tutor_note','admin_note','updated_at','updated_by']) THEN
      RAISE EXCEPTION 'Shift identity is immutable' USING ERRCODE='42501';
    END IF;
    IF a->>'role'<>'admin' THEN
      IF n->>'status' IS DISTINCT FROM 'pending' OR (o IS NOT NULL AND o->>'status' IS DISTINCT FROM 'pending')
        OR nullif(n->>'approved_start_time','') IS NOT NULL OR nullif(n->>'approved_end_time','') IS NOT NULL
        OR (TG_OP='INSERT' AND NOT portal_guard.staff_empty_shift_admin(n->>'admin_note'))
        OR (TG_OP='UPDATE' AND n->>'admin_note' IS DISTINCT FROM o->>'admin_note'
          AND NOT (portal_guard.staff_empty_shift_admin(n->>'admin_note') AND portal_guard.staff_empty_shift_admin(o->>'admin_note'))) THEN
        RAISE EXCEPTION 'Shift review fields denied' USING ERRCODE='42501';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME='expense_claims' THEN
    IF a->>'role' NOT IN ('admin','tutor','trainee') OR coalesce(a->>'branchId','')='' THEN
      RAISE EXCEPTION 'Expense scope denied' USING ERRCODE='42501';
    END IF;
    IF TG_OP='DELETE' THEN
      IF o->>'applicant_id' IS DISTINCT FROM a->>'id' OR o->>'status'<>'pending' THEN RAISE EXCEPTION 'Expense withdrawal denied' USING ERRCODE='42501'; END IF;
      RETURN OLD;
    END IF;
    new_receipt := portal_guard.staff_claim_receipt(n->>'notes');
    old_receipt := portal_guard.staff_claim_receipt(o->>'notes');
    IF TG_OP='INSERT' THEN
      IF n->>'applicant_id' IS DISTINCT FROM a->>'id' OR n->>'applicant_role' IS DISTINCT FROM a->>'role'
        OR NOT portal_guard.expense_own_branch_allowed(a->>'branchId', n->>'branch_id')
        OR NOT portal_guard.staff_actor_name(a, n->>'applicant_name')
        OR n->>'status' IS DISTINCT FROM 'pending' OR nullif(n->>'reject_reason','') IS NOT NULL
        OR nullif(n->>'reviewed_by','') IS NOT NULL OR nullif(n->>'reviewed_at','') IS NOT NULL
        OR nullif(n->>'master_payment_proof_url','') IS NOT NULL OR nullif(n->>'master_paid_at','') IS NOT NULL
        OR new_receipt IS DISTINCT FROM portal_guard.staff_claim_receipt(NULL) THEN
        RAISE EXCEPTION 'Expense submission fields denied' USING ERRCODE='42501';
      END IF;
    ELSIF o->>'applicant_id'=a->>'id' AND o->>'status' IN ('pending','rejected') THEN
      IF NOT portal_guard.expense_own_branch_allowed(a->>'branchId', n->>'branch_id') THEN
        RAISE EXCEPTION 'Expense scope denied' USING ERRCODE='42501';
      END IF;
      allowed := ARRAY['branch_id','title','category','amount','receipt_url','payment_method','payme_qr_url','payment_account_info','notes','updated_at','status','reject_reason'];
      IF (n-allowed) IS DISTINCT FROM (o-allowed) OR coalesce(n->>'status','') NOT IN ('pending','rejected')
        OR (o->>'status'='pending' AND n->>'status' IS DISTINCT FROM 'pending')
        OR (o->>'status'='rejected' AND n->>'status'='pending' AND nullif(n->>'reject_reason','') IS NOT NULL)
        OR (n->>'status'=o->>'status' AND n->>'reject_reason' IS DISTINCT FROM o->>'reject_reason')
        OR (a->>'role'<>'admin' AND new_receipt IS DISTINCT FROM old_receipt) THEN
        RAISE EXCEPTION 'Expense owner fields denied' USING ERRCODE='42501';
      END IF;
    ELSIF a->>'role'='admin' THEN
      IF NOT portal_guard.attendance_branch_allowed(a->>'branchId', o->>'branch_id')
        OR n->>'branch_id' IS DISTINCT FROM o->>'branch_id' THEN
        RAISE EXCEPTION 'Expense scope denied' USING ERRCODE='42501';
      END IF;
      IF (n-ARRAY['notes','updated_at']) IS DISTINCT FROM (o-ARRAY['notes','updated_at'])
        OR portal_guard.staff_claim_text(n->>'notes') IS DISTINCT FROM portal_guard.staff_claim_text(o->>'notes')
        OR (portal_guard.staff_claim_meta(n->>'notes')-ARRAY['is_physical','receipt_type','physical_receipt_received','physical_receipt_received_at','physical_receipt_received_by'])
          IS DISTINCT FROM (portal_guard.staff_claim_meta(o->>'notes')-ARRAY['is_physical','receipt_type','physical_receipt_received','physical_receipt_received_at','physical_receipt_received_by']) THEN
        RAISE EXCEPTION 'Only receipt collection fields may change' USING ERRCODE='42501';
      END IF;
    ELSE RAISE EXCEPTION 'Reviewed expense edit denied' USING ERRCODE='42501'; END IF;
    IF n->>'amount' IS NULL OR (n->>'amount')::numeric<0 OR (n->>'amount')::numeric='NaN'::numeric THEN RAISE EXCEPTION 'Invalid expense amount' USING ERRCODE='42501'; END IF;
    IF a->>'role'='admin' AND new_receipt IS DISTINCT FROM old_receipt THEN
      IF coalesce(new_receipt->>'received','') NOT IN ('true','false')
        OR (new_receipt->>'received'='true' AND (new_receipt->>'at' IS NULL OR NOT portal_guard.staff_actor_name(a,new_receipt->>'by')))
        OR (new_receipt->>'received'='false' AND (new_receipt->>'at' IS NOT NULL OR new_receipt->>'by' IS NOT NULL)) THEN
        RAISE EXCEPTION 'Receipt collector mismatch' USING ERRCODE='42501';
      END IF;
    END IF;
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME='school_courses' OR TG_OP<>'UPDATE' THEN RAISE EXCEPTION 'Course management denied' USING ERRCODE='42501'; END IF;
  is_owned := portal_guard.staff_lesson_owned(a, o);
  is_public := portal_guard.staff_lesson_public(a, o);
  IF NOT (is_owned OR is_public) THEN RAISE EXCEPTION 'Course management denied' USING ERRCODE='42501'; END IF;
  allowed := ARRAY['progress_note','progress_photos','is_checked_in','check_in_time','check_in_tutor_id','check_in_tutor_name','main_tutor_id','main_tutor_status','assistant_tutor_id','assistant_tutor_status','assistant_tutors','is_public_pool'];
  IF (n-allowed) IS DISTINCT FROM (o-allowed) THEN RAISE EXCEPTION 'Lesson schedule and pay are immutable' USING ERRCODE='42501'; END IF;

  IF n->>'main_tutor_id' IS DISTINCT FROM o->>'main_tutor_id' THEN
    IF NOT is_public
      OR nullif(btrim(coalesce(o->>'main_tutor_id','')),'') IS NOT NULL
      OR coalesce(nullif(lower(btrim(o->>'main_tutor_status')),''),'vacant')<>'vacant'
      OR n->>'main_tutor_id' IS DISTINCT FROM a->>'id'
      OR n->>'main_tutor_status' IS DISTINCT FROM 'assigned' THEN
      RAISE EXCEPTION 'Main tutor claim denied' USING ERRCODE='42501';
    END IF;
    claim_changed := true;
  ELSIF n->>'main_tutor_status' IS DISTINCT FROM o->>'main_tutor_status' THEN
    IF NOT is_owned
      OR NOT portal_guard.staff_actor_matches(a, o->>'main_tutor_id')
      OR coalesce(nullif(lower(btrim(o->>'main_tutor_status')),''),'assigned')<>'assigned'
      OR n->>'main_tutor_status' IS DISTINCT FROM 'leave_requested' THEN
      RAISE EXCEPTION 'Main tutor leave denied' USING ERRCODE='42501';
    END IF;
    leave_changed := true;
  END IF;

  old_assts := portal_guard.staff_assistants(o); new_assts := portal_guard.staff_assistants(n);
  IF n->'assistant_tutors' IS DISTINCT FROM o->'assistant_tutors' THEN
    IF old_assts IS NULL OR new_assts IS NULL OR jsonb_array_length(old_assts)=0
      OR jsonb_array_length(old_assts)<>jsonb_array_length(new_assts) THEN
      RAISE EXCEPTION 'Assistant slots are immutable' USING ERRCODE='42501';
    END IF;
    merged := '[]'::jsonb;
    FOR slot_index IN 0..jsonb_array_length(old_assts)-1 LOOP
      old_slot := old_assts->slot_index; new_slot := new_assts->slot_index;
      IF EXISTS(SELECT 1 FROM jsonb_each(new_slot - ARRAY['status','tutor_id']) entry WHERE entry.value IS DISTINCT FROM old_slot->entry.key) THEN
        RAISE EXCEPTION 'Assistant identity and pay are immutable' USING ERRCODE='42501';
      END IF;
      IF new_slot->>'tutor_id' IS DISTINCT FROM old_slot->>'tutor_id' THEN
        IF NOT is_public
          OR nullif(btrim(coalesce(old_slot->>'tutor_id','')),'') IS NOT NULL
          OR coalesce(nullif(lower(btrim(old_slot->>'status')),''),'vacant')<>'vacant'
          OR new_slot->>'tutor_id' IS DISTINCT FROM a->>'id'
          OR new_slot->>'status' IS DISTINCT FROM 'assigned' THEN
          RAISE EXCEPTION 'Assistant claim denied' USING ERRCODE='42501';
        END IF;
        old_slot := old_slot || jsonb_build_object('tutor_id', a->>'id', 'status', 'assigned');
        claim_changed := true;
      ELSIF new_slot->>'status' IS DISTINCT FROM old_slot->>'status' THEN
        IF NOT is_owned
          OR NOT portal_guard.staff_actor_matches(a, old_slot->>'tutor_id')
          OR coalesce(nullif(lower(btrim(old_slot->>'status')),''),'assigned')<>'assigned'
          OR new_slot->>'status' IS DISTINCT FROM 'leave_requested' THEN
          RAISE EXCEPTION 'Assistant leave denied' USING ERRCODE='42501';
        END IF;
        old_slot := old_slot || jsonb_build_object('status','leave_requested');
        leave_changed := true;
      END IF;
      merged := merged || jsonb_build_array(old_slot);
    END LOOP;
    NEW.assistant_tutors := CASE WHEN jsonb_typeof(o->'assistant_tutors')='string' THEN to_jsonb(merged::text) ELSE merged END;
  END IF;

  IF n->>'assistant_tutor_id' IS DISTINCT FROM o->>'assistant_tutor_id' THEN
    IF old_assts IS NULL THEN RAISE EXCEPTION 'Malformed assistant slots' USING ERRCODE='42501'; END IF;
    IF jsonb_array_length(old_assts)=0 THEN
      IF NOT is_public
        OR nullif(btrim(coalesce(o->>'assistant_tutor_id','')),'') IS NOT NULL
        OR lower(btrim(coalesce(o->>'assistant_tutor_status','')))<>'vacant'
        OR n->>'assistant_tutor_id' IS DISTINCT FROM a->>'id'
        OR n->>'assistant_tutor_status' IS DISTINCT FROM 'assigned' THEN
        RAISE EXCEPTION 'Legacy assistant claim denied' USING ERRCODE='42501';
      END IF;
      claim_changed := true;
    ELSIF NOT claim_changed
      OR n->>'assistant_tutor_id' IS DISTINCT FROM a->>'id'
      OR n->>'assistant_tutor_status' IS DISTINCT FROM 'assigned'
      OR portal_guard.staff_assistants(to_jsonb(NEW))->0->>'tutor_id' IS DISTINCT FROM a->>'id'
      OR portal_guard.staff_assistants(to_jsonb(NEW))->0->>'status' IS DISTINCT FROM 'assigned' THEN
      RAISE EXCEPTION 'Assistant mirror claim denied' USING ERRCODE='42501';
    END IF;
  ELSIF n->>'assistant_tutor_status' IS DISTINCT FROM o->>'assistant_tutor_status' THEN
    IF old_assts IS NULL THEN RAISE EXCEPTION 'Malformed assistant slots' USING ERRCODE='42501'; END IF;
    IF jsonb_array_length(old_assts)=0 THEN
      IF NOT is_owned
        OR NOT portal_guard.staff_actor_matches(a, o->>'assistant_tutor_id')
        OR coalesce(nullif(lower(btrim(o->>'assistant_tutor_status')),''),'assigned')<>'assigned'
        OR n->>'assistant_tutor_status' IS DISTINCT FROM 'leave_requested' THEN
        RAISE EXCEPTION 'Legacy assistant leave denied' USING ERRCODE='42501';
      END IF;
      leave_changed := true;
    ELSIF claim_changed
      AND n->>'assistant_tutor_status'='assigned'
      AND portal_guard.staff_assistants(to_jsonb(NEW))->0->>'tutor_id'=a->>'id'
      AND portal_guard.staff_assistants(to_jsonb(NEW))->0->>'status'='assigned' THEN
      NULL;
    ELSIF NOT is_owned
      OR NOT portal_guard.staff_actor_matches(a, old_assts->0->>'tutor_id')
      OR (nullif(btrim(coalesce(o->>'assistant_tutor_id','')),'') IS NOT NULL
        AND lower(btrim(o->>'assistant_tutor_id'))<>'none'
        AND NOT portal_guard.staff_actor_matches(a, o->>'assistant_tutor_id'))
      OR n->>'assistant_tutor_status' IS DISTINCT FROM 'leave_requested'
      OR portal_guard.staff_assistants(to_jsonb(NEW))->0->>'status' IS DISTINCT FROM 'leave_requested' THEN
      RAISE EXCEPTION 'Assistant mirror denied' USING ERRCODE='42501';
    END IF;
  END IF;

  IF claim_changed AND leave_changed THEN RAISE EXCEPTION 'Cannot claim and request leave together' USING ERRCODE='42501'; END IF;
  IF claim_changed THEN
    IF (n-ARRAY['main_tutor_id','main_tutor_status','assistant_tutor_id','assistant_tutor_status','assistant_tutors','is_public_pool'])
      IS DISTINCT FROM (o-ARRAY['main_tutor_id','main_tutor_status','assistant_tutor_id','assistant_tutor_status','assistant_tutors','is_public_pool']) THEN
      RAISE EXCEPTION 'Claim cannot rewrite progress' USING ERRCODE='42501';
    END IF;
    new_assts := portal_guard.staff_assistants(to_jsonb(NEW));
    NEW.is_public_pool :=
      (nullif(btrim(coalesce(NEW.main_tutor_id,'')),'') IS NULL
        AND coalesce(nullif(lower(btrim(NEW.main_tutor_status)),''),'vacant')='vacant')
      OR (
        CASE WHEN new_assts IS NOT NULL AND jsonb_array_length(new_assts)>0 THEN
          EXISTS(SELECT 1 FROM jsonb_array_elements(new_assts) e
            WHERE nullif(btrim(coalesce(e->>'tutor_id','')),'') IS NULL
              AND coalesce(nullif(lower(btrim(e->>'status')),''),'vacant')='vacant')
        ELSE
          nullif(btrim(coalesce(NEW.assistant_tutor_id,'')),'') IS NULL
            AND lower(btrim(coalesce(NEW.assistant_tutor_status,'')))='vacant'
        END
      );
    RETURN NEW;
  END IF;

  IF NOT is_owned THEN RAISE EXCEPTION 'Course management denied' USING ERRCODE='42501'; END IF;
  IF n->'is_public_pool' IS DISTINCT FROM o->'is_public_pool' THEN
    RAISE EXCEPTION 'Public pool status requires management' USING ERRCODE='42501';
  END IF;
  IF leave_changed AND (n-ARRAY['main_tutor_status','assistant_tutor_status','assistant_tutors'])
    IS DISTINCT FROM (o-ARRAY['main_tutor_status','assistant_tutor_status','assistant_tutors']) THEN
    RAISE EXCEPTION 'Leave cannot rewrite progress' USING ERRCODE='42501';
  END IF;
  IF o->>'is_checked_in'='true' OR nullif(o->>'check_in_tutor_id','') IS NOT NULL OR nullif(o->>'check_in_time','') IS NOT NULL
    OR nullif(o->>'check_in_tutor_name','') IS NOT NULL THEN
    IF coalesce(n->>'is_checked_in','false') IS DISTINCT FROM coalesce(o->>'is_checked_in','false')
      OR nullif(n->>'check_in_tutor_id','') IS DISTINCT FROM nullif(o->>'check_in_tutor_id','')
      OR nullif(n->>'check_in_time','') IS DISTINCT FROM nullif(o->>'check_in_time','')
      OR nullif(n->>'check_in_tutor_name','') IS DISTINCT FROM nullif(o->>'check_in_tutor_name','') THEN
      RAISE EXCEPTION 'Existing check-in evidence is immutable' USING ERRCODE='42501';
    END IF;
  ELSIF n->>'is_checked_in'='true' THEN
    IF n->>'check_in_tutor_id' IS DISTINCT FROM a->>'id' OR nullif(n->>'check_in_time','') IS NULL
      OR NOT portal_guard.staff_actor_name(a,n->>'check_in_tutor_name') THEN RAISE EXCEPTION 'Check-in actor mismatch' USING ERRCODE='42501'; END IF;
  ELSIF n->>'check_in_tutor_id' IS DISTINCT FROM o->>'check_in_tutor_id'
    OR n->>'check_in_time' IS DISTINCT FROM o->>'check_in_time' OR n->>'check_in_tutor_name' IS DISTINCT FROM o->>'check_in_tutor_name' THEN
    RAISE EXCEPTION 'Check-in evidence denied' USING ERRCODE='42501';
  END IF;
  RETURN NEW;
END $$;

REVOKE ALL ON FUNCTION portal_guard.staff_actor_matches(jsonb,text),portal_guard.staff_lesson_owned(jsonb,jsonb),
  portal_guard.staff_lesson_public(jsonb,jsonb),portal_guard.attendance_branch_allowed(text,text),
  portal_guard.expense_own_branch_allowed(text,text),portal_guard.attendance_subject(jsonb,text,text,text),
  portal_guard.staff_write() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION portal_guard.staff_actor_matches(jsonb,text),portal_guard.staff_lesson_owned(jsonb,jsonb),
  portal_guard.staff_lesson_public(jsonb,jsonb),portal_guard.attendance_branch_allowed(text,text),
  portal_guard.expense_own_branch_allowed(text,text),portal_guard.attendance_subject(jsonb,text,text,text),
  portal_guard.staff_write() TO anon,service_role;

DROP POLICY IF EXISTS portal_staff_attendance_read ON public.attendance_logs;
CREATE POLICY portal_staff_attendance_read ON public.attendance_logs FOR SELECT TO anon USING (
  (select portal_guard.actor())->>'role'='master' OR (portal_guard.attendance_branch_allowed((select portal_guard.actor())->>'branchId', branch_id)
    AND ((select portal_guard.actor())->>'role' IN ('admin','terminal')
      OR ((select portal_guard.actor())->>'role' IN ('tutor','trainee') AND user_id=(select portal_guard.actor())->>'id'))));

DROP POLICY IF EXISTS portal_staff_attendance_insert ON public.attendance_logs;
CREATE POLICY portal_staff_attendance_insert ON public.attendance_logs FOR INSERT TO anon WITH CHECK (
  (select portal_guard.actor())->>'role'='master' OR ((select portal_guard.actor())->>'role' IN ('admin','terminal') AND portal_guard.attendance_branch_allowed((select portal_guard.actor())->>'branchId', branch_id)));

DROP POLICY IF EXISTS portal_staff_attendance_update ON public.attendance_logs;
CREATE POLICY portal_staff_attendance_update ON public.attendance_logs FOR UPDATE TO anon USING (
  (select portal_guard.actor())->>'role'='master' OR ((select portal_guard.actor())->>'role'='admin' AND portal_guard.attendance_branch_allowed((select portal_guard.actor())->>'branchId', branch_id))) WITH CHECK (
  (select portal_guard.actor())->>'role'='master' OR ((select portal_guard.actor())->>'role'='admin' AND portal_guard.attendance_branch_allowed((select portal_guard.actor())->>'branchId', branch_id)));

DROP POLICY IF EXISTS portal_staff_attendance_delete ON public.attendance_logs;
CREATE POLICY portal_staff_attendance_delete ON public.attendance_logs FOR DELETE TO anon USING (
  (select portal_guard.actor())->>'role'='master' OR ((select portal_guard.actor())->>'role'='admin' AND portal_guard.attendance_branch_allowed((select portal_guard.actor())->>'branchId', branch_id)));

DROP POLICY IF EXISTS portal_staff_shifts_read ON public.tutor_shifts;
CREATE POLICY portal_staff_shifts_read ON public.tutor_shifts FOR SELECT TO anon USING (
  (select portal_guard.actor())->>'role'='master' OR (portal_guard.attendance_branch_allowed((select portal_guard.actor())->>'branchId', branch_id)
    AND ((select portal_guard.actor())->>'role'='admin' OR ((select portal_guard.actor())->>'role' IN ('tutor','trainee') AND tutor_id=(select portal_guard.actor())->>'id'))));

DROP POLICY IF EXISTS portal_staff_shifts_insert ON public.tutor_shifts;
CREATE POLICY portal_staff_shifts_insert ON public.tutor_shifts FOR INSERT TO anon WITH CHECK (
  (select portal_guard.actor())->>'role'='master' OR (portal_guard.attendance_branch_allowed((select portal_guard.actor())->>'branchId', branch_id)
    AND ((select portal_guard.actor())->>'role'='admin' OR ((select portal_guard.actor())->>'role' IN ('tutor','trainee') AND tutor_id=(select portal_guard.actor())->>'id'))));

DROP POLICY IF EXISTS portal_staff_shifts_update ON public.tutor_shifts;
CREATE POLICY portal_staff_shifts_update ON public.tutor_shifts FOR UPDATE TO anon USING (
  (select portal_guard.actor())->>'role'='master' OR (portal_guard.attendance_branch_allowed((select portal_guard.actor())->>'branchId', branch_id)
    AND ((select portal_guard.actor())->>'role'='admin' OR ((select portal_guard.actor())->>'role' IN ('tutor','trainee') AND tutor_id=(select portal_guard.actor())->>'id' AND status='pending')))) WITH CHECK (
  (select portal_guard.actor())->>'role'='master' OR (portal_guard.attendance_branch_allowed((select portal_guard.actor())->>'branchId', branch_id)
    AND ((select portal_guard.actor())->>'role'='admin' OR ((select portal_guard.actor())->>'role' IN ('tutor','trainee') AND tutor_id=(select portal_guard.actor())->>'id' AND status='pending'))));

DROP POLICY IF EXISTS portal_staff_shifts_delete ON public.tutor_shifts;
CREATE POLICY portal_staff_shifts_delete ON public.tutor_shifts FOR DELETE TO anon USING (
  (select portal_guard.actor())->>'role'='master' OR (portal_guard.attendance_branch_allowed((select portal_guard.actor())->>'branchId', branch_id)
    AND ((select portal_guard.actor())->>'role'='admin' OR ((select portal_guard.actor())->>'role' IN ('tutor','trainee') AND tutor_id=(select portal_guard.actor())->>'id' AND status='pending'))));

DROP POLICY IF EXISTS portal_staff_expenses_read ON public.expense_claims;
CREATE POLICY portal_staff_expenses_read ON public.expense_claims FOR SELECT TO anon USING (
  (select portal_guard.actor())->>'role'='master'
  OR ((select portal_guard.actor())->>'role' IN ('admin','tutor','trainee') AND applicant_id=(select portal_guard.actor())->>'id')
  OR ((select portal_guard.actor())->>'role'='admin' AND portal_guard.attendance_branch_allowed((select portal_guard.actor())->>'branchId', branch_id)));

DROP POLICY IF EXISTS portal_staff_expenses_insert ON public.expense_claims;
CREATE POLICY portal_staff_expenses_insert ON public.expense_claims FOR INSERT TO anon WITH CHECK (
  (select portal_guard.actor())->>'role'='master' OR ((select portal_guard.actor())->>'role' IN ('admin','tutor','trainee')
    AND applicant_id=(select portal_guard.actor())->>'id'
    AND portal_guard.expense_own_branch_allowed((select portal_guard.actor())->>'branchId', branch_id)
    AND status='pending'));

DROP POLICY IF EXISTS portal_staff_expenses_update ON public.expense_claims;
CREATE POLICY portal_staff_expenses_update ON public.expense_claims FOR UPDATE TO anon USING (
  (select portal_guard.actor())->>'role'='master'
  OR ((select portal_guard.actor())->>'role' IN ('admin','tutor','trainee') AND applicant_id=(select portal_guard.actor())->>'id' AND status IN ('pending','rejected'))
  OR ((select portal_guard.actor())->>'role'='admin' AND portal_guard.attendance_branch_allowed((select portal_guard.actor())->>'branchId', branch_id))) WITH CHECK (
  (select portal_guard.actor())->>'role'='master'
  OR ((select portal_guard.actor())->>'role' IN ('admin','tutor','trainee') AND applicant_id=(select portal_guard.actor())->>'id' AND status IN ('pending','rejected')
    AND portal_guard.expense_own_branch_allowed((select portal_guard.actor())->>'branchId', branch_id))
  OR ((select portal_guard.actor())->>'role'='admin' AND portal_guard.attendance_branch_allowed((select portal_guard.actor())->>'branchId', branch_id)));

DROP POLICY IF EXISTS portal_staff_expenses_delete ON public.expense_claims;
CREATE POLICY portal_staff_expenses_delete ON public.expense_claims FOR DELETE TO anon USING (
  (select portal_guard.actor())->>'role'='master' OR ((select portal_guard.actor())->>'role' IN ('admin','tutor','trainee')
    AND applicant_id=(select portal_guard.actor())->>'id' AND status='pending'));

DROP POLICY IF EXISTS portal_staff_courses_read ON public.school_courses;
CREATE POLICY portal_staff_courses_read ON public.school_courses FOR SELECT TO anon USING (
  (select portal_guard.actor())->>'role'='master' OR portal_guard.staff_lesson_owned((select portal_guard.actor()),jsonb_build_object(
    'main_tutor_id',main_tutor_id,'assistant_tutor_id',assistant_tutor_id,'assistant_tutors',assistant_tutors))
  OR EXISTS(SELECT 1 FROM public.school_course_sessions s WHERE s.course_id=school_courses.id
    AND (portal_guard.staff_lesson_owned((select portal_guard.actor()),jsonb_build_object(
      'main_tutor_id',s.main_tutor_id,'main_tutor_status',s.main_tutor_status,'assistant_tutor_id',s.assistant_tutor_id,
      'assistant_tutor_status',s.assistant_tutor_status,'assistant_tutors',s.assistant_tutors))
    OR portal_guard.staff_lesson_public((select portal_guard.actor()),jsonb_build_object(
      'main_tutor_id',s.main_tutor_id,'main_tutor_status',s.main_tutor_status,'assistant_tutor_id',s.assistant_tutor_id,
      'assistant_tutor_status',s.assistant_tutor_status,'assistant_tutors',s.assistant_tutors,'is_public_pool',s.is_public_pool)))));

DROP POLICY IF EXISTS portal_staff_sessions_read ON public.school_course_sessions;
CREATE POLICY portal_staff_sessions_read ON public.school_course_sessions FOR SELECT TO anon USING (
  (select portal_guard.actor())->>'role'='master'
  OR portal_guard.staff_lesson_owned((select portal_guard.actor()),jsonb_build_object(
    'main_tutor_id',main_tutor_id,'main_tutor_status',main_tutor_status,'assistant_tutor_id',assistant_tutor_id,
    'assistant_tutor_status',assistant_tutor_status,'assistant_tutors',assistant_tutors))
  OR portal_guard.staff_lesson_public((select portal_guard.actor()),jsonb_build_object(
    'main_tutor_id',main_tutor_id,'main_tutor_status',main_tutor_status,'assistant_tutor_id',assistant_tutor_id,
    'assistant_tutor_status',assistant_tutor_status,'assistant_tutors',assistant_tutors,'is_public_pool',is_public_pool)));

DROP POLICY IF EXISTS portal_staff_sessions_update ON public.school_course_sessions;
CREATE POLICY portal_staff_sessions_update ON public.school_course_sessions FOR UPDATE TO anon USING (
  (select portal_guard.actor())->>'role'='master'
  OR portal_guard.staff_lesson_owned((select portal_guard.actor()),jsonb_build_object(
    'main_tutor_id',main_tutor_id,'main_tutor_status',main_tutor_status,'assistant_tutor_id',assistant_tutor_id,
    'assistant_tutor_status',assistant_tutor_status,'assistant_tutors',assistant_tutors))
  OR portal_guard.staff_lesson_public((select portal_guard.actor()),jsonb_build_object(
    'main_tutor_id',main_tutor_id,'main_tutor_status',main_tutor_status,'assistant_tutor_id',assistant_tutor_id,
    'assistant_tutor_status',assistant_tutor_status,'assistant_tutors',assistant_tutors,'is_public_pool',is_public_pool))) WITH CHECK (
  (select portal_guard.actor())->>'role'='master' OR portal_guard.staff_lesson_owned((select portal_guard.actor()),jsonb_build_object(
    'main_tutor_id',main_tutor_id,'main_tutor_status',main_tutor_status,'assistant_tutor_id',assistant_tutor_id,
    'assistant_tutor_status',assistant_tutor_status,'assistant_tutors',assistant_tutors)));

-- ============================================================================
-- PART 2: Operational write guard (Applications: Exam + HQ main own lifecycle)
-- ============================================================================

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
      IF admin_actor AND old_status='Partially Confirmed' AND new_status='Shipped' AND old_row->>'type' IN ('Account','Certificate','Exam')
        AND old_row-ARRAY['status','shippedAt','items'] IS NOT DISTINCT FROM new_row-ARRAY['status','shippedAt','items']
        AND portal_guard.operation_items_match(old_row->'items',new_row->'items',ARRAY['accountUser','accountPass','expectedDate','metaDate']) THEN RETURN NEW; END IF;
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

REVOKE ALL ON FUNCTION portal_guard.operation_pending_items(jsonb),portal_guard.operation_pending_items(jsonb,text),
  portal_guard.operation_write_guard() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION portal_guard.operation_pending_items(jsonb),portal_guard.operation_pending_items(jsonb,text),
  portal_guard.operation_write_guard() TO anon;

NOTIFY pgrst, 'reload schema';
COMMIT;
