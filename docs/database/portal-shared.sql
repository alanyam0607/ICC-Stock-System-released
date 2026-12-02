-- Shared catalogues are read-only outside Master. Terminal sessions are for attendance.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['announcements','competitions','tquk_exam_dates','teaching_resources',
                            'tutor_training_modules','tutor_training_questions','tutor_training_submissions'] LOOP
    EXECUTE format('CREATE POLICY portal_master ON public.%I FOR ALL TO anon USING ((SELECT portal_guard.actor()->>''role'')=''master'')', t);
    IF t NOT IN ('teaching_resources','tutor_training_submissions') THEN
      EXECUTE format('CREATE POLICY portal_shared ON public.%I FOR SELECT TO anon USING ((SELECT portal_guard.actor()->>''role'') IN (''admin'',''tutor'',''trainee''))',t);
    END IF;
  END LOOP;
END $$;
CREATE POLICY portal_resource ON public.teaching_resources FOR SELECT TO anon USING (
  (SELECT portal_guard.actor()->>'role') IN ('admin','tutor','trainee')
  AND (coalesce(allowed_branches,'')='' OR string_to_array(allowed_branches,',') &&
       ARRAY['all',(SELECT portal_guard.actor()->>'branchId')])
  AND (coalesce(allowed_roles,'')='' OR string_to_array(allowed_roles,',') &&
       ARRAY['all',(SELECT portal_guard.actor()->>'role')]
       OR ((SELECT portal_guard.actor()->>'role')='admin' AND string_to_array(allowed_roles,',') && ARRAY['manager','tutor']))
);

CREATE FUNCTION portal_guard.training_team() RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $$
 SELECT u.id FROM public.users u WHERE (SELECT portal_guard.actor()->>'role')='admin'
 AND u."branchId"=(SELECT portal_guard.actor()->>'branchId')
 AND u.id<>(SELECT portal_guard.actor()->>'id') AND u.role IN ('tutor','trainee')
$$;
REVOKE ALL ON FUNCTION portal_guard.training_team() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION portal_guard.training_team() TO anon;

CREATE POLICY portal_training_read ON public.tutor_training_submissions FOR SELECT TO anon USING (
 ((SELECT portal_guard.actor()->>'role') IN ('admin','tutor','trainee') AND user_id=(SELECT portal_guard.actor()->>'id'))
 OR user_id IN (SELECT portal_guard.training_team()));
CREATE POLICY portal_training_submit ON public.tutor_training_submissions FOR INSERT TO anon WITH CHECK (
 (SELECT portal_guard.actor()->>'role') IN ('admin','tutor','trainee') AND user_id=(SELECT portal_guard.actor()->>'id')
 AND status='pending_review');
CREATE POLICY portal_training_grade ON public.tutor_training_submissions FOR UPDATE TO anon
 USING (user_id IN (SELECT portal_guard.training_team()))
 WITH CHECK (user_id IN (SELECT portal_guard.training_team()) AND status='graded');
CREATE POLICY portal_training_delete ON public.tutor_training_submissions FOR DELETE TO anon
 USING (user_id IN (SELECT portal_guard.training_team()));
