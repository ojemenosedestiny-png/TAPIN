-- Pattern alerts (wallet and automations build, phase 7, feature "pattern_alerts").
-- Every morning at 06:00 Lagos a job looks back over the school days up to yesterday for:
--   late_weekday    late the last 3 times on the same weekday
--   missed_subject  in school but missed the same subject's lesson twice this week (class readers only)
--   low_attendance  attendance below 90% this term (after at least 10 school days)
--   spend_drop      tuck-shop spending fell sharply, or meals stopped (wallet schools)
-- Each finding sends one calm message to the parents and a note to the class teacher. At most once per child per rule
-- per week (low attendance: once per term). Every rule has a switch and a threshold; the wording is editable.

alter table public.alert_settings
  add column if not exists term_start              date,          -- null: guessed (1 Sep, 1 Jan, 15 Apr)
  add column if not exists pattern_late_enabled    boolean not null default true,
  add column if not exists pattern_late_count      integer not null default 3 check (pattern_late_count between 2 and 6),
  add column if not exists pattern_subject_enabled boolean not null default true,
  add column if not exists pattern_subject_count   integer not null default 2 check (pattern_subject_count between 2 and 5),
  add column if not exists pattern_attendance_enabled boolean not null default true,
  add column if not exists pattern_attendance_percent integer not null default 90 check (pattern_attendance_percent between 50 and 99),
  add column if not exists pattern_spend_enabled   boolean not null default true,
  add column if not exists pattern_spend_drop      integer not null default 60 check (pattern_spend_drop between 30 and 100),
  add column if not exists pattern_template        text not null
    default 'Hello from {school}. We noticed that {first_name} {detail}. Is everything all right? Please call the school if we can help.'
    check (length(trim(pattern_template)) between 5 and 480);

create table if not exists public.pattern_alerts (
  id          uuid primary key default gen_random_uuid(),
  school_id   uuid not null references public.schools (id) on delete cascade,
  student_id  uuid not null references public.students (id) on delete cascade,
  class_id    uuid references public.classes (id) on delete set null,
  rule        text not null check (rule in ('late_weekday', 'missed_subject', 'low_attendance', 'spend_drop')),
  period      text not null,                      -- ISO week (2026-W51) or term start (term:2026-09-01)
  detail      text not null check (length(detail) <= 200),
  created_at  timestamptz not null default now(),
  unique (student_id, rule, period)
);
create index if not exists pattern_alerts_school on public.pattern_alerts (school_id, created_at desc);
alter table public.pattern_alerts enable row level security;
revoke all on public.pattern_alerts from anon;
revoke insert, update, delete on public.pattern_alerts from authenticated;
drop policy if exists pattern_alerts_select on public.pattern_alerts;
create policy pattern_alerts_select on public.pattern_alerts for select to authenticated
  using (public.is_school_member(school_id) and public.can_view_student(student_id));
drop policy if exists mfa_required on public.pattern_alerts;
create policy mfa_required on public.pattern_alerts as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok());

alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('unknown_card', 'device_offline', 'late_arrival', 'sms_failed', 'allowance', 'attendance_watch',
                  'pickup_denied', 'emergency',
                  'handover_flag', 'early_pickup', 'code_lock', 'renewal_due',
                  'staff_late', 'staff_early', 'staff_pin', 'staff_no_checkout',
                  'no_card', 'wallet', 'absence_chase', 'missing_child', 'pattern'));

-- The term a date falls in when the school hasn't set one (as the WhatsApp assistant guesses).
create or replace function public.term_start_guess(p_date date)
returns date language sql immutable set search_path = '' as $$
  select case
    when extract(month from p_date) >= 9 then make_date(extract(year from p_date)::int, 9, 1)
    when extract(month from p_date) < 4 or (extract(month from p_date) = 4 and extract(day from p_date) < 15) then make_date(extract(year from p_date)::int, 1, 1)
    else make_date(extract(year from p_date)::int, 4, 15) end
$$;

create or replace function public.queue_pattern_alerts(p_now timestamptz default now(), p_school uuid default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  s record;
  v_day date;        -- yesterday, school-local: the last day looked at
  v_week text;
  v_monday date;
  v_term date;
  v_first date;      -- the school's first day on TapIn: nothing before it is counted
  v_wallet boolean;
  v_count integer := 0;
  v_n integer;
begin
  for s in
    select sc.id, sc.name, sc.timezone, sc.resumption_time, a.*
    from public.schools sc join public.alert_settings a on a.school_id = sc.id
    where (p_school is null or sc.id = p_school)
  loop
    continue when not public.school_has_feature(s.id, 'pattern_alerts');
    v_day := (p_now at time zone s.timezone)::date - 1;
    continue when not public.is_school_day(s.id, v_day);
    v_week := to_char(v_day, 'IYYY-"W"IW');
    v_monday := v_day - (extract(isodow from v_day)::int - 1);
    -- The school's term start, unless it's in the future or left over from an earlier term.
    v_term := case when s.term_start <= v_day and s.term_start > public.term_start_guess(v_day) - 45 then s.term_start
                   else public.term_start_guess(v_day) end;
    select min(a.date) into v_first from public.attendance a where a.school_id = s.id and a.holder_type = 'student';
    continue when v_first is null;
    v_wallet := public.school_has_feature(s.id, 'wallet');

    -- Late the last N times on yesterday's weekday.
    if s.pattern_late_enabled then
      insert into public.pattern_alerts (school_id, student_id, class_id, rule, period, detail)
      select s.id, st.id, st.class_id, 'late_weekday', v_week,
             'has been late the last ' || s.pattern_late_count || ' ' || trim(to_char(v_day, 'Day')) || 's (most recently at ' ||
             to_char(max(at.sign_in_at) at time zone s.timezone, 'FMHH12:MI AM') || ')'
      from public.students st
      cross join lateral (
        select d::date as date from generate_series(v_day - 7 * (s.pattern_late_count + 3), v_day, interval '7 days') d
        where public.is_school_day(s.id, d::date) and d::date >= greatest(v_first, (st.created_at at time zone s.timezone)::date)
        order by d desc limit s.pattern_late_count
      ) days
      left join public.attendance at on at.holder_type = 'student' and at.holder_id = st.id and at.date = days.date
        and date_trunc('minute', at.sign_in_at at time zone s.timezone)::time > s.resumption_time
      where st.school_id = s.id and st.status = 'active'
      group by st.id, st.class_id
      having count(days.date) = s.pattern_late_count and count(at.id) = s.pattern_late_count
      on conflict (student_id, rule, period) do nothing;
      get diagnostics v_n = row_count; v_count := v_count + v_n;
    end if;

    -- In school, but missed the same subject's lesson N times this week (lessons run on a class reader that was used).
    if s.pattern_subject_enabled then
      insert into public.pattern_alerts (school_id, student_id, class_id, rule, period, detail)
      select distinct on (m.student_id) s.id, m.student_id, m.class_id, 'missed_subject', v_week,
             'missed ' || m.missed || ' ' || m.subject || ' lessons this week while in school'
      from (
        select st.id as student_id, st.class_id, l.subject_name as subject, count(*) as missed
        from public.lessons l
        join public.students st on st.class_id = l.class_id and st.status = 'active'
        join public.attendance at on at.holder_type = 'student' and at.holder_id = st.id and at.date = l.date
          and at.sign_in_at <= l.started_at and (at.sign_out_at is null or at.sign_out_at > l.started_at)
        where l.school_id = s.id and l.date between v_monday and v_day and l.class_id is not null
          and exists (select 1 from public.class_taps ct where ct.lesson_id = l.id)
          and not exists (select 1 from public.class_taps ct where ct.lesson_id = l.id and ct.student_id = st.id)
        group by st.id, st.class_id, l.subject_name
        having count(*) >= s.pattern_subject_count
      ) m
      order by m.student_id, m.missed desc
      on conflict (student_id, rule, period) do nothing;
      get diagnostics v_n = row_count; v_count := v_count + v_n;
    end if;

    -- Attendance this term below the threshold, after at least 10 school days.
    if s.pattern_attendance_enabled then
      insert into public.pattern_alerts (school_id, student_id, class_id, rule, period, detail)
      select s.id, r.id, r.class_id, 'low_attendance', 'term:' || v_term,
             'has been in school ' || r.present || ' of ' || r.counted || ' days this term (' || floor(100.0 * r.present / r.counted) || '%)'
      from (
        select st.id, st.class_id,
               count(*) filter (where at.sign_in_at is not null) as present,
               count(*) filter (where at.sign_in_at is not null or e.id is null) as counted
        from public.students st
        cross join lateral (
          select d::date as date from generate_series(greatest(v_term, v_first, (st.created_at at time zone s.timezone)::date), v_day, interval '1 day') d
          where public.is_school_day(s.id, d::date)
        ) days
        left join public.attendance at on at.holder_type = 'student' and at.holder_id = st.id and at.date = days.date
        left join public.excusals e on e.student_id = st.id and e.date = days.date
        where st.school_id = s.id and st.status = 'active'
        group by st.id, st.class_id
      ) r
      where r.counted >= 10 and 100.0 * r.present / r.counted < s.pattern_attendance_percent
      on conflict (student_id, rule, period) do nothing;
      get diagnostics v_n = row_count; v_count := v_count + v_n;
    end if;

    -- Tuck shop: the last 5 school days against the 20 before, for children who were in school.
    if s.pattern_spend_enabled and v_wallet then
      insert into public.pattern_alerts (school_id, student_id, class_id, rule, period, detail)
      select s.id, x.id, x.class_id, 'spend_drop', v_week,
             case when x.meals_before >= 6 and x.meals_recent = 0
                  then 'hasn''t bought a meal at school in the last 5 school days, though they usually do'
                  else 'spent ' || public.naira_text(x.recent::bigint) || ' at the tuck shop in the last 5 school days, much less than usual (about ' ||
                       public.naira_text((x.before / 4)::bigint) || ')' end
      from (
        select st.id, st.class_id,
               coalesce(sum(sa.total_kobo) filter (where sa.sale_date >= w.recent_from), 0) as recent,
               coalesce(sum(sa.total_kobo) filter (where sa.sale_date < w.recent_from), 0) as before,
               (select count(*) from public.sales s2 join public.sale_items si on si.sale_id = s2.id
                where s2.student_id = st.id and s2.status = 'approved' and si.category = 'meals' and s2.sale_date >= w.recent_from and s2.sale_date <= v_day) as meals_recent,
               (select count(*) from public.sales s2 join public.sale_items si on si.sale_id = s2.id
                where s2.student_id = st.id and s2.status = 'approved' and si.category = 'meals' and s2.sale_date >= w.from_day and s2.sale_date < w.recent_from) as meals_before,
               (select count(*) from public.attendance a2 where a2.holder_type = 'student' and a2.holder_id = st.id
                and a2.date between w.recent_from and v_day and a2.sign_in_at is not null) as days_in
        from public.students st
        cross join lateral (
          select min(d) filter (where rn <= 5) as recent_from, min(d) as from_day
          from (select d::date as d, row_number() over (order by d desc) as rn
                from generate_series(v_day - 60, v_day, interval '1 day') d where public.is_school_day(s.id, d::date)) sd
          where rn <= 25
        ) w
        left join public.sales sa on sa.student_id = st.id and sa.status = 'approved' and sa.sale_date between w.from_day and v_day
        where st.school_id = s.id and st.status = 'active'
          and greatest(v_first, (st.created_at at time zone s.timezone)::date) <= w.from_day
        group by st.id, st.class_id, w.recent_from, w.from_day
      ) x
      where x.days_in >= 3
        and ((x.before / 4 >= 100000 and x.recent * 100 <= (x.before / 4) * (100 - s.pattern_spend_drop))
             or (x.meals_before >= 6 and x.meals_recent = 0))
      on conflict (student_id, rule, period) do nothing;
      get diagnostics v_n = row_count; v_count := v_count + v_n;
    end if;

    -- Tell the parents and the class teacher about anything not yet told (the notification marks it told).
    with fresh as (
      select pa.*, exists (select 1 from public.student_guardians sg where sg.student_id = pa.student_id) as has_parents
      from public.pattern_alerts pa
      where pa.school_id = s.id
        and not exists (select 1 from public.notifications n where n.dedupe_key = 'pattern:' || pa.student_id || ':' || pa.rule || ':' || pa.period)
    ), noted as (
      insert into public.notifications (school_id, kind, message, class_id, dedupe_key)
      select s.id, 'pattern', st.first_name || ' ' || st.last_name || coalesce(' (' || c.name || ')', '') || ' ' || f.detail || '.' ||
               case when f.has_parents then ' We have let the parents know.' else ' There is no parent number on file.' end,
             f.class_id, 'pattern:' || f.student_id || ':' || f.rule || ':' || f.period
      from fresh f join public.students st on st.id = f.student_id left join public.classes c on c.id = f.class_id
      on conflict (dedupe_key) do nothing
      returning 1
    )
    insert into public.sms_logs (school_id, student_id, guardian_id, phone, message, type, dedupe_key, vars)
    select s.id, st.id, g.id, g.phone,
           public.render_template(s.pattern_template, jsonb_build_object(
             'first_name', st.first_name, 'full_name', st.first_name || ' ' || st.last_name, 'school', s.name, 'detail', f.detail)),
           'pattern', f.student_id || ':pattern:' || f.rule || ':' || f.period || ':' || g.id,
           jsonb_build_object('1', s.name, '2', st.first_name, '3', f.detail)
    from fresh f
    join public.students st on st.id = f.student_id
    join public.student_guardians sg on sg.student_id = st.id
    join public.guardians g on g.id = sg.guardian_id
    on conflict (dedupe_key) do nothing;
  end loop;
  return v_count;
end;
$$;
revoke execute on function public.queue_pattern_alerts(timestamptz, uuid), public.term_start_guess(date) from public, anon, authenticated;
grant execute on function public.queue_pattern_alerts(timestamptz, uuid), public.term_start_guess(date) to service_role;

-- 05:00 UTC = 06:00 Lagos, as quiet hours end.
select cron.unschedule('tapin-patterns-daily') where exists (select 1 from cron.job where jobname = 'tapin-patterns-daily');
select cron.schedule('tapin-patterns-daily', '0 5 * * *', $job$ select public.queue_pattern_alerts(); $job$);
