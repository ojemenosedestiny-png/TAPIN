-- Morning briefing (feature "briefing", Premium): one WhatsApp summary for the school's leaders each school day.
--
-- It goes to the director's phone the school already set (lesson_settings.director_phone) and up to two more
-- numbers, at 8:30 on school days unless the school changes the time or adds weekends. It covers attendance so far,
-- what happened since the last school day (alerts), money since then (fees and the tuck shop) and what is waiting
-- for the school. Each part appears only when the school has that feature. New tables only; nothing existing changes.

create table if not exists public.briefing_settings (
  school_id     uuid primary key references public.schools (id) on delete cascade,
  enabled       boolean not null default true,
  send_time     time not null default '08:30' check (send_time between '05:00' and '12:00'),
  weekends      boolean not null default false,
  extra_phones  text[] not null default '{}' check (cardinality(extra_phones) <= 2),
  last_sent_on  date,
  updated_by    uuid references public.users (id) on delete set null,
  updated_at    timestamptz not null default now()
);
alter table public.briefing_settings enable row level security;
revoke all on public.briefing_settings from anon;
revoke insert, update, delete, truncate on public.briefing_settings from authenticated; -- the server writes
drop policy if exists briefing_settings_read on public.briefing_settings;
create policy briefing_settings_read on public.briefing_settings for select to authenticated using (public.is_school_admin(school_id));
drop policy if exists mfa_required on public.briefing_settings;
create policy mfa_required on public.briefing_settings as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok());

-- The numbers for one school's briefing, at p_now. "Since" is the start of the last school day before today (so on a
-- Monday it covers Friday and the weekend). Counts only: no names.
create or replace function public.briefing_numbers(p_school uuid, p_now timestamptz default now())
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  s record; v_local timestamp; v_today date; v_prev date; v_since timestamptz; v_until timestamptz; i integer;
  att jsonb; issues jsonb; money jsonb; waiting jsonb;
begin
  select id, timezone, resumption_time into s from public.schools where id = p_school;
  if not found then return null; end if;
  v_local := p_now at time zone s.timezone;
  v_today := v_local::date;
  v_prev := v_today - 1;
  for i in 1..10 loop
    exit when public.is_school_day(p_school, v_prev);
    v_prev := v_prev - 1;
  end loop;
  v_since := v_prev::timestamp at time zone s.timezone;
  v_until := v_today::timestamp at time zone s.timezone;

  select jsonb_build_object(
    'students', count(*),
    'in', count(a.id) filter (where a.sign_in_at is not null),
    'late', count(a.id) filter (where a.sign_in_at is not null and date_trunc('minute', a.sign_in_at at time zone s.timezone)::time > s.resumption_time),
    'excused', count(e.id) filter (where a.sign_in_at is null),
    'staff', (select count(*) from public.staff where school_id = p_school and status = 'active'),
    'staff_in', (select count(*) from public.attendance where school_id = p_school and holder_type = 'staff' and date = v_today and sign_in_at is not null),
    'staff_late', (select count(*) from public.notifications where school_id = p_school and kind = 'staff_late' and created_at >= v_until)
  ) into att
  from public.students st
  left join public.attendance a on a.holder_type = 'student' and a.holder_id = st.id and a.date = v_today
  left join public.excusals e on e.student_id = st.id and e.date = v_today
  where st.school_id = p_school and st.status = 'active';

  select jsonb_build_object(
    'missing', (select count(*) from public.missing_alerts where school_id = p_school and date >= v_prev and date < v_today),
    'missing_open', (select count(*) from public.missing_alerts where school_id = p_school and date >= v_prev and date < v_today and status = 'open'),
    'kinds', coalesce((select jsonb_object_agg(kind, n) from (
       select kind, count(*) as n from public.notifications
       where school_id = p_school and created_at >= v_since and created_at < v_until
         and kind in ('unknown_card', 'device_offline', 'pickup_denied', 'handover_flag', 'early_pickup', 'emergency', 'no_card', 'sms_failed')
       group by kind) k), '{}'::jsonb)
  ) into issues;

  select jsonb_build_object(
    'fees_online', coalesce((select sum(amount_kobo) from public.fee_payments where school_id = p_school and status = 'paid' and method = 'opay' and paid_at >= v_since and paid_at < v_until), 0),
    'fees_office', coalesce((select sum(amount_kobo) from public.fee_payments where school_id = p_school and status = 'paid' and method <> 'opay' and paid_at >= v_since and paid_at < v_until), 0),
    'fees_owing', coalesce((select sum(greatest(total_kobo - paid_kobo, 0)) from public.fee_bills where school_id = p_school and status = 'open'), 0),
    'sales', coalesce((select sum(total_kobo) from public.sales where school_id = p_school and status = 'approved' and sold_at >= v_since and sold_at < v_until), 0),
    'sales_count', (select count(*) from public.sales where school_id = p_school and status = 'approved' and sold_at >= v_since and sold_at < v_until),
    'topups', coalesce((select sum(amount_kobo) from public.topups where school_id = p_school and status = 'paid' and paid_at >= v_since and paid_at < v_until), 0)
  ) into money;

  select jsonb_build_object(
    'notes', (select count(*) from public.teacher_notes where school_id = p_school and status = 'pending'),
    'payouts', (select count(*) from public.payouts where school_id = p_school and status = 'pending_approval'),
    'calls', (select count(*) from public.absence_replies where school_id = p_school and status = 'no_reply' and date >= v_prev)
  ) into waiting;

  return jsonb_build_object('today', v_today, 'since', v_prev, 'attendance', att, 'issues', issues, 'money', money, 'waiting', waiting);
end;
$$;
revoke execute on function public.briefing_numbers(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.briefing_numbers(uuid, timestamptz) to service_role;
