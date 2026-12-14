-- Class updates, phase 2a: time out of class, the sick bay, and the nurse login.
--  * A card tap out (toilet, library, office, other) opens a class_outing with that reason's time limit (editable per
--    school). Past the limit the teacher's class screen shows it; still not back N minutes later (editable) the office
--    is told: a dashboard alert for the admins and a WhatsApp to the director. Tapping back in (or the teacher's
--    "with me") closes it; so does signing out at the gate or the end of the school day.
--  * Sick bay doesn't run a timer: a tap out to the sick bay (or the teacher's "sick bay" mark) opens a sick_bay_visit
--    on the nurse's list. The nurse adds a note and marks them back to class or going home. With class updates on,
--    the parents get one calm message per visit (editable, can be turned off).
--  * A new login type, "nurse", sees only the Sick bay page.
--  * New feature "class_updates": off for every school until switched on in Platform.

-- ---------------------------------------------------------------------------
-- Feature switch: off for every existing school until switched on
-- ---------------------------------------------------------------------------
insert into public.features (key, name, description, package, status, sort) values
  ('class_updates', 'Class updates for parents', 'Sick bay messages and lesson updates to parents on WhatsApp, from the class readers.', 'standard', 'coming_soon', 135)
on conflict (key) do nothing;
insert into public.school_features (school_id, feature, enabled)
select id, 'class_updates', false from public.schools
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------
alter table public.alert_settings
  add column if not exists out_toilet_minutes       integer not null default 10 check (out_toilet_minutes between 1 and 120),
  add column if not exists out_library_minutes      integer not null default 20 check (out_library_minutes between 1 and 120),
  add column if not exists out_office_minutes       integer not null default 20 check (out_office_minutes between 1 and 120),
  add column if not exists out_other_minutes        integer not null default 15 check (out_other_minutes between 1 and 120),
  add column if not exists out_office_after_minutes integer not null default 10 check (out_office_after_minutes between 0 and 120),
  add column if not exists sick_bay_parent_enabled  boolean not null default true,
  add column if not exists sick_bay_template        text not null
    default '{first_name} went to the sick bay at {time} and is being looked after. {school} will contact you if needed.'
    check (length(trim(sick_bay_template)) between 5 and 480);

-- ---------------------------------------------------------------------------
-- Time out of class
-- ---------------------------------------------------------------------------
create table if not exists public.class_outings (
  id                 uuid primary key default gen_random_uuid(),
  school_id          uuid not null references public.schools (id) on delete cascade,
  student_id         uuid not null references public.students (id) on delete cascade,
  class_id           uuid references public.classes (id) on delete set null,
  lesson_id          uuid references public.lessons (id) on delete set null,
  out_tap_id         bigint not null unique references public.class_taps (id) on delete cascade,
  reason             text not null check (reason in ('toilet', 'library', 'office', 'other')),
  date               date not null,
  left_at            timestamptz not null,
  limit_minutes      integer not null check (limit_minutes between 1 and 120),
  status             text not null default 'out' check (status in ('out', 'back', 'closed')),
  back_at            timestamptz,
  back_tap_id        bigint references public.class_taps (id) on delete set null,
  closed_by          text check (closed_by is null or closed_by in ('tap', 'teacher', 'gate', 'day_end')),
  teacher_alerted_at timestamptz,
  office_alerted_at  timestamptz,
  created_at         timestamptz not null default now(),
  check ((status = 'out') = (back_at is null)),
  check (status = 'out' or closed_by is not null)
);
-- One open outing per child.
create unique index if not exists class_outings_one_open on public.class_outings (student_id) where status = 'out';
create index if not exists class_outings_open on public.class_outings (school_id, left_at) where status = 'out';
create index if not exists class_outings_class_day on public.class_outings (class_id, date);
alter table public.class_outings enable row level security;
revoke all on public.class_outings from anon;
revoke insert, update, delete on public.class_outings from authenticated;
drop policy if exists class_outings_select on public.class_outings;
create policy class_outings_select on public.class_outings for select to authenticated
  using (public.is_school_member(school_id) and public.can_view_student(student_id));
drop policy if exists mfa_required on public.class_outings;
create policy mfa_required on public.class_outings as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok());

-- ---------------------------------------------------------------------------
-- Sick bay
-- ---------------------------------------------------------------------------
create or replace function public.is_school_nurse(target_school uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.users where id = auth.uid() and school_id = target_school and role = 'nurse')
$$;
revoke execute on function public.is_school_nurse(uuid) from public, anon;
grant execute on function public.is_school_nurse(uuid) to authenticated, service_role;

create table if not exists public.sick_bay_visits (
  id             uuid primary key default gen_random_uuid(),
  school_id      uuid not null references public.schools (id) on delete cascade,
  student_id     uuid not null references public.students (id) on delete cascade,
  class_id       uuid references public.classes (id) on delete set null,
  date           date not null,
  came_at        timestamptz not null,
  came_from      text not null check (came_from in ('tap', 'teacher', 'nurse')),
  class_tap_id   bigint unique references public.class_taps (id) on delete set null,
  left_at        timestamptz,
  outcome        text check (outcome is null or outcome in ('back_to_class', 'home', 'other')),
  note           text check (note is null or length(note) <= 300),
  noted_by       uuid references public.users (id) on delete set null,
  parent_told_at timestamptz,
  created_at     timestamptz not null default now(),
  check ((left_at is null) = (outcome is null))
);
-- One open visit per child.
create unique index if not exists sick_bay_one_open on public.sick_bay_visits (student_id) where left_at is null;
create index if not exists sick_bay_school_day on public.sick_bay_visits (school_id, date, came_at desc);
alter table public.sick_bay_visits enable row level security;
revoke all on public.sick_bay_visits from anon;
revoke insert, update, delete on public.sick_bay_visits from authenticated;
drop policy if exists sick_bay_select on public.sick_bay_visits;
create policy sick_bay_select on public.sick_bay_visits for select to authenticated
  using (public.is_school_member(school_id) and (public.can_view_student(student_id) or public.is_school_nurse(school_id)));
drop policy if exists mfa_required on public.sick_bay_visits;
create policy mfa_required on public.sick_bay_visits as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok());

-- ---------------------------------------------------------------------------
-- Dashboard alert kind for the office
-- ---------------------------------------------------------------------------
alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('unknown_card', 'device_offline', 'late_arrival', 'sms_failed', 'allowance', 'attendance_watch',
                  'pickup_denied', 'emergency',
                  'handover_flag', 'early_pickup', 'code_lock', 'renewal_due',
                  'staff_late', 'staff_early', 'staff_pin', 'staff_no_checkout',
                  'no_card', 'wallet', 'absence_chase', 'missing_child', 'pattern', 'teacher_note', 'fees',
                  'out_of_class'));

-- ---------------------------------------------------------------------------
-- Every minute: teacher alert, office alert, and closing what's over
-- ---------------------------------------------------------------------------
create or replace function public.check_outings(p_now timestamptz default now(), p_school uuid default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  s record;
  v_local timestamp;
  v_date date;
  v_count integer := 0;
  v_n integer;
begin
  for s in
    select sc.id, sc.name, sc.timezone, sc.closing_time, a.out_office_after_minutes, ls.director_phone
    from public.schools sc
    join public.alert_settings a on a.school_id = sc.id
    left join public.lesson_settings ls on ls.school_id = sc.id
    where (p_school is null or sc.id = p_school)
      and (exists (select 1 from public.class_outings o where o.school_id = sc.id and o.status = 'out')
           or exists (select 1 from public.sick_bay_visits v where v.school_id = sc.id and v.left_at is null))
  loop
    v_local := p_now at time zone s.timezone;
    v_date := v_local::date;

    -- Over: signed out at the gate, or a day that has ended (a new day, or past closing time).
    update public.class_outings o
    set status = 'closed', back_at = p_now,
        closed_by = case when o.date = v_date and exists (select 1 from public.attendance at where at.holder_type = 'student'
                           and at.holder_id = o.student_id and at.date = o.date and at.sign_out_at is not null) then 'gate' else 'day_end' end
    where o.school_id = s.id and o.status = 'out'
      and (o.date < v_date or v_local::time >= s.closing_time
           or exists (select 1 from public.attendance at where at.holder_type = 'student' and at.holder_id = o.student_id
                      and at.date = o.date and at.sign_out_at is not null));
    update public.sick_bay_visits v
    set left_at = p_now, outcome = case when exists (select 1 from public.attendance at where at.holder_type = 'student'
                           and at.holder_id = v.student_id and at.date = v.date and at.sign_out_at is not null) then 'home' else 'other' end
    where v.school_id = s.id and v.left_at is null
      and (v.date < v_date or v_local::time >= s.closing_time
           or exists (select 1 from public.attendance at where at.holder_type = 'student' and at.holder_id = v.student_id
                      and at.date = v.date and at.sign_out_at is not null));

    -- Past the limit: the teacher's screen shows it (recorded here).
    update public.class_outings o set teacher_alerted_at = p_now
    where o.school_id = s.id and o.status = 'out' and o.teacher_alerted_at is null
      and o.left_at + make_interval(mins => o.limit_minutes) <= p_now;

    -- Still out N minutes later: the office (admins on the dashboard, the director on WhatsApp).
    with late as (
      update public.class_outings o set office_alerted_at = p_now
      where o.school_id = s.id and o.status = 'out' and o.office_alerted_at is null
        and o.left_at + make_interval(mins => o.limit_minutes + s.out_office_after_minutes) <= p_now
      returning o.id, o.student_id, o.class_id, o.reason, o.left_at
    ), noted as (
      insert into public.notifications (school_id, kind, message, class_id, dedupe_key)
      select s.id, 'out_of_class',
             st.first_name || ' ' || st.last_name || coalesce(' (' || c.name || ')', '') || ' left class for the ' ||
             case l.reason when 'toilet' then 'toilet' when 'library' then 'library' when 'office' then 'office' else 'other reason' end ||
             ' at ' || to_char(l.left_at at time zone s.timezone, 'FMHH12:MI AM') || ' and isn''t back after ' ||
             floor(extract(epoch from (p_now - l.left_at)) / 60)::integer || ' minutes.',
             l.class_id, 'outing:' || l.id
      from late l join public.students st on st.id = l.student_id left join public.classes c on c.id = l.class_id
      on conflict (dedupe_key) do nothing
      returning 1
    )
    insert into public.sms_logs (school_id, student_id, guardian_id, phone, message, type, dedupe_key, vars)
    select s.id, st.id, null, s.director_phone,
           s.name || ': ' || st.first_name || ' ' || st.last_name || coalesce(' (' || c.name || ')', '') || ' left class at ' ||
             to_char(l.left_at at time zone s.timezone, 'FMHH12:MI AM') || ' (' || l.reason || ') and isn''t back after ' ||
             floor(extract(epoch from (p_now - l.left_at)) / 60)::integer || ' minutes.',
           'out_of_class', 'outing:' || l.id || ':director',
           jsonb_build_object('1', s.name, '2', st.first_name || ' ' || st.last_name || coalesce(' (' || c.name || ')', ''),
                              '3', to_char(l.left_at at time zone s.timezone, 'FMHH12:MI AM') || ' (' || l.reason || ')',
                              '4', floor(extract(epoch from (p_now - l.left_at)) / 60)::integer || ' minutes')
    from late l join public.students st on st.id = l.student_id left join public.classes c on c.id = l.class_id
    where s.director_phone is not null
    on conflict (dedupe_key) do nothing;
    get diagnostics v_n = row_count;
    v_count := v_count + v_n;
  end loop;
  return v_count;
end;
$$;
revoke execute on function public.check_outings(timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.check_outings(timestamptz, uuid) to service_role;

select cron.unschedule('tapin-outings-1min') where exists (select 1 from cron.job where jobname = 'tapin-outings-1min');
select cron.schedule('tapin-outings-1min', '* * * * *', $job$ select public.check_outings(); $job$);
