-- Absence chase and the daily parent wrap-up (wallet and automations build, phase 5).
--  * Absence chase (feature "absence_chase"): at the chase time (default 08:15) parents of children with no gate tap
--    and no reported absence are asked "Is Ada coming to school today?" (1 Sick, 2 Running late, 3 Travelling, 4 Other).
--    It replaces the plain absence alert for those schools. Replies are logged here and on the register (excusals).
--    No reply by the flag time (default 10:00) → flagged for the office to call.
--  * Wrap-up (feature "wrapup"): at the wrap-up time (default 16:00) one message per child: arrival, who picked them
--    up, wallet spend and balance. Parents reply WEEKLY (Fridays only) or STOP. It replaces the evening summary.

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------
alter table public.alert_settings
  add column if not exists chase_time      time not null default '08:15',
  add column if not exists chase_flag_time time not null default '10:00',
  add column if not exists chase_template  text not null
    default 'Good morning from {school}. Is {first_name} coming to school today? Please reply 1 Sick, 2 Running late, 3 Travelling or 4 Other.',
  add column if not exists wrapup_enabled  boolean not null default false,
  add column if not exists wrapup_time     time not null default '16:00';
alter table public.alert_settings drop constraint if exists alert_settings_chase_check;
alter table public.alert_settings add constraint alert_settings_chase_check
  check (chase_flag_time > chase_time and length(trim(chase_template)) between 5 and 480);

-- Each parent's choice for the wrap-up, changed by replying WEEKLY, DAILY or STOP.
alter table public.guardians
  add column if not exists wrapup text not null default 'daily' check (wrapup in ('daily', 'weekly', 'off'));

-- ---------------------------------------------------------------------------
-- The chase, one row per child per day
-- ---------------------------------------------------------------------------
create table if not exists public.absence_replies (
  id           uuid primary key default gen_random_uuid(),
  school_id    uuid not null references public.schools (id) on delete cascade,
  student_id   uuid not null references public.students (id) on delete cascade,
  date         date not null,                                -- school-local date
  -- asked: waiting. answered: a parent replied. no_reply: flagged for the office. arrived: tapped in after all.
  -- called: the office followed up.
  status       text not null default 'asked' check (status in ('asked', 'answered', 'no_reply', 'arrived', 'called')),
  reason       text check (reason is null or reason in ('sick', 'late', 'travelling', 'other')),
  note         text check (note is null or length(note) <= 300),
  guardian_id  uuid references public.guardians (id) on delete set null,  -- who answered
  asked_at     timestamptz not null default now(),
  answered_at  timestamptz,
  flagged_at   timestamptz,
  resolved_by  uuid references public.users (id) on delete set null,
  resolved_at  timestamptz,
  unique (student_id, date),
  check (status <> 'answered' or (reason is not null and answered_at is not null)),
  check (status <> 'called' or resolved_at is not null)
);
create index if not exists absence_replies_school_day on public.absence_replies (school_id, date, status);

alter table public.absence_replies enable row level security;
revoke all on public.absence_replies from anon;
revoke insert, update, delete on public.absence_replies from authenticated; -- written by the server only
drop policy if exists absence_replies_select on public.absence_replies;
create policy absence_replies_select on public.absence_replies for select to authenticated
  using (public.is_school_member(school_id) and public.can_view_student(student_id));
drop policy if exists mfa_required on public.absence_replies;
create policy mfa_required on public.absence_replies as restrictive for all to authenticated
  using (public.mfa_ok()) with check (public.mfa_ok());

-- Dashboard notice when parents didn't answer.
alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('unknown_card', 'device_offline', 'late_arrival', 'sms_failed', 'allowance', 'attendance_watch',
                  'pickup_denied', 'emergency',
                  'handover_flag', 'early_pickup', 'code_lock', 'renewal_due',
                  'staff_late', 'staff_early', 'staff_pin', 'staff_no_checkout',
                  'no_card', 'wallet', 'absence_chase'));

-- "4 Other": the assistant asks why and keeps the next message as the note.
alter table public.whatsapp_pending drop constraint if exists whatsapp_pending_intent_check;
alter table public.whatsapp_pending add constraint whatsapp_pending_intent_check
  check (intent in ('code', 'absent', 'early', 'early_time', 'topup', 'topup_amount', 'lost', 'found',
                    'withdraw', 'withdraw_amount', 'withdraw_confirm', 'chase_note'));

-- ₦1,250 or ₦1,250.50, for messages built in SQL.
create or replace function public.naira_text(p_kobo bigint)
returns text language sql immutable set search_path = '' as $$
  select case when p_kobo < 0 then '-' else '' end || '₦' ||
         case when abs(p_kobo) % 100 = 0 then to_char(abs(p_kobo) / 100, 'FM999,999,999,990')
              else to_char(abs(p_kobo) / 100.0, 'FM999,999,999,990.00') end
$$;

-- ---------------------------------------------------------------------------
-- The plain absence alert skips schools that chase instead.
-- ---------------------------------------------------------------------------
create or replace function public.queue_absence_alerts(p_now timestamptz default now(), p_school uuid default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  s record;
  v_local timestamp;
  v_date date;
  v_count integer := 0;
  v_n integer;
begin
  for s in
    select sc.id, sc.name, sc.timezone, sc.absence_cutoff_time, sc.closing_time, a.absence_template
    from public.schools sc join public.alert_settings a on a.school_id = sc.id
    where a.absence_enabled and (p_school is null or sc.id = p_school)
  loop
    continue when public.school_has_feature(s.id, 'absence_chase');
    v_local := p_now at time zone s.timezone;
    v_date := v_local::date;
    continue when v_local::time < s.absence_cutoff_time or v_local::time >= s.closing_time;
    continue when not public.is_school_day(s.id, v_date);

    insert into public.sms_logs (school_id, student_id, guardian_id, phone, message, type, dedupe_key, vars)
    select s.id, st.id, g.id, g.phone,
           public.render_template(s.absence_template, jsonb_build_object(
             'full_name', st.first_name || ' ' || st.last_name, 'first_name', st.first_name,
             'school', s.name, 'date', to_char(v_date, 'FMDay FMDD FMMonth'))),
           'absence',
           st.id || ':' || v_date || ':absence:' || g.id,
           jsonb_build_object('1', st.first_name || ' ' || st.last_name, '2', s.name, '3', to_char(v_date, 'FMDay FMDD FMMonth'))
    from public.students st
    join public.student_guardians sg on sg.student_id = st.id
    join public.guardians g on g.id = sg.guardian_id
    where st.school_id = s.id
      and st.status = 'active'
      and st.created_at::date < v_date -- added today: no attendance history yet
      and not exists (select 1 from public.attendance at
                      where at.holder_type = 'student' and at.holder_id = st.id and at.date = v_date)
      and not exists (select 1 from public.excusals e where e.student_id = st.id and e.date = v_date)
    on conflict (dedupe_key) do nothing;
    get diagnostics v_n = row_count;
    v_count := v_count + v_n;
  end loop;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- The chase: ask, between the chase time and the flag time.
-- ---------------------------------------------------------------------------
create or replace function public.queue_absence_chase(p_now timestamptz default now(), p_school uuid default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  s record;
  v_local timestamp;
  v_date date;
  v_count integer := 0;
  v_n integer;
begin
  for s in
    select sc.id, sc.name, sc.timezone, sc.closing_time, a.chase_time, a.chase_flag_time, a.chase_template
    from public.schools sc join public.alert_settings a on a.school_id = sc.id
    where a.absence_enabled and (p_school is null or sc.id = p_school)
  loop
    continue when not public.school_has_feature(s.id, 'absence_chase');
    v_local := p_now at time zone s.timezone;
    v_date := v_local::date;
    continue when v_local::time < s.chase_time or v_local::time >= least(s.chase_flag_time, s.closing_time);
    continue when not public.is_school_day(s.id, v_date);

    with asked as (
      insert into public.absence_replies (school_id, student_id, date, asked_at)
      select s.id, st.id, v_date, p_now
      from public.students st
      where st.school_id = s.id
        and st.status = 'active'
        and st.created_at::date < v_date
        and exists (select 1 from public.student_guardians sg where sg.student_id = st.id)
        and not exists (select 1 from public.attendance at
                        where at.holder_type = 'student' and at.holder_id = st.id and at.date = v_date)
        and not exists (select 1 from public.excusals e where e.student_id = st.id and e.date = v_date)
      on conflict (student_id, date) do nothing
      returning student_id
    )
    insert into public.sms_logs (school_id, student_id, guardian_id, phone, message, type, dedupe_key, vars)
    select s.id, st.id, g.id, g.phone,
           public.render_template(s.chase_template, jsonb_build_object(
             'full_name', st.first_name || ' ' || st.last_name, 'first_name', st.first_name,
             'school', s.name, 'date', to_char(v_date, 'FMDay FMDD FMMonth'))),
           'absence_chase',
           st.id || ':' || v_date || ':chase:' || g.id,
           jsonb_build_object('1', st.first_name, '2', s.name)
    from asked
    join public.students st on st.id = asked.student_id
    join public.student_guardians sg on sg.student_id = st.id
    join public.guardians g on g.id = sg.guardian_id
    on conflict (dedupe_key) do nothing;
    get diagnostics v_n = row_count;
    v_count := v_count + v_n;
  end loop;
  return v_count;
end;
$$;

-- At the flag time: children who came in are marked arrived; the rest with no reply go to the office to call.
create or replace function public.flag_absence_chase(p_now timestamptz default now(), p_school uuid default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  s record;
  v_local timestamp;
  v_date date;
  v_count integer := 0;
  v_n integer;
begin
  for s in
    select sc.id, sc.timezone, a.chase_flag_time
    from public.schools sc join public.alert_settings a on a.school_id = sc.id
    where (p_school is null or sc.id = p_school)
      and exists (select 1 from public.absence_replies r
                  where r.school_id = sc.id and r.status in ('asked', 'no_reply') and r.date >= (p_now - interval '1 day')::date)
  loop
    v_local := p_now at time zone s.timezone;
    v_date := v_local::date;

    update public.absence_replies r set status = 'arrived'
    where r.school_id = s.id and r.date = v_date and r.status in ('asked', 'no_reply')
      and exists (select 1 from public.attendance at
                  where at.holder_type = 'student' and at.holder_id = r.student_id and at.date = v_date and at.sign_in_at is not null);

    continue when v_local::time < s.chase_flag_time;
    update public.absence_replies r set status = 'no_reply', flagged_at = p_now
    where r.school_id = s.id and r.date = v_date and r.status = 'asked'
      and not exists (select 1 from public.excusals e where e.student_id = r.student_id and e.date = v_date);
    get diagnostics v_n = row_count;
    if v_n > 0 then
      insert into public.notifications (school_id, kind, message, dedupe_key)
      values (s.id, 'absence_chase',
              case when v_n = 1 then '1 parent hasn''t answered' else v_n || ' parents haven''t answered' end ||
              ' the absence check. Please call them: see "Parents to call" on the Today page.',
              'chase:' || s.id || ':' || v_date)
      on conflict (dedupe_key) do nothing;
    end if;
    v_count := v_count + v_n;
  end loop;
  return v_count;
end;
$$;

-- ---------------------------------------------------------------------------
-- The wrap-up; the old evening summary skips schools that use it.
-- ---------------------------------------------------------------------------
create or replace function public.queue_daily_summaries(p_now timestamptz default now(), p_school uuid default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  s record;
  v_local timestamp;
  v_date date;
  v_count integer := 0;
  v_n integer;
begin
  for s in
    select sc.id, sc.name, sc.timezone, a.summary_time, a.wrapup_enabled
    from public.schools sc join public.alert_settings a on a.school_id = sc.id
    where a.summary_mode and (p_school is null or sc.id = p_school)
  loop
    continue when s.wrapup_enabled and public.school_has_feature(s.id, 'wrapup');
    v_local := p_now at time zone s.timezone;
    v_date := v_local::date;
    continue when v_local::time < s.summary_time or v_local::time > s.summary_time + interval '3 hours';
    continue when not public.is_school_day(s.id, v_date);

    insert into public.sms_logs (school_id, student_id, guardian_id, phone, message, type, dedupe_key, vars)
    select s.id, st.id, g.id, g.phone,
           st.first_name || ' ' || st.last_name || ' today at ' || s.name || ': arrived ' ||
             to_char(at.sign_in_at at time zone s.timezone, 'FMHH12:MI AM') ||
             coalesce(', left ' || to_char(at.sign_out_at at time zone s.timezone, 'FMHH12:MI AM'), ', no sign-out recorded') || '.',
           'summary',
           st.id || ':' || v_date || ':summary:' || g.id,
           jsonb_build_object('1', st.first_name || ' ' || st.last_name, '2', s.name,
             '3', 'arrived ' || to_char(at.sign_in_at at time zone s.timezone, 'FMHH12:MI AM') ||
                  coalesce(', left ' || to_char(at.sign_out_at at time zone s.timezone, 'FMHH12:MI AM'), ''))
    from public.attendance at
    join public.students st on st.id = at.holder_id and at.holder_type = 'student'
    join public.student_guardians sg on sg.student_id = st.id
    join public.guardians g on g.id = sg.guardian_id
    where at.school_id = s.id and at.date = v_date and at.sign_in_at is not null and st.status = 'active'
    on conflict (dedupe_key) do nothing;
    get diagnostics v_n = row_count;
    v_count := v_count + v_n;
  end loop;
  return v_count;
end;
$$;

create or replace function public.queue_wrapups(p_now timestamptz default now(), p_school uuid default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  s record;
  v_local timestamp;
  v_date date;
  v_monday date;
  v_days integer;
  v_wallet boolean;
  v_count integer := 0;
  v_n integer;
begin
  for s in
    select sc.id, sc.name, sc.timezone, sc.resumption_time, a.wrapup_time
    from public.schools sc join public.alert_settings a on a.school_id = sc.id
    where a.wrapup_enabled and (p_school is null or sc.id = p_school)
  loop
    continue when not public.school_has_feature(s.id, 'wrapup');
    v_local := p_now at time zone s.timezone;
    v_date := v_local::date;
    continue when v_local::time < s.wrapup_time or v_local::time > s.wrapup_time + interval '3 hours';
    continue when not public.is_school_day(s.id, v_date);
    v_wallet := public.school_has_feature(s.id, 'wallet');

    -- Every day: each child who came in, to each parent who wants it daily.
    insert into public.sms_logs (school_id, student_id, guardian_id, phone, message, type, dedupe_key, vars)
    select s.id, st.id, g.id, g.phone,
           st.first_name || ' at ' || s.name || ' today: ' || d.details,
           'wrapup',
           st.id || ':' || v_date || ':wrapup:' || g.id,
           jsonb_build_object('1', st.first_name, '2', s.name, '3', d.details)
    from public.attendance at
    join public.students st on st.id = at.holder_id and at.holder_type = 'student'
    join public.student_guardians sg on sg.student_id = st.id
    join public.guardians g on g.id = sg.guardian_id and g.wrapup = 'daily'
    left join public.wallets w on w.kind = 'student' and w.student_id = st.id
    cross join lateral (
      select 'arrived ' || to_char(at.sign_in_at at time zone s.timezone, 'FMHH12:MI AM') ||
             case when (at.sign_in_at at time zone s.timezone)::time > s.resumption_time then ' (late)' else '' end ||
             case when at.sign_out_at is null then ', still in school at the time of this message'
                  when st.transport = 'bus' then ', left on the bus at ' || to_char(at.sign_out_at at time zone s.timezone, 'FMHH12:MI AM')
                  when at.picked_up_by is not null then ', picked up by ' || at.picked_up_by || ' at ' || to_char(at.sign_out_at at time zone s.timezone, 'FMHH12:MI AM')
                  else ', left at ' || to_char(at.sign_out_at at time zone s.timezone, 'FMHH12:MI AM') end ||
             case when v_wallet and w.id is not null then
               '. Tuck shop: ' || coalesce((select 'spent ' || public.naira_text(sum(sa.total_kobo)::bigint)
                                            from public.sales sa where sa.student_id = st.id and sa.sale_date = v_date and sa.status = 'approved'
                                            having sum(sa.total_kobo) > 0), 'nothing bought') ||
               ', balance ' || public.naira_text(w.balance_kobo - w.held_kobo)
             else '' end || '.' as details
    ) d
    where at.school_id = s.id and at.date = v_date and at.sign_in_at is not null and st.status = 'active'
    on conflict (dedupe_key) do nothing;
    get diagnostics v_n = row_count;
    v_count := v_count + v_n;

    -- Fridays: the week, for parents who asked for weekly.
    if extract(isodow from v_date) = 5 then
      v_monday := v_date - 4;
      select count(*) into v_days from generate_series(v_monday, v_date, interval '1 day') g(d) where public.is_school_day(s.id, g.d::date);
      insert into public.sms_logs (school_id, student_id, guardian_id, phone, message, type, dedupe_key, vars)
      select s.id, st.id, g.id, g.phone,
             st.first_name || ' at ' || s.name || ' this week: ' || d.details,
             'wrapup',
             st.id || ':' || v_monday || ':wrapup_week:' || g.id,
             jsonb_build_object('1', st.first_name, '2', s.name, '3', d.details)
      from public.students st
      join public.student_guardians sg on sg.student_id = st.id
      join public.guardians g on g.id = sg.guardian_id and g.wrapup = 'weekly'
      left join public.wallets w on w.kind = 'student' and w.student_id = st.id
      cross join lateral (
        select count(*) filter (where a.sign_in_at is not null) as days_in,
               count(*) filter (where (a.sign_in_at at time zone s.timezone)::time > s.resumption_time) as late
        from public.attendance a
        where a.holder_type = 'student' and a.holder_id = st.id and a.date between v_monday and v_date
      ) wk
      cross join lateral (
        select 'in school ' || wk.days_in || ' of ' || greatest(v_days, wk.days_in) || ' days' ||
               case when wk.late > 0 then ', late ' || wk.late || case when wk.late = 1 then ' time' else ' times' end else '' end ||
               case when v_wallet and w.id is not null then
                 '. Tuck shop: ' || coalesce((select 'spent ' || public.naira_text(sum(sa.total_kobo)::bigint)
                                              from public.sales sa where sa.student_id = st.id and sa.sale_date between v_monday and v_date and sa.status = 'approved'
                                              having sum(sa.total_kobo) > 0), 'nothing bought') ||
                 ', balance ' || public.naira_text(w.balance_kobo - w.held_kobo)
               else '' end || '.' as details
      ) d
      where st.school_id = s.id and st.status = 'active' and wk.days_in > 0
      on conflict (dedupe_key) do nothing;
      get diagnostics v_n = row_count;
      v_count := v_count + v_n;
    end if;
  end loop;
  return v_count;
end;
$$;

revoke execute on function public.queue_absence_chase(timestamptz, uuid), public.flag_absence_chase(timestamptz, uuid),
  public.queue_wrapups(timestamptz, uuid), public.naira_text(bigint) from public, anon, authenticated;
grant execute on function public.queue_absence_chase(timestamptz, uuid), public.flag_absence_chase(timestamptz, uuid),
  public.queue_wrapups(timestamptz, uuid), public.naira_text(bigint) to service_role;

-- The 15-minute alerts job runs the new jobs too.
select cron.unschedule('tapin-alerts-15min') where exists (select 1 from cron.job where jobname = 'tapin-alerts-15min');
select cron.schedule('tapin-alerts-15min', '*/15 * * * *', $job$
  select public.queue_absence_alerts(); select public.queue_absence_chase(); select public.flag_absence_chase();
  select public.check_offline_devices(); select public.queue_daily_summaries(); select public.queue_wrapups();
$job$);
