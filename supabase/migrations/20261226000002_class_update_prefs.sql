-- Class updates, phase 2b: what each parent hears about each child's lessons.
--  * class_update_prefs: one row per guardian per child. No row means "off" (the default until they choose).
--    first_lesson: one message when the child taps into their first lesson. every_lesson: lessons and anything
--    unusual, grouped into at most one message per child per N minutes (editable, default 60). exceptions: only
--    when something is unusual (in school but missed a lesson, out of class too long). Sick bay visits have their
--    own message (phase 2a). Set in the parent portal or by WhatsApp reply; queued by the send job.
--  * The three messages and the grouping interval are editable per school.

create table if not exists public.class_update_prefs (
  guardian_id  uuid not null references public.guardians (id) on delete cascade,
  student_id   uuid not null references public.students (id) on delete cascade,
  school_id    uuid not null references public.schools (id) on delete cascade,
  mode         text not null check (mode in ('off', 'first_lesson', 'every_lesson', 'exceptions')),
  via          text not null check (via in ('portal', 'whatsapp')),
  last_sent_at timestamptz,
  updated_at   timestamptz not null default now(),
  primary key (guardian_id, student_id)
);
create index if not exists class_update_prefs_school on public.class_update_prefs (school_id) where mode <> 'off';
create or replace function public.check_class_update_pref() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.student_guardians sg join public.students s on s.id = sg.student_id
                 where sg.guardian_id = new.guardian_id and sg.student_id = new.student_id and s.school_id = new.school_id) then
    raise exception 'not this guardian''s child';
  end if;
  return new;
end;
$$;
drop trigger if exists class_update_prefs_check on public.class_update_prefs;
create trigger class_update_prefs_check before insert or update of guardian_id, student_id, school_id on public.class_update_prefs
  for each row execute function public.check_class_update_pref();
alter table public.class_update_prefs enable row level security;
revoke all on public.class_update_prefs from anon;
revoke insert, update, delete on public.class_update_prefs from authenticated;
drop policy if exists class_update_prefs_select on public.class_update_prefs;
create policy class_update_prefs_select on public.class_update_prefs for select to authenticated
  using (public.is_school_admin(school_id));
drop policy if exists mfa_required on public.class_update_prefs;
create policy mfa_required on public.class_update_prefs as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok());

alter table public.alert_settings
  add column if not exists class_update_every_minutes integer not null default 60 check (class_update_every_minutes between 30 and 240),
  add column if not exists class_first_template text not null
    default '{first_name} is in {lesson}, {time}.'
    check (length(trim(class_first_template)) between 5 and 300),
  add column if not exists class_missed_template text not null
    default '{first_name} was in school but didn''t tap in for {lesson} at {time}.'
    check (length(trim(class_missed_template)) between 5 and 300),
  add column if not exists class_out_template text not null
    default '{first_name} left class at {time} ({reason}) and was out longer than usual. {school} has been told and is checking.'
    check (length(trim(class_out_template)) between 5 and 300);
