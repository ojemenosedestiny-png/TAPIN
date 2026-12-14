-- Moments, phase 6b: the 4pm wrap-up mentions the day's Moments ("1 new Moment") for the child, next to the lessons
-- line, so parents get them in the summary and never one WhatsApp per Moment. day_class_text is re-declared unchanged
-- apart from that. (The deletions run in the app's send job: originals after 24 hours, copies at expiry or when
-- consent is withdrawn.)
-- Faster look-ups for the deletion job.
create index if not exists moments_originals_due on public.moments (created_at) where original_path is not null;
create index if not exists moments_expiry on public.moments (expires_at) where status = 'shared';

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
  ), mom as (
    -- Moments shared today with this child's own copy (with Moments on for the school).
    select case when count(*) = 1 then '1 new Moment' when count(*) > 1 then count(*) || ' new Moments' end as t
    from public.moment_tags mt join public.moments m on m.id = mt.moment_id
    where mt.student_id = p_student and mt.copy_path is not null and m.date = p_date and m.status = 'shared'
      and public.school_has_feature(m.school_id, 'moments')
  )
  select nullif(concat_ws('; ', (select t from lessons), (select t from bay), (select t from mom)), '')
$$;
