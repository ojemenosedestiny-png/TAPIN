-- School OS step 8, part B: the teacher and student portals (features teacher_portal and student_portal).
--  * assignments: a teacher sets work for one class and subject, with a due time and an optional mark out of N.
--  * assignment_submissions: one hand-in per student per assignment, with the teacher's mark and comment.
--  * assignment_files: files attached to an assignment (by the teacher) or to a hand-in (by the student), kept in the
--    private "assignments" bucket and opened through short-lived signed links.
-- Admins read everything of their school; a teacher reads the classes and subjects they teach. Students and parents
-- never read these tables: the server checks the work is theirs, then shows it to them. Nobody writes from the browser.
-- No existing table or function changes.

-- ---------------------------------------------------------------------------
-- The features, in their modules
-- ---------------------------------------------------------------------------
update public.modules set built = true where key in ('teacher_portal', 'student_portal');
insert into public.features (key, name, description, package, status, sort, kinds, module) values
  ('teacher_portal', 'Teacher portal', 'Each teacher''s timetable, classes, lesson history, assignments and class reports.',
   'standard', 'live', 118, '{school}', 'teacher_portal'),
  ('student_portal', 'Student portal', 'Students see their timetable, lesson notes, quizzes, assignments and results.',
   'standard', 'live', 119, '{school}', 'student_portal')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Assignments
-- ---------------------------------------------------------------------------
create table if not exists public.assignments (
  id           uuid primary key default gen_random_uuid(),
  school_id    uuid not null references public.schools (id) on delete cascade,
  class_id     uuid not null references public.classes (id) on delete cascade,
  subject_id   uuid not null references public.subjects (id) on delete cascade,
  staff_id     uuid references public.staff (id) on delete set null,
  set_by       uuid references public.users (id) on delete set null,
  title        text not null check (length(trim(title)) between 2 and 120),
  instructions text check (instructions is null or length(instructions) <= 4000),
  due_at       timestamptz not null,
  max_mark     integer check (max_mark is null or max_mark between 1 and 1000),
  created_at   timestamptz not null default now(),
  removed_at   timestamptz
);
create index if not exists assignments_class_due on public.assignments (class_id, due_at desc);
create index if not exists assignments_school on public.assignments (school_id, created_at desc);
create index if not exists assignments_staff on public.assignments (staff_id, due_at desc) where staff_id is not null;
create index if not exists assignments_subject on public.assignments (subject_id);

create table if not exists public.assignment_submissions (
  id            uuid primary key default gen_random_uuid(),
  school_id     uuid not null references public.schools (id) on delete cascade,
  assignment_id uuid not null references public.assignments (id) on delete cascade,
  student_id    uuid not null references public.students (id) on delete cascade,
  body          text check (body is null or length(body) <= 4000),
  submitted_at  timestamptz not null default now(),
  mark          numeric(7, 2) check (mark is null or mark >= 0),
  feedback      text check (feedback is null or length(feedback) <= 1000),
  marked_by     uuid references public.users (id) on delete set null,
  marked_at     timestamptz,
  unique (assignment_id, student_id),
  constraint assignment_submissions_marked check ((mark is null and marked_at is null) or marked_at is not null)
);
create index if not exists assignment_submissions_student on public.assignment_submissions (student_id, submitted_at desc);
create index if not exists assignment_submissions_school on public.assignment_submissions (school_id, submitted_at desc);

create table if not exists public.assignment_files (
  id            uuid primary key default gen_random_uuid(),
  school_id     uuid not null references public.schools (id) on delete cascade,
  assignment_id uuid not null references public.assignments (id) on delete cascade,
  submission_id uuid references public.assignment_submissions (id) on delete cascade, -- null: the teacher's file
  path          text not null unique check (length(path) between 3 and 300),
  name          text not null check (length(trim(name)) between 1 and 160),
  size_bytes    integer not null check (size_bytes between 1 and 20971520),
  mime          text not null check (length(mime) <= 120),
  uploaded_at   timestamptz not null default now()
);
create index if not exists assignment_files_assignment on public.assignment_files (assignment_id) where submission_id is null;
create index if not exists assignment_files_submission on public.assignment_files (submission_id) where submission_id is not null;
create index if not exists assignment_files_school on public.assignment_files (school_id);

-- Every reference stays inside one school; a hand-in is from a student of the assignment's class.
create or replace function public.check_assignment_refs() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'assignments' then
    if not exists (select 1 from public.classes c where c.id = new.class_id and c.school_id = new.school_id)
       or not exists (select 1 from public.subjects s where s.id = new.subject_id and s.school_id = new.school_id)
       or (new.staff_id is not null and not exists (select 1 from public.staff st where st.id = new.staff_id and st.school_id = new.school_id)) then
      raise exception 'assignment points at another school';
    end if;
  elsif tg_table_name = 'assignment_submissions' then
    if not exists (
      select 1 from public.assignments a join public.students s on s.id = new.student_id
      where a.id = new.assignment_id and a.school_id = new.school_id and s.school_id = new.school_id and s.class_id = a.class_id
    ) then
      raise exception 'hand-in is not from a student of this class';
    end if;
  else
    if not exists (select 1 from public.assignments a where a.id = new.assignment_id and a.school_id = new.school_id) then
      raise exception 'file points at another school';
    end if;
    if new.submission_id is not null and not exists (
      select 1 from public.assignment_submissions s where s.id = new.submission_id and s.assignment_id = new.assignment_id
    ) then
      raise exception 'file points at another assignment';
    end if;
  end if;
  return new;
end;
$$;
revoke execute on function public.check_assignment_refs() from public, anon, authenticated;
drop trigger if exists assignments_refs on public.assignments;
create trigger assignments_refs before insert or update of school_id, class_id, subject_id, staff_id on public.assignments
  for each row execute function public.check_assignment_refs();
drop trigger if exists assignment_submissions_refs on public.assignment_submissions;
create trigger assignment_submissions_refs before insert or update of school_id, assignment_id, student_id on public.assignment_submissions
  for each row execute function public.check_assignment_refs();
drop trigger if exists assignment_files_refs on public.assignment_files;
create trigger assignment_files_refs before insert or update of school_id, assignment_id, submission_id on public.assignment_files
  for each row execute function public.check_assignment_refs();

-- ---------------------------------------------------------------------------
-- Who reads. Nobody writes from the browser.
-- ---------------------------------------------------------------------------
-- An admin of the school, the class teacher of the class (every subject), or a teacher assigned that class and subject.
create or replace function public.teaches_subject(p_school uuid, p_class uuid, p_subject uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.is_school_admin(p_school) or exists (
    select 1 from public.users u
    where u.id = auth.uid() and u.school_id = p_school and u.role = 'teacher'
      and (exists (select 1 from public.classes c where c.id = p_class and c.school_id = p_school and c.class_teacher_id = u.id)
           or (u.staff_id is not null and exists (
             select 1 from public.teacher_assignments ta
             where ta.school_id = p_school and ta.staff_id = u.staff_id and ta.class_id = p_class and ta.subject_id = p_subject))))
$$;
revoke execute on function public.teaches_subject(uuid, uuid, uuid) from public, anon;
grant execute on function public.teaches_subject(uuid, uuid, uuid) to authenticated, service_role;

do $$
declare
  t text;
  v_check text := 'school_id in (select public.schools_with(variadic array[''teacher_portal''])) or (select public.is_super_admin())';
begin
  foreach t in array array['assignments', 'assignment_submissions', 'assignment_files'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke insert, update, delete, truncate on public.%I from authenticated', t);
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format('drop policy if exists mfa_required on public.%I', t);
    execute format('create policy mfa_required on public.%I as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok())', t);
    execute format('drop policy if exists module_on on public.%I', t);
    execute format('create policy module_on on public.%I as restrictive for all to authenticated using (%s) with check (%s)', t, v_check, v_check);
  end loop;
end $$;

create policy assignments_select on public.assignments for select to authenticated
  using (public.teaches_subject(school_id, class_id, subject_id));
create policy assignment_submissions_select on public.assignment_submissions for select to authenticated
  using (exists (select 1 from public.assignments a where a.id = assignment_id and public.teaches_subject(a.school_id, a.class_id, a.subject_id)));
create policy assignment_files_select on public.assignment_files for select to authenticated
  using (exists (select 1 from public.assignments a where a.id = assignment_id and public.teaches_subject(a.school_id, a.class_id, a.subject_id)));

-- ---------------------------------------------------------------------------
-- Files: a private bucket. Only the server reads and writes it (no storage policies for signed-in users).
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('assignments', 'assignments', false, 20971520,
        array['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'text/plain',
              'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
              'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
              'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'])
on conflict (id) do nothing;
