-- TapIn for Churches, phase 5: children not collected, and the summary after the last service.
--  * church_alert_settings: the phones of the children's church head and the pastor. Read and written by the server only.
--  * church_uncollected: 15 minutes after a service ends, one WhatsApp to the head about the children still waiting.
--  * church_summary_due and church_summary: when the day's summary should go, and its numbers (counts only, no names).
-- Both run in the send job that already runs every 2 minutes.

insert into public.features (key, name, description, package, status, sort, kinds) values
  ('church_reports', 'Pastor reports', 'A summary on the pastor''s WhatsApp after the last service, and reports.', 'standard', 'coming_soon', 203, '{church}')
on conflict (key) do nothing;

create table if not exists public.church_alert_settings (
  school_id        uuid primary key references public.schools (id) on delete cascade,
  head_phone       text check (head_phone ~ '^\+[0-9]{8,15}$'),
  tell_parents     boolean not null default false, -- the child's parents get the "still waiting" message too
  pastor_phone     text check (pastor_phone ~ '^\+[0-9]{8,15}$'),
  summary_enabled  boolean not null default true,
  last_summary_on  date,
  updated_by       uuid references public.users (id) on delete set null,
  updated_at       timestamptz not null default now()
);
alter table public.church_alert_settings enable row level security;
revoke all on public.church_alert_settings from anon, authenticated;
grant select on public.church_alert_settings to authenticated;
drop policy if exists church_alert_settings_read on public.church_alert_settings;
create policy church_alert_settings_read on public.church_alert_settings for select to authenticated using (public.is_school_admin(school_id));
drop policy if exists mfa_required on public.church_alert_settings;
create policy mfa_required on public.church_alert_settings as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok());

alter table public.service_sessions add column if not exists waiting_checked_at timestamptz; -- the 15-minute check was done
create index if not exists service_sessions_unchecked on public.service_sessions (ends_at) where waiting_checked_at is null;

alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('unknown_card', 'device_offline', 'late_arrival', 'sms_failed', 'allowance', 'attendance_watch',
                  'pickup_denied', 'emergency',
                  'handover_flag', 'early_pickup', 'code_lock', 'renewal_due',
                  'staff_late', 'staff_early', 'staff_pin', 'staff_no_checkout',
                  'no_card', 'wallet', 'absence_chase', 'missing_child', 'pattern', 'teacher_note', 'fees',
                  'out_of_class', 'church_code', 'church_waiting'));

-- Children of a service not collected by p_now. A child already checked in to a later service is not waiting.
create or replace function public.church_waiting(p_session uuid, p_now timestamptz)
returns setof public.church_checkins language sql stable security definer set search_path = '' as $$
  select c.* from public.church_checkins c
   where c.session_id = p_session and c.released_at is null
     and not exists (select 1 from public.church_checkins o join public.service_sessions s on s.id = o.session_id
                      where o.child_id = c.child_id and o.id <> c.id and o.released_at is null and s.ends_at > p_now)
$$;

/*
 * Once for each service, 15 minutes after it ends: queues the messages and a note on the dashboard, and writes the
 * audit, all in one step. A service that ended over 2 hours ago is past helping and is left alone.
 * Up to three names in the message, then a number. Returns how many services had children waiting.
 */
create or replace function public.church_uncollected(p_now timestamptz default now(), p_school uuid default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  s record;
  w record;
  v_head text;
  v_parents boolean;
  v_found integer := 0;
begin
  for s in
    update public.service_sessions ss set waiting_checked_at = p_now
      from public.schools sc
     where sc.id = ss.school_id and sc.kind = 'church' and (p_school is null or sc.id = p_school)
       and ss.waiting_checked_at is null
       and ss.ends_at <= p_now - interval '15 minutes' and ss.ends_at > p_now - interval '2 hours'
       and public.school_has_feature(sc.id, 'church_checkin')
    returning ss.id, ss.school_id, ss.name, sc.name as church
  loop
    select count(*)::integer as n,
           case when count(*) = 1 then min(k.first_name)
                when count(*) <= 3 then array_to_string((array_agg(k.first_name order by k.first_name))[1:count(*)::integer - 1], ', ') || ' and ' || (array_agg(k.first_name order by k.first_name desc))[1]
                else count(*) || ' children' end as who,
           string_agg(distinct coalesce(r.name, s.church), ', ') as places
      into w
      from public.church_waiting(s.id, p_now) c
      join public.students k on k.id = c.child_id
      left join public.rooms r on r.id = c.room_id;
    continue when w.n = 0;
    v_found := v_found + 1;

    insert into public.notifications (school_id, kind, message, dedupe_key)
    values (s.school_id, 'church_waiting', w.n || case when w.n = 1 then ' child has' else ' children have' end || ' not been collected, 15 minutes after ' || s.name || ' (' || w.places || ').', 'church-waiting:' || s.id)
    on conflict (dedupe_key) do nothing;
    insert into public.church_audit (school_id, action, session_id, child_id, checkin_id, details, at)
    select s.school_id, 'waiting.alert', s.id, c.child_id, c.id, jsonb_build_object('room', c.room_id), p_now from public.church_waiting(s.id, p_now) c;

    select a.head_phone, a.tell_parents into v_head, v_parents from public.church_alert_settings a where a.school_id = s.school_id;
    if v_head is not null then
      insert into public.sms_logs (school_id, phone, type, message, vars, dedupe_key)
      values (s.school_id, v_head, 'church_uncollected', 'Tapin: ' || w.who || ' is still waiting at ' || w.places || '. Please come now.',
              jsonb_build_object('1', w.who, '2', w.places), 'church_uncollected:' || s.id || ':head')
      on conflict (dedupe_key) do nothing;
    end if;
    if v_parents then
      -- One message to each parent for each of their children.
      insert into public.sms_logs (school_id, guardian_id, phone, type, message, vars, dedupe_key)
      select s.school_id, g.id, g.phone, 'church_uncollected', 'Tapin: ' || k.first_name || ' is still waiting at ' || coalesce(r.name, s.church) || '. Please come now.',
             jsonb_build_object('1', k.first_name, '2', coalesce(r.name, s.church)), 'church_uncollected:' || c.id || ':' || g.id
        from public.church_waiting(s.id, p_now) c
        join public.students k on k.id = c.child_id
        join public.guardians g on g.family_id = c.family_id and g.school_id = s.school_id
        left join public.rooms r on r.id = c.room_id
      on conflict (dedupe_key) do nothing;
    end if;
  end loop;
  return v_found;
end;
$$;

/*
 * Churches whose summary should go now, each marked as done so that two runs can't both send it: half an hour after
 * the day's last service (or last night's, for a vigil), for up to 4 hours, when a child was checked in.
 * The day is the day the service began.
 */
create or replace function public.church_summary_due(p_now timestamptz default now(), p_school uuid default null)
returns table (school_id uuid, day date, before date) language plpgsql security definer set search_path = '' as $$
declare a record; d date; v_end timestamptz;
begin
  for a in
    select x.school_id as id, x.last_summary_on as done, sc.timezone as tz from public.church_alert_settings x join public.schools sc on sc.id = x.school_id
     where x.summary_enabled and x.pastor_phone is not null and sc.kind = 'church' and (p_school is null or sc.id = p_school)
       for update of x skip locked
  loop
    for d in select (p_now at time zone a.tz)::date - n from generate_series(1, 0, -1) n loop
      continue when a.done >= d;
      select max(s.ends_at) into v_end from public.service_sessions s where s.school_id = a.id and s.date = d;
      continue when v_end is null or p_now < v_end + interval '30 minutes' or p_now > v_end + interval '4 hours';
      continue when not exists (select 1 from public.church_checkins c join public.service_sessions s on s.id = c.session_id where s.school_id = a.id and s.date = d);
      -- Another service is still to come today.
      continue when exists (select 1 from public.services v cross join lateral public.service_times(v.id, d) t
        where v.school_id = a.id and v.active and (v.on_date = d or v.weekday = extract(isodow from d)) and t.ends_at > p_now
          and not exists (select 1 from public.service_sessions s where s.service_id = v.id and s.date = d));
      continue when not public.school_has_feature(a.id, 'church_reports');
      update public.church_alert_settings x set last_summary_on = d where x.school_id = a.id;
      school_id := a.id; day := d; before := a.done;
      return next;
      exit;
    end loop;
  end loop;
end;
$$;

-- One day's numbers. Children and families are counted once, however many services they came to.
create or replace function public.church_summary(p_school uuid, p_day date, p_now timestamptz default now())
returns jsonb language sql stable security definer set search_path = '' as $$
  with s as (select id, name, starts_at, ends_at from public.service_sessions where school_id = p_school and date = p_day),
       c as (select k.id, k.child_id, k.family_id, k.session_id, k.released_at from public.church_checkins k join s on s.id = k.session_id),
       z as (select timezone from public.schools where id = p_school)
  select jsonb_build_object(
    'day', p_day,
    'children', (select count(distinct child_id) from c),
    'families', (select count(distinct family_id) from c),
    'last_week', (select count(distinct k.child_id) from public.church_checkins k join public.service_sessions l on l.id = k.session_id where l.school_id = p_school and l.date = p_day - 7),
    'first_timers', (select count(distinct c.family_id) from c join public.families f on f.id = c.family_id where f.first_timer),
    'registered', (select count(*) from public.families f, z where f.school_id = p_school and (f.created_at at time zone z.timezone)::date = p_day),
    'calls', (select count(*) from public.parent_calls p join c on c.id = p.checkin_id),
    'refused', (select count(*) from public.church_audit a, z where a.school_id = p_school and a.action like 'refused.%' and (a.at at time zone z.timezone)::date = p_day),
    'waiting', (select count(distinct w.child_id) from s cross join lateral public.church_waiting(s.id, p_now) w where s.ends_at <= p_now),
    'services', coalesce((select jsonb_agg(jsonb_build_object('name', s.name, 'children', (select count(distinct child_id) from c where c.session_id = s.id)) order by s.starts_at) from s), '[]')
  )
$$;

revoke execute on function public.church_waiting(uuid, timestamptz), public.church_uncollected(timestamptz, uuid),
  public.church_summary_due(timestamptz, uuid), public.church_summary(uuid, date, timestamptz) from public, anon, authenticated;
grant execute on function public.church_waiting(uuid, timestamptz), public.church_uncollected(timestamptz, uuid),
  public.church_summary_due(timestamptz, uuid), public.church_summary(uuid, date, timestamptz) to service_role;
