-- Four read rules asked "who is signed in?" (auth.uid()) once for every row they checked. Wrapped as
-- (select auth.uid()), Postgres asks once per query. Same rules, same answers: only faster on big tables.
-- (Supabase performance advisor: auth_rls_initplan.)

alter policy sign_in_backup_codes_own on public.sign_in_backup_codes
  using (user_id = (select auth.uid()));

alter policy result_settings_select on public.result_settings
  using (coalesce(school_id in (select public.admin_school_ids()), false)
         or exists (select 1 from public.users u
                    where u.id = (select auth.uid()) and u.school_id = result_settings.school_id and u.role = 'teacher'::public.user_role));

alter policy result_classes_select on public.result_classes
  using (coalesce(school_id in (select public.admin_school_ids()), false)
         or exists (select 1 from public.classes c
                    where c.id = result_classes.class_id and c.class_teacher_id = (select auth.uid())));

alter policy result_reports_select on public.result_reports
  using (coalesce(school_id in (select public.admin_school_ids()), false)
         or exists (select 1 from public.classes c
                    where c.id = result_reports.class_id and c.class_teacher_id = (select auth.uid()))
         or public.results_reader(student_id, term_id, class_id));
