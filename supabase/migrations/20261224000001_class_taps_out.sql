-- Class updates, phase 1: tap out with a reason, teacher marks, shared-room readers.
--  * class_taps gains direction (in / out), reason, source (a card tap or the teacher) and marked_by. Existing rows are
--    card taps in. A card tap out carries why the child left (toilet, sick bay, library, office, other); a teacher's
--    mark is "with me" (in) or "sick bay", "excused", "absent" (out).
--  * A shared-room reader (lab, library, hall) is a reader for no single class: the room is the device's name, and it
--    accepts the children of whichever class the teacher started a lesson for there.
--  * A missing-child alert can be cleared as "excused".
--  * The missing-child check and the missed-subject pattern only count taps in (a teacher's "absent" mark isn't
--    presence). Both functions are re-declared unchanged apart from that.

-- ---------------------------------------------------------------------------
-- class_taps: in and out, card or teacher
-- ---------------------------------------------------------------------------
alter table public.class_taps
  add column if not exists direction text not null default 'in',
  add column if not exists reason    text,
  add column if not exists source    text not null default 'tap',
  add column if not exists marked_by uuid references public.staff (id) on delete set null;
alter table public.class_taps drop constraint if exists class_taps_direction_check;
alter table public.class_taps add constraint class_taps_direction_check check (direction in ('in', 'out'));
alter table public.class_taps drop constraint if exists class_taps_source_check;
alter table public.class_taps add constraint class_taps_source_check check (source in ('tap', 'teacher'));
alter table public.class_taps drop constraint if exists class_taps_reason_check;
alter table public.class_taps add constraint class_taps_reason_check check (
  (source = 'tap' and direction = 'in' and reason is null)
  or (source = 'tap' and direction = 'out' and reason in ('toilet', 'sick_bay', 'library', 'office', 'other'))
  or (source = 'teacher' and direction = 'in' and reason = 'with_me')
  or (source = 'teacher' and direction = 'out' and reason in ('sick_bay', 'excused', 'absent'))
);
-- The latest tap per child, for "is this child in or out now?" and the 60-second rule.
create index if not exists class_taps_student_latest on public.class_taps (student_id, date, tapped_at desc);

-- ---------------------------------------------------------------------------
-- Devices: a shared-room reader
-- ---------------------------------------------------------------------------
alter table public.devices add column if not exists shared_room boolean not null default false;
alter table public.devices drop constraint if exists devices_one_role;
alter table public.devices add constraint devices_one_role
  check (num_nonnulls(vendor_id, class_id) + (case when shared_room then 1 else 0 end) <= 1);
grant select (shared_room) on public.devices to authenticated;

-- ---------------------------------------------------------------------------
-- Missing-child alerts: "excused" clears one too
-- ---------------------------------------------------------------------------
alter table public.missing_alerts drop constraint if exists missing_alerts_clear_reason_check;
alter table public.missing_alerts add constraint missing_alerts_clear_reason_check
  check (clear_reason is null or clear_reason in ('with_me', 'sick_bay', 'excused', 'in_class', 'left'));

-- ---------------------------------------------------------------------------
-- Only taps in count as being in class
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
      set status = case when exists (select 1 from public.class_taps ct where ct.student_id = m.student_id and ct.date = v_date and ct.direction = 'in') then 'in_class' else 'left' end,
          clear_reason = case when exists (select 1 from public.class_taps ct where ct.student_id = m.student_id and ct.date = v_date and ct.direction = 'in') then 'in_class' else 'left' end,
          cleared_at = p_now
      where m.school_id = s.id and m.date = v_date and m.status = 'open'
        and (exists (select 1 from public.class_taps ct where ct.student_id = m.student_id and ct.date = v_date and ct.direction = 'in')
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
        and not exists (select 1 from public.class_taps ct where ct.student_id = st.id and ct.date = v_date and ct.direction = 'in')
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
          and not exists (select 1 from public.class_taps ct where ct.lesson_id = l.id and ct.student_id = st.id
                            and (ct.direction = 'in' or ct.reason in ('excused', 'sick_bay')))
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
