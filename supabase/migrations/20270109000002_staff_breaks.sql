-- Office stepping out (staff_breaks), for organisations.
--  * A tap out asks: going home, or stepping out (lunch, meeting, errand, other), each with its own time limit.
--  * The next tap is "welcome back" with the time away. Still out 15 minutes past the limit (editable): one quiet
--    note on the dashboard, no WhatsApp.
--  * Never came back: at the end of the day they count as gone home at the time they left, and the break is flagged.
--  * A roll call lists people who are out as Out, not missing.
--  * Off for every organisation that already exists until it is switched on in Platform: it changes what a tap does.

insert into public.features (key, name, description, package, status, sort, kinds) values
  ('staff_breaks', 'Stepping out', 'Staff choose Going home or Stepping out at the kiosk. Time away, limits and hours at work in the report.', 'standard', 'coming_soon', 206, '{organisation}')
on conflict (key) do nothing;
insert into public.school_features (school_id, feature, enabled)
select id, 'staff_breaks', false from public.schools where kind = 'organisation'
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- Settings: one row per organisation, only once they change something
-- ---------------------------------------------------------------------------
create table if not exists public.staff_break_settings (
  school_id       uuid primary key references public.schools (id) on delete cascade,
  lunch_minutes   integer not null default 60  check (lunch_minutes between 5 and 480),
  meeting_minutes integer not null default 120 check (meeting_minutes between 5 and 480),
  errand_minutes  integer not null default 45  check (errand_minutes between 5 and 480),
  other_minutes   integer not null default 30  check (other_minutes between 5 and 480),
  note_after_minutes integer not null default 15 check (note_after_minutes between 0 and 240),
  updated_by      uuid references public.users (id) on delete set null,
  updated_at      timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Time out of the office
-- ---------------------------------------------------------------------------
create table if not exists public.staff_breaks (
  id             uuid primary key default gen_random_uuid(),
  school_id      uuid not null references public.schools (id) on delete cascade,
  staff_id       uuid not null references public.staff (id) on delete cascade,
  date           date not null,
  reason         text not null check (reason in ('lunch', 'meeting', 'errand', 'other')),
  out_at         timestamptz not null,
  in_at          timestamptz,
  limit_minutes  integer not null check (limit_minutes between 5 and 480),
  out_tap_id     bigint unique references public.tap_events (id) on delete set null,
  noted_at       timestamptz,                    -- the manager's dashboard note was written
  never_returned boolean not null default false, -- counted as gone home at out_at
  created_at     timestamptz not null default now(),
  check (in_at is null or in_at >= out_at),
  check (not (never_returned and in_at is not null))
);
-- One open break per person.
create unique index if not exists staff_breaks_one_open on public.staff_breaks (staff_id) where in_at is null and not never_returned;
create index if not exists staff_breaks_open on public.staff_breaks (school_id) where in_at is null and not never_returned;
create index if not exists staff_breaks_school_day on public.staff_breaks (school_id, date);

do $$
declare t text;
begin
  foreach t in array array['staff_breaks', 'staff_break_settings'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke insert, update, delete, truncate on public.%I from authenticated', t);
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_school_admin(school_id))', t || '_select', t);
    execute format('drop policy if exists mfa_required on public.%I', t);
    execute format('create policy mfa_required on public.%I as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok())', t);
  end loop;
end $$;

-- Roll call: "Lunch since 1:02 PM" for someone who was out of the office when it started.
alter table public.emergency_people add column if not exists away_note text check (away_note is null or length(away_note) <= 80);

alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('unknown_card', 'device_offline', 'late_arrival', 'sms_failed', 'allowance', 'attendance_watch',
                  'pickup_denied', 'emergency',
                  'handover_flag', 'early_pickup', 'code_lock', 'renewal_due',
                  'staff_late', 'staff_early', 'staff_pin', 'staff_no_checkout',
                  'no_card', 'wallet', 'absence_chase', 'missing_child', 'pattern', 'teacher_note', 'fees',
                  'out_of_class', 'church_code', 'church_waiting', 'staff_break'));

-- ---------------------------------------------------------------------------
-- Every minute: the manager's note, and yesterday's breaks nobody came back from
-- ---------------------------------------------------------------------------
create or replace function public.staff_break_label(p_reason text)
returns text language sql immutable set search_path = '' as $$
  select case p_reason when 'lunch' then 'for lunch' when 'meeting' then 'for a meeting' when 'errand' then 'for an errand' else 'for another reason' end
$$;

create or replace function public.check_staff_breaks(p_now timestamptz default now(), p_school uuid default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  s record;
  b record;
  v_local timestamp;
  v_count integer := 0;
begin
  for s in
    select sc.id, sc.timezone, sc.closing_time, coalesce(st.note_after_minutes, 15) as after_minutes
    from public.schools sc left join public.staff_break_settings st on st.school_id = sc.id
    where (p_school is null or sc.id = p_school)
      and exists (select 1 from public.staff_breaks o where o.school_id = sc.id and o.in_at is null and not o.never_returned)
  loop
    v_local := p_now at time zone s.timezone;

    -- The day is over and they never tapped back in: gone home when they left.
    for b in
      update public.staff_breaks o set never_returned = true
      where o.school_id = s.id and o.in_at is null and not o.never_returned and o.date < v_local::date
      returning o.id, o.staff_id, o.date, o.reason, o.out_at
    loop
      update public.attendance a
      set sign_out_at = b.out_at, early_release = (b.out_at at time zone s.timezone)::time < s.closing_time
      where a.school_id = s.id and a.holder_type = 'staff' and a.holder_id = b.staff_id and a.date = b.date and a.sign_out_at is null;
      insert into public.notifications (school_id, kind, message, dedupe_key)
      select s.id, 'staff_break',
             t.name || ' stepped out ' || public.staff_break_label(b.reason) || ' at ' || to_char(b.out_at at time zone s.timezone, 'FMHH12:MI AM') ||
             ' on ' || to_char(b.date, 'FMDay FMDD Mon') || ' and didn''t tap back in. Counted as gone home at that time.',
             'staff-break-gone:' || b.id
      from public.staff t where t.id = b.staff_id
      on conflict (dedupe_key) do nothing;
      v_count := v_count + 1;
    end loop;

    -- Past the limit and the extra minutes: one note. Not after closing, when they have most likely gone home.
    if v_local::time < s.closing_time then
      with late as (
        update public.staff_breaks o set noted_at = p_now
        where o.school_id = s.id and o.in_at is null and not o.never_returned and o.noted_at is null
          and o.out_at + make_interval(mins => o.limit_minutes + s.after_minutes) <= p_now
        returning o.id, o.staff_id, o.reason, o.out_at, o.limit_minutes
      )
      insert into public.notifications (school_id, kind, message, dedupe_key)
      select s.id, 'staff_break',
             t.name || ' stepped out ' || public.staff_break_label(l.reason) || ' at ' || to_char(l.out_at at time zone s.timezone, 'FMHH12:MI AM') ||
             ' and isn''t back after ' || floor(extract(epoch from (p_now - l.out_at)) / 60)::integer || ' minutes (limit ' || l.limit_minutes || ').',
             'staff-break:' || l.id
      from late l join public.staff t on t.id = l.staff_id
      on conflict (dedupe_key) do nothing;
    end if;
  end loop;
  return v_count;
end;
$$;
revoke execute on function public.check_staff_breaks(timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.check_staff_breaks(timestamptz, uuid) to service_role;

select cron.unschedule('tapin-staff-breaks-1min') where exists (select 1 from cron.job where jobname = 'tapin-staff-breaks-1min');
select cron.schedule('tapin-staff-breaks-1min', '* * * * *', $job$ select public.check_staff_breaks(); $job$);

-- ---------------------------------------------------------------------------
-- Report: hours at work (days with a check-in and a check-out, less the breaks) and breaks
-- ---------------------------------------------------------------------------
create or replace function public.staff_break_summary(p_from date, p_to date)
returns table (staff_id uuid, work_minutes integer, break_minutes integer, breaks integer, over_limit integer, not_returned integer)
language sql stable security invoker set search_path = '' as $$
  with s as (
    select id from public.schools where id = public.current_school_id() and public.is_school_admin(id)
  ),
  br as (
    select b.staff_id, b.date,
      sum(extract(epoch from (b.in_at - b.out_at)) / 60) filter (where b.in_at is not null) as minutes,
      count(*) as n,
      count(*) filter (where b.in_at > b.out_at + make_interval(mins => b.limit_minutes)) as over_n,
      count(*) filter (where b.never_returned) as gone_n
    from public.staff_breaks b join s on s.id = b.school_id
    where b.date between p_from and p_to
    group by b.staff_id, b.date
  ),
  att as (
    select a.holder_id as staff_id, a.date, extract(epoch from (a.sign_out_at - a.sign_in_at)) / 60 as minutes
    from public.attendance a join s on s.id = a.school_id
    where a.holder_type = 'staff' and a.date between p_from and p_to and a.sign_in_at is not null and a.sign_out_at is not null
  )
  select coalesce(att.staff_id, br.staff_id),
    round(coalesce(sum(greatest(att.minutes - coalesce(br.minutes, 0), 0)), 0))::int,
    round(coalesce(sum(br.minutes), 0))::int,
    coalesce(sum(br.n), 0)::int, coalesce(sum(br.over_n), 0)::int, coalesce(sum(br.gone_n), 0)::int
  from att full join br on br.staff_id = att.staff_id and br.date = att.date
  group by 1
$$;
revoke execute on function public.staff_break_summary(date, date) from public, anon;
grant execute on function public.staff_break_summary(date, date) to authenticated;
