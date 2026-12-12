-- Class readers and missing-child alerts (wallet and automations build, phase 6).
--  * A class reader is a device paired to one class (devices.class_id), running the /reader screen. The teacher taps
--    their card to start or end a lesson; students tap in. The screen shows who is present and who is missing.
--  * Missing child (feature "missing_child"): a student who tapped in at the gate but has no class tap by the first
--    lesson time + 15 minutes (editable; or 15 minutes after a late gate tap) raises an alert to the admins, the class
--    teacher (dashboard) and the director (WhatsApp). Not cleared within 10 more minutes (editable) → the parents get a
--    calm message, and an all-clear later. Only classes whose reader is in use that day are checked.

-- ---------------------------------------------------------------------------
-- Devices: a class reader is paired to a class (a till to a vendor; a gate kiosk to neither)
-- ---------------------------------------------------------------------------
alter table public.devices add column if not exists class_id uuid references public.classes (id) on delete set null;
alter table public.devices drop constraint if exists devices_one_role;
alter table public.devices add constraint devices_one_role check (vendor_id is null or class_id is null);
create or replace function public.check_device_class() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.class_id is not null and not exists (select 1 from public.classes c where c.id = new.class_id and c.school_id = new.school_id) then
    raise exception 'class belongs to another school';
  end if;
  return new;
end;
$$;
drop trigger if exists devices_class on public.devices;
create trigger devices_class before insert or update of class_id, school_id on public.devices
  for each row execute function public.check_device_class();
-- The Devices page shows what each device is for (vendor_id was missing from the column grant).
grant select (vendor_id, class_id) on public.devices to authenticated;

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------
alter table public.alert_settings
  add column if not exists first_lesson_time        time not null default '08:00',
  add column if not exists missing_after_minutes    integer not null default 15 check (missing_after_minutes between 5 and 120),
  add column if not exists missing_parent_enabled   boolean not null default true,
  add column if not exists missing_parent_minutes   integer not null default 10 check (missing_parent_minutes between 0 and 120),
  add column if not exists missing_parent_template  text not null
    default '{first_name} tapped in at the gate at {time} but hasn''t checked into class yet. {school} is looking into it and will update you.'
    check (length(trim(missing_parent_template)) between 5 and 480);

-- ---------------------------------------------------------------------------
-- Class taps
-- ---------------------------------------------------------------------------
create table if not exists public.class_taps (
  id          bigint generated always as identity primary key,
  school_id   uuid not null references public.schools (id) on delete cascade,
  class_id    uuid not null references public.classes (id) on delete cascade,
  student_id  uuid not null references public.students (id) on delete cascade,
  device_id   uuid references public.devices (id) on delete set null,
  lesson_id   uuid references public.lessons (id) on delete set null,
  date        date not null,                         -- school-local date
  tapped_at   timestamptz not null,                  -- on the reader (earlier than created_at when it was offline)
  client_id   text not null unique check (client_id ~ '^[A-Za-z0-9_-]{8,64}$'),
  offline     boolean not null default false,
  created_at  timestamptz not null default now()
);
create index if not exists class_taps_student_day on public.class_taps (student_id, date);
create index if not exists class_taps_class_day on public.class_taps (class_id, date, tapped_at desc);
alter table public.class_taps enable row level security;
revoke all on public.class_taps from anon;
revoke insert, update, delete on public.class_taps from authenticated;
drop policy if exists class_taps_select on public.class_taps;
create policy class_taps_select on public.class_taps for select to authenticated
  using (public.is_school_member(school_id) and public.can_view_student(student_id));
drop policy if exists mfa_required on public.class_taps;
create policy mfa_required on public.class_taps as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok());

-- ---------------------------------------------------------------------------
-- Missing-child alerts, one per child per day
-- ---------------------------------------------------------------------------
create table if not exists public.missing_alerts (
  id              uuid primary key default gen_random_uuid(),
  school_id       uuid not null references public.schools (id) on delete cascade,
  student_id      uuid not null references public.students (id) on delete cascade,
  class_id        uuid references public.classes (id) on delete set null,
  date            date not null,
  gate_in_at      timestamptz not null,
  raised_at       timestamptz not null default now(),
  -- open: nobody has found them yet. cleared: a teacher marked "with me" or "sick bay". in_class: tapped in class.
  -- left: signed out at the gate.
  status          text not null default 'open' check (status in ('open', 'cleared', 'in_class', 'left')),
  clear_reason    text check (clear_reason is null or clear_reason in ('with_me', 'sick_bay', 'in_class', 'left')),
  cleared_at      timestamptz,
  cleared_by      uuid references public.users (id) on delete set null,
  cleared_device  uuid references public.devices (id) on delete set null,
  note            text check (note is null or length(note) <= 300),
  parent_told_at  timestamptz,
  unique (student_id, date),
  check ((status = 'open') = (cleared_at is null)),
  check (status = 'open' or clear_reason is not null)
);
create index if not exists missing_alerts_school_day on public.missing_alerts (school_id, date, status);
alter table public.missing_alerts enable row level security;
revoke all on public.missing_alerts from anon;
revoke insert, update, delete on public.missing_alerts from authenticated;
drop policy if exists missing_alerts_select on public.missing_alerts;
create policy missing_alerts_select on public.missing_alerts for select to authenticated
  using (public.is_school_member(school_id) and public.can_view_student(student_id));
drop policy if exists mfa_required on public.missing_alerts;
create policy mfa_required on public.missing_alerts as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok());

alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('unknown_card', 'device_offline', 'late_arrival', 'sms_failed', 'allowance', 'attendance_watch',
                  'pickup_denied', 'emergency',
                  'handover_flag', 'early_pickup', 'code_lock', 'renewal_due',
                  'staff_late', 'staff_early', 'staff_pin', 'staff_no_checkout',
                  'no_card', 'wallet', 'absence_chase', 'missing_child'));

-- ---------------------------------------------------------------------------
-- The check, every 5 minutes
-- ---------------------------------------------------------------------------
create or replace function public.check_missing_children(p_now timestamptz default now(), p_school uuid default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  s record;
  v_local timestamp;
  v_date date;
  v_count integer := 0;
  v_n integer;
begin
  for s in
    select sc.id, sc.name, sc.timezone, sc.closing_time, a.first_lesson_time, a.missing_after_minutes,
           a.missing_parent_enabled, a.missing_parent_minutes, a.missing_parent_template, ls.director_phone
    from public.schools sc
    join public.alert_settings a on a.school_id = sc.id
    left join public.lesson_settings ls on ls.school_id = sc.id
    where (p_school is null or sc.id = p_school)
      and exists (select 1 from public.devices d where d.school_id = sc.id and d.class_id is not null and d.revoked_at is null)
  loop
    continue when not public.school_has_feature(s.id, 'missing_child');
    v_local := p_now at time zone s.timezone;
    v_date := v_local::date;
    continue when not public.is_school_day(s.id, v_date);

    -- 1. Found by themselves: tapped in class (parents who were told get the all-clear), or signed out at the gate.
    with done as (
      update public.missing_alerts m
      set status = case when exists (select 1 from public.class_taps ct where ct.student_id = m.student_id and ct.date = v_date) then 'in_class' else 'left' end,
          clear_reason = case when exists (select 1 from public.class_taps ct where ct.student_id = m.student_id and ct.date = v_date) then 'in_class' else 'left' end,
          cleared_at = p_now
      where m.school_id = s.id and m.date = v_date and m.status = 'open'
        and (exists (select 1 from public.class_taps ct where ct.student_id = m.student_id and ct.date = v_date)
             or exists (select 1 from public.attendance at where at.holder_type = 'student' and at.holder_id = m.student_id
                        and at.date = v_date and at.sign_out_at is not null))
      returning m.student_id, m.status, m.parent_told_at
    )
    insert into public.sms_logs (school_id, student_id, guardian_id, phone, message, type, dedupe_key, vars)
    select s.id, st.id, g.id, g.phone,
           'Good news from ' || s.name || ': ' || st.first_name || ' is in class now.',
           'missing_clear', st.id || ':' || v_date || ':missing_clear:' || g.id,
           jsonb_build_object('1', s.name, '2', st.first_name || ' is in class now.')
    from done
    join public.students st on st.id = done.student_id
    join public.student_guardians sg on sg.student_id = st.id
    join public.guardians g on g.id = sg.guardian_id
    where done.status = 'in_class' and done.parent_told_at is not null
    on conflict (dedupe_key) do nothing;

    continue when v_local::time >= s.closing_time
               or v_local::time < s.first_lesson_time + make_interval(mins => s.missing_after_minutes);

    -- 2. New alerts: in at the gate, still in school, no class tap, though their class reader is in use today.
    with raised as (
      insert into public.missing_alerts (school_id, student_id, class_id, date, gate_in_at, raised_at)
      select s.id, st.id, st.class_id, v_date, at.sign_in_at, p_now
      from public.attendance at
      join public.students st on st.id = at.holder_id and at.holder_type = 'student'
      where at.school_id = s.id and at.date = v_date and at.sign_in_at is not null and at.sign_out_at is null
        and st.status = 'active' and st.class_id is not null
        and exists (select 1 from public.devices d where d.class_id = st.class_id and d.revoked_at is null)
        and exists (select 1 from public.class_taps ct where ct.class_id = st.class_id and ct.date = v_date)
        and not exists (select 1 from public.class_taps ct where ct.student_id = st.id and ct.date = v_date)
        and not exists (select 1 from public.early_releases er where er.holder_type = 'student' and er.holder_id = st.id and er.date = v_date)
        and greatest((at.sign_in_at at time zone s.timezone)::time, s.first_lesson_time) + make_interval(mins => s.missing_after_minutes) <= v_local::time
      on conflict (student_id, date) do nothing
      returning student_id, class_id, gate_in_at
    ), noted as (
      insert into public.notifications (school_id, kind, message, class_id, dedupe_key)
      select s.id, 'missing_child',
             st.first_name || ' ' || st.last_name || coalesce(' (' || c.name || ')', '') || ' tapped in at the gate at ' ||
             to_char(r.gate_in_at at time zone s.timezone, 'FMHH12:MI AM') ||
             ' but hasn''t tapped in class. Please find them, then mark "With me" or "Sick bay".',
             r.class_id, 'missing:' || r.student_id || ':' || v_date
      from raised r join public.students st on st.id = r.student_id left join public.classes c on c.id = r.class_id
      on conflict (dedupe_key) do nothing
      returning 1
    )
    insert into public.sms_logs (school_id, student_id, guardian_id, phone, message, type, dedupe_key, vars)
    select s.id, st.id, null, s.director_phone,
           s.name || ': ' || st.first_name || ' ' || st.last_name || coalesce(' (' || c.name || ')', '') ||
             ' tapped in at the gate at ' || to_char(r.gate_in_at at time zone s.timezone, 'FMHH12:MI AM') || ' but hasn''t tapped in class.',
           'missing_child', 'missing:' || st.id || ':' || v_date || ':director',
           jsonb_build_object('1', st.first_name || ' ' || st.last_name, '2', coalesce(c.name, 'no class'),
                              '3', to_char(r.gate_in_at at time zone s.timezone, 'FMHH12:MI AM'))
    from raised r join public.students st on st.id = r.student_id left join public.classes c on c.id = r.class_id
    where s.director_phone is not null
    on conflict (dedupe_key) do nothing;
    select count(*) into v_n from public.missing_alerts m where m.school_id = s.id and m.date = v_date and m.raised_at = p_now;
    v_count := v_count + v_n;

    -- 3. Not cleared in time: tell the parents, calmly.
    if s.missing_parent_enabled then
      with told as (
        update public.missing_alerts m set parent_told_at = p_now
        where m.school_id = s.id and m.date = v_date and m.status = 'open' and m.parent_told_at is null
          and m.raised_at + make_interval(mins => s.missing_parent_minutes) <= p_now
        returning m.student_id, m.gate_in_at
      )
      insert into public.sms_logs (school_id, student_id, guardian_id, phone, message, type, dedupe_key, vars)
      select s.id, st.id, g.id, g.phone,
             public.render_template(s.missing_parent_template, jsonb_build_object(
               'first_name', st.first_name, 'full_name', st.first_name || ' ' || st.last_name, 'school', s.name,
               'time', to_char(t.gate_in_at at time zone s.timezone, 'FMHH12:MI AM'))),
             'missing_parent', st.id || ':' || v_date || ':missing_parent:' || g.id,
             jsonb_build_object('1', st.first_name, '2', to_char(t.gate_in_at at time zone s.timezone, 'FMHH12:MI AM'), '3', s.name)
      from told t
      join public.students st on st.id = t.student_id
      join public.student_guardians sg on sg.student_id = st.id
      join public.guardians g on g.id = sg.guardian_id
      on conflict (dedupe_key) do nothing;
    end if;
  end loop;
  return v_count;
end;
$$;
revoke execute on function public.check_missing_children(timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.check_missing_children(timestamptz, uuid) to service_role;

select cron.unschedule('tapin-missing-5min') where exists (select 1 from cron.job where jobname = 'tapin-missing-5min');
select cron.schedule('tapin-missing-5min', '*/5 * * * *', $job$ select public.check_missing_children(); $job$);
