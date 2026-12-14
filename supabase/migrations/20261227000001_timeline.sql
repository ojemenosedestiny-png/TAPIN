-- Class updates, phase 3: the school day timeline, lesson notes, and the wrap-up summary.
--  * lesson_notes: one short line per lesson for parents, written by the teacher on the class reader when they end the
--    lesson (text only for now; a board photo comes with Moments). Shown in each child's day timeline.
--  * alert_settings: lesson notes required / optional / off; how many days of timeline parents see; when lunch ends
--    (for "No purchase at lunch", with the wallet on).
--  * The 4pm wrap-up (daily) gains the day's lessons and sick bay visits and a link to the full day, for schools with
--    class updates on. queue_wrapups is re-declared unchanged apart from that.

alter table public.alert_settings
  add column if not exists lesson_notes   text not null default 'optional' check (lesson_notes in ('off', 'optional', 'required')),
  add column if not exists timeline_days  integer not null default 14 check (timeline_days between 1 and 60),
  add column if not exists lunch_end_time time;

create table if not exists public.lesson_notes (
  lesson_id   uuid primary key references public.lessons (id) on delete cascade,
  school_id   uuid not null references public.schools (id) on delete cascade,
  class_id    uuid references public.classes (id) on delete set null,
  staff_id    uuid references public.staff (id) on delete set null,
  date        date not null,
  body        text not null check (length(trim(body)) between 2 and 200),
  created_at  timestamptz not null default now()
);
create index if not exists lesson_notes_class_day on public.lesson_notes (class_id, date);
alter table public.lesson_notes enable row level security;
revoke all on public.lesson_notes from anon;
revoke insert, update, delete on public.lesson_notes from authenticated;
drop policy if exists lesson_notes_select on public.lesson_notes;
create policy lesson_notes_select on public.lesson_notes for select to authenticated
  using (public.is_school_admin(school_id) or (public.is_school_member(school_id) and public.teaches_class(class_id)));
drop policy if exists mfa_required on public.lesson_notes;
create policy mfa_required on public.lesson_notes as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok());

-- "Lessons: 5 of 6 (missed Science); sick bay at 10:40 AM", or null when there's nothing to say. Lessons count when
-- the class reader was used for them and the child was in school when they started. Any card tap in the lesson (in
-- or out) or a teacher's mark other than "absent" counts as there.
create or replace function public.day_class_text(p_student uuid, p_class uuid, p_date date, p_tz text)
returns text language sql stable security definer set search_path = '' as $$
  with att as (
    select a.sign_in_at, a.sign_out_at from public.attendance a
    where a.holder_type = 'student' and a.holder_id = p_student and a.date = p_date and a.sign_in_at is not null
  ), l as (
    select l.subject_name, l.started_at,
           exists (select 1 from public.class_taps ct where ct.lesson_id = l.id and ct.student_id = p_student
                   and (ct.source = 'tap' or ct.reason <> 'absent')) as here
    from public.lessons l cross join att
    where l.class_id = p_class and l.date = p_date
      and exists (select 1 from public.class_taps ct where ct.lesson_id = l.id)
      and l.started_at >= att.sign_in_at and (att.sign_out_at is null or l.started_at < att.sign_out_at)
  ), lessons as (
    select case when count(*) > 0 then
             'Lessons: ' || count(*) filter (where here) || ' of ' || count(*) ||
             coalesce(' (missed ' || string_agg(subject_name, ', ' order by started_at) filter (where not here) || ')', '')
           end as t
    from l
  ), bay as (
    select 'sick bay at ' || string_agg(to_char(v.came_at at time zone p_tz, 'FMHH12:MI AM'), ', ' order by v.came_at) as t
    from public.sick_bay_visits v where v.student_id = p_student and v.date = p_date
  )
  select nullif(concat_ws('; ', (select t from lessons), (select t from bay)), '')
$$;
revoke execute on function public.day_class_text(uuid, uuid, date, text) from public, anon, authenticated;
grant execute on function public.day_class_text(uuid, uuid, date, text) to service_role;

create or replace function public.queue_wrapups(p_now timestamptz default now(), p_school uuid default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  s record;
  v_local timestamp;
  v_date date;
  v_monday date;
  v_days integer;
  v_wallet boolean;
  v_cu boolean;
  v_link text;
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
    -- With class updates: the day's lessons and sick bay visits, and a link to the full day in the parent portal.
    v_cu := public.school_has_feature(s.id, 'class_updates') and public.school_has_feature(s.id, 'class_mode');
    v_link := coalesce((select decrypted_secret from vault.decrypted_secrets where name = 'tapin_app_url'), 'https://www.tapinsafe.app') || '/parent';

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
             else '' end || '.' ||
             case when v_cu then coalesce(' ' || public.day_class_text(st.id, st.class_id, v_date, s.timezone) || '.', '') || ' Full day: ' || v_link else '' end as details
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
