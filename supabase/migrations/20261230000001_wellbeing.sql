-- Child safety, phase 5: early warning signs, inside the nightly pattern job.
--  * Each morning (with the pattern alerts), each child's school week so far is compared with their own previous
--    four weeks. Signs: buys much less food (wallet schools), late or absent much more often, misses the same subject
--    again and again, out of class much more (tap-outs and sick bay), used the "I need to talk" button.
--  * Two or more signs (editable) in a week → one quiet note for the class teacher: "Ada's pattern has changed this
--    week. Worth a check-in." The note never lists the signs (so the help button's use is never shown) and never
--    says "bullying"; parents are never told. The teacher answers "checked, fine" or "raised with the safety lead".
--  * wellbeing_flags is like help requests: not readable through the API; the server shows the note to the class
--    teacher and the signs to the safety leads and principal, and audits every read.

alter table public.safety_settings
  add column if not exists wellbeing_enabled     boolean not null default true,
  add column if not exists wellbeing_min_signs   integer not null default 2 check (wellbeing_min_signs between 1 and 5),
  add column if not exists wellbeing_drop_percent integer not null default 50 check (wellbeing_drop_percent between 20 and 90),
  add column if not exists wellbeing_note        text not null default '{first_name}''s pattern has changed this week. Worth a check-in.'
    check (length(trim(wellbeing_note)) between 5 and 200);

create table if not exists public.wellbeing_flags (
  id              uuid primary key default gen_random_uuid(),
  school_id       uuid not null references public.schools (id) on delete cascade,
  student_id      uuid not null references public.students (id) on delete cascade,
  class_id        uuid references public.classes (id) on delete set null,
  week            date not null,                    -- the Monday
  signs           text[] not null check (cardinality(signs) between 1 and 5
                    and signs <@ array['food', 'late_absent', 'missed_subject', 'out_of_class', 'help']),
  created_at      timestamptz not null default now(),
  teacher_answer  text check (teacher_answer is null or teacher_answer in ('checked_fine', 'raised')),
  answered_by     uuid references public.users (id) on delete set null,
  answered_at     timestamptz,
  unique (student_id, week),
  check ((teacher_answer is null) = (answered_at is null))
);
create index if not exists wellbeing_flags_class on public.wellbeing_flags (class_id, week);
create index if not exists wellbeing_flags_school on public.wellbeing_flags (school_id, created_at desc);
alter table public.wellbeing_flags enable row level security;
revoke all on public.wellbeing_flags from anon, authenticated;
drop policy if exists mfa_required on public.wellbeing_flags;
create policy mfa_required on public.wellbeing_flags as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok());

create or replace function public.queue_wellbeing_flags(p_now timestamptz default now(), p_school uuid default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  s record;
  v_day date;      -- yesterday, school-local: the last day looked at
  v_monday date;
  v_base_from date;
  v_dw integer;    -- school days this week so far
  v_db integer;    -- school days in the four weeks before
  v_wallet boolean;
  v_count integer := 0;
  v_n integer;
begin
  for s in
    select sc.id, sc.timezone, sc.resumption_time, ss.wellbeing_min_signs, ss.wellbeing_drop_percent
    from public.schools sc
    join public.safety_settings ss on ss.school_id = sc.id
    where ss.wellbeing_enabled and (p_school is null or sc.id = p_school)
  loop
    continue when not public.school_has_feature(s.id, 'child_safety');
    v_day := (p_now at time zone s.timezone)::date - 1;
    v_monday := v_day - (extract(isodow from v_day)::integer - 1);
    v_base_from := v_monday - 28;
    select count(*) into v_dw from generate_series(v_monday, v_day, interval '1 day') g(d) where public.is_school_day(s.id, g.d::date);
    select count(*) into v_db from generate_series(v_base_from, v_monday - 1, interval '1 day') g(d) where public.is_school_day(s.id, g.d::date);
    continue when v_dw < 2 or v_db < 5;
    v_wallet := public.school_has_feature(s.id, 'wallet');

    with days as (
      select g.d::date as d, g.d::date >= v_monday as this_week
      from generate_series(v_base_from, v_day, interval '1 day') g(d)
      where public.is_school_day(s.id, g.d::date)
    ), kids as (
      select st.id, st.class_id from public.students st where st.school_id = s.id and st.status = 'active'
    ), per_day as (
      select k.id as student_id, dd.d, dd.this_week,
             a.sign_in_at,
             (a.sign_in_at is not null and (a.sign_in_at at time zone s.timezone)::time > s.resumption_time) as late,
             (a.sign_in_at is null and not exists (select 1 from public.excusals e where e.student_id = k.id and e.date = dd.d)) as absent,
             exists (select 1 from public.sales sa where sa.student_id = k.id and sa.sale_date = dd.d and sa.status = 'approved') as bought,
             (select count(*) from public.class_outings o where o.student_id = k.id and o.date = dd.d)
               + (select count(*) from public.sick_bay_visits v where v.student_id = k.id and v.date = dd.d) as outs
      from kids k cross join days dd
      left join public.attendance a on a.holder_type = 'student' and a.holder_id = k.id and a.date = dd.d
    ), rates as (
      select student_id,
             count(*) filter (where this_week and (late or absent))::numeric as lateabs_w,
             count(*) filter (where not this_week and (late or absent))::numeric / v_db as lateabs_base_rate,
             count(*) filter (where this_week and bought)::numeric / v_dw as bought_rate_w,
             count(*) filter (where not this_week and bought)::numeric / v_db as bought_rate_base,
             count(*) filter (where this_week and sign_in_at is not null) as in_w,
             sum(outs) filter (where this_week)::numeric as outs_w,
             coalesce(sum(outs) filter (where not this_week), 0)::numeric / v_db as outs_base_rate
      from per_day group by student_id
    ), missed as (
      -- In school when it started, the reader was used for it, and no tap (in or out) or teacher mark but "absent".
      select x.student_id from (
        select st.id as student_id, l.subject_name, count(*) as n
        from public.lessons l
        join kids st on st.class_id = l.class_id
        join public.attendance at on at.holder_type = 'student' and at.holder_id = st.id and at.date = l.date
          and at.sign_in_at <= l.started_at and (at.sign_out_at is null or at.sign_out_at > l.started_at)
        where l.school_id = s.id and l.date between v_monday and v_day and l.ended_at is not null
          and exists (select 1 from public.class_taps ct where ct.lesson_id = l.id)
          and not exists (select 1 from public.class_taps ct where ct.lesson_id = l.id and ct.student_id = st.id
                          and (ct.source = 'tap' or ct.reason <> 'absent'))
        group by st.id, l.subject_name
        having count(*) >= 2
      ) x group by x.student_id
    ), helped as (
      select distinct h.student_id from public.help_requests h
      where h.school_id = s.id and (h.created_at at time zone s.timezone)::date between v_monday and v_day
    ), signs as (
      select r.student_id, array_remove(array[
        case when v_wallet and r.in_w >= 2 and r.bought_rate_base >= 0.5
                  and r.bought_rate_w <= r.bought_rate_base * (100 - s.wellbeing_drop_percent) / 100.0 then 'food' end,
        case when r.lateabs_w >= 2 and r.lateabs_w / v_dw >= greatest(r.lateabs_base_rate * 2, 0.0001) then 'late_absent' end,
        case when exists (select 1 from missed m where m.student_id = r.student_id) then 'missed_subject' end,
        case when r.outs_w >= 3 and r.outs_w / v_dw >= greatest(r.outs_base_rate * 2, 0.0001) then 'out_of_class' end,
        case when exists (select 1 from helped h where h.student_id = r.student_id) then 'help' end
      ], null) as list
      from rates r
    )
    insert into public.wellbeing_flags (school_id, student_id, class_id, week, signs)
    select s.id, sg.student_id, k.class_id, v_monday, sg.list
    from signs sg join kids k on k.id = sg.student_id
    where cardinality(sg.list) >= s.wellbeing_min_signs
    on conflict (student_id, week) do update set signs = excluded.signs
      where wellbeing_flags.teacher_answer is null and not (wellbeing_flags.signs @> excluded.signs and excluded.signs @> wellbeing_flags.signs);
    get diagnostics v_n = row_count;
    v_count := v_count + v_n;
  end loop;
  return v_count;
end;
$$;
revoke execute on function public.queue_wellbeing_flags(timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.queue_wellbeing_flags(timestamptz, uuid) to service_role;

-- The nightly pattern job runs the early warning signs too.
select cron.unschedule('tapin-patterns-daily') where exists (select 1 from cron.job where jobname = 'tapin-patterns-daily');
select cron.schedule('tapin-patterns-daily', '0 5 * * *', $job$ select public.queue_pattern_alerts(); select public.queue_wellbeing_flags(); $job$);
