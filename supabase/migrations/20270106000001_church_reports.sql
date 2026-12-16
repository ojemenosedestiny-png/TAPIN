-- TapIn for Churches, phase 6: reports, the care list, first-timer follow-up and the hall screen.
--  * families.was_first_timer: stays after the First-timer mark goes, so "how many came back" can be counted.
--  * church_followups: the one message a first-time family gets, the Monday after their visit, and what they answered.
--  * church_hall_settings: the secret link the projector opens. It shows pickup codes only, never a name.
--  * church_report: every number on the Reports page and in its Excel file, for one church.

insert into public.features (key, name, description, package, status, sort, kinds) values
  ('hall_screen', 'Hall screen', 'Shows a parent''s pickup code on the main hall''s screen when a room leader calls them. Never a name.', 'standard', 'coming_soon', 204, '{church}'),
  ('first_timer_followup', 'First-timer follow-up', 'The church''s own message to each first-time family, the Monday after their visit.', 'standard', 'coming_soon', 205, '{church}')
on conflict (key) do nothing;

create index if not exists church_checkins_family on public.church_checkins (family_id, session_id);

-- ---------------------------------------------------------------------------
-- First-timers. A visit is a day, however many services the family stayed for.
-- ---------------------------------------------------------------------------
alter table public.families add column if not exists was_first_timer boolean not null default false;
update public.families set was_first_timer = true where first_timer and not was_first_timer;

create or replace function public.church_visit_days(p_family uuid)
returns integer language sql stable security definer set search_path = '' as $$
  select count(distinct s.date)::integer from public.church_checkins c join public.service_sessions s on s.id = c.session_id where c.family_id = p_family
$$;

-- Marked as first-timers: remembered. Unmarked before they have been twice: it was a mistake, so forgotten.
create or replace function public.keep_first_timer() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.first_timer then
    new.was_first_timer := true;
  elsif tg_op = 'UPDATE' and old.first_timer and public.church_visit_days(new.id) < 2 then
    new.was_first_timer := false;
  end if;
  return new;
end;
$$;
drop trigger if exists families_first_timer on public.families;
create trigger families_first_timer before insert or update of first_timer on public.families
  for each row execute function public.keep_first_timer();

-- By their third visit they are regulars: the mark goes by itself.
create or replace function public.church_now_regular() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.families f where f.id = new.family_id and f.first_timer) and public.church_visit_days(new.family_id) >= 3 then
    update public.families set first_timer = false, updated_at = now() where id = new.family_id;
  end if;
  return null;
end;
$$;
drop trigger if exists church_checkins_regular on public.church_checkins;
create trigger church_checkins_regular after insert on public.church_checkins for each row execute function public.church_now_regular();

-- ---------------------------------------------------------------------------
-- The follow-up, the Monday after a first visit
-- ---------------------------------------------------------------------------
alter table public.church_alert_settings
  add column if not exists followup_enabled boolean not null default false, -- the church writes its message first
  add column if not exists followup_message text check (length(followup_message) between 10 and 400 and followup_message !~ '[\n\r\t]' and followup_message = trim(followup_message)),
  add column if not exists last_followup_on date;

create table if not exists public.church_followups (
  id           uuid primary key default gen_random_uuid(),
  school_id    uuid not null references public.schools (id) on delete cascade,
  family_id    uuid not null references public.families (id) on delete cascade,
  guardian_id  uuid not null unique references public.guardians (id) on delete cascade, -- once for each parent, ever
  visited_on   date not null,
  created_at   timestamptz not null default now(),
  reply        text check (length(reply) <= 1000),
  replied_at   timestamptz,
  stopped_at   timestamptz -- they answered STOP
);
create index if not exists church_followups_family on public.church_followups (family_id);
create index if not exists church_followups_school on public.church_followups (school_id, created_at desc);

/*
 * Once each Monday, from 9 in the morning: queues the church's message to the parents of every family whose first visit
 * was in the last seven days. Nobody gets it twice. Returns how many messages were queued.
 */
create or replace function public.church_followups_due(p_now timestamptz default now(), p_school uuid default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  a record;
  g record;
  v_id uuid;
  v_sent integer := 0;
begin
  for a in
    update public.church_alert_settings x set last_followup_on = (p_now at time zone sc.timezone)::date
      from public.schools sc
     where sc.id = x.school_id and sc.kind = 'church' and (p_school is null or sc.id = p_school)
       and x.followup_enabled and x.followup_message is not null
       and extract(isodow from p_now at time zone sc.timezone) = 1
       and (p_now at time zone sc.timezone)::time >= '09:00' and (p_now at time zone sc.timezone)::time < '18:00'
       and x.last_followup_on is distinct from (p_now at time zone sc.timezone)::date
       and public.school_has_feature(sc.id, 'first_timer_followup')
    returning x.school_id as id, sc.name, x.followup_message as words, x.last_followup_on as today
  loop
    for g in
      select p.id, p.phone, p.family_id, v.first_day
        from (select c.family_id, min(s.date) as first_day
                from public.church_checkins c join public.service_sessions s on s.id = c.session_id
               where c.school_id = a.id group by c.family_id) v
        join public.families f on f.id = v.family_id and f.was_first_timer
        join public.guardians p on p.family_id = f.id and p.school_id = a.id
       where v.first_day between a.today - 7 and a.today - 1
         and not exists (select 1 from public.church_followups o where o.family_id = f.id)
    loop
      insert into public.church_followups (school_id, family_id, guardian_id, visited_on, created_at) values (a.id, g.family_id, g.id, g.first_day, p_now)
      on conflict (guardian_id) do nothing returning id into v_id;
      continue when v_id is null;
      insert into public.sms_logs (school_id, guardian_id, phone, type, message, vars, dedupe_key)
      values (a.id, g.id, g.phone, 'church_welcome', 'Thank you for worshipping with ' || a.name || '. ' || a.words || ' Reply STOP to turn these off.',
              jsonb_build_object('1', a.name, '2', a.words), 'church_welcome:' || v_id)
      on conflict (dedupe_key) do nothing;
      v_sent := v_sent + 1;
    end loop;
  end loop;
  return v_sent;
end;
$$;

/*
 * A parent wrote back within two weeks of the message. p_stop: they asked for no more. Several messages are kept
 * together. Returns the church's name, or null when there is nothing they could be answering.
 */
create or replace function public.church_followup_reply(p_phone text, p_text text, p_stop boolean, p_now timestamptz default now())
returns text language plpgsql security definer set search_path = '' as $$
declare v record;
begin
  select o.id, o.stopped_at, sc.name into v
    from public.church_followups o join public.guardians g on g.id = o.guardian_id join public.schools sc on sc.id = o.school_id
   where g.phone = p_phone and o.created_at > p_now - interval '14 days' and o.created_at <= p_now
   order by o.created_at desc limit 1;
  if not found or (v.stopped_at is not null and not p_stop) then return null; end if;
  update public.church_followups set
    stopped_at = case when p_stop then coalesce(stopped_at, p_now) else stopped_at end,
    reply = case when p_stop then reply else left(coalesce(reply || ' / ', '') || p_text, 1000) end,
    replied_at = case when p_stop then replied_at else p_now end
   where id = v.id;
  return v.name;
end;
$$;

-- ---------------------------------------------------------------------------
-- The hall screen
-- ---------------------------------------------------------------------------
create table if not exists public.church_hall_settings (
  school_id   uuid primary key references public.schools (id) on delete cascade,
  code        text not null unique check (code ~ '^[A-Za-z0-9_-]{12,40}$'), -- the secret part of the screen's link
  updated_by  uuid references public.users (id) on delete set null,
  updated_at  timestamptz not null default now()
);

-- As before, and p_hall: the code goes on the hall's screen too.
drop function if exists public.church_call_parent(uuid, uuid, text, uuid, uuid[]);
create or replace function public.church_call_parent(p_school uuid, p_checkin uuid, p_reason text, p_user uuid, p_rooms uuid[], p_hall boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v public.church_checkins;
  v_call uuid;
begin
  select * into v from public.church_checkins where id = p_checkin and school_id = p_school for update; -- two taps at once: one call
  if v.id is null or v.released_at is not null or (p_rooms is not null and (v.room_id is null or not (v.room_id = any (p_rooms)))) then
    return jsonb_build_object('result', 'gone');
  end if;
  if exists (select 1 from public.parent_calls c where c.checkin_id = v.id and c.arrived_at is null and c.failed_at is null and c.created_at > now() - interval '2 minutes') then
    return jsonb_build_object('result', 'wait');
  end if;
  insert into public.parent_calls (school_id, checkin_id, reason, called_by, shown_on_hall_screen) values (p_school, v.id, p_reason, p_user, p_hall) returning id into v_call;
  insert into public.church_audit (school_id, action, session_id, child_id, checkin_id, actor_id, details)
  values (p_school, 'call.' || p_reason, v.session_id, v.child_id, v.id, p_user, jsonb_build_object('call', v_call, 'room', v.room_id, 'hall', p_hall));
  return jsonb_build_object('result', 'ok', 'call', v_call, 'child_id', v.child_id, 'family_id', v.family_id, 'room_id', v.room_id);
end;
$$;

-- What the screen shows now: each code for five minutes, or until the parent arrives or the child is collected.
-- "left" is in seconds, so a projector computer with a wrong clock still clears on time.
create or replace function public.church_hall(p_code text, p_now timestamptz default now())
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'church', sc.name,
    'live', exists (select 1 from public.service_sessions s where s.school_id = sc.id and s.opens_at <= p_now and s.ends_at + interval '2 hours' > p_now),
    'codes', coalesce((
      select jsonb_agg(jsonb_build_object('code', t.code, 'left', t.secs) order by t.secs desc, t.code) from (
        select k.code, ceil(extract(epoch from max(c.created_at) + interval '5 minutes' - p_now))::integer as secs
          from public.parent_calls c join public.church_checkins k on k.id = c.checkin_id
         where c.school_id = sc.id and c.shown_on_hall_screen and c.arrived_at is null and k.released_at is null
           and c.created_at > p_now - interval '5 minutes' and c.created_at <= p_now + interval '1 minute'
         group by k.code) t), '[]'))
    from public.church_hall_settings h join public.schools sc on sc.id = h.school_id and sc.kind = 'church'
   where h.code = p_code and public.school_has_feature(sc.id, 'hall_screen') and public.school_has_feature(sc.id, 'church_checkin')
$$;

-- ---------------------------------------------------------------------------
-- Numbers
-- ---------------------------------------------------------------------------
-- Who served on each service day: signed in at the pickup desk during a service, or tapped their staff card that day.
create or replace function public.church_served(p_school uuid, p_from date, p_to date)
returns table (staff_id uuid, day date) language sql stable security definer set search_path = '' as $$
  select w.staff_id, s.date from public.church_worker_sessions w
    join public.service_sessions s on s.school_id = w.school_id and w.started_at between s.opens_at - interval '1 hour' and s.ends_at + interval '2 hours'
   where w.school_id = p_school and s.date between p_from and p_to
  union
  select a.holder_id, a.date from public.attendance a
   where a.school_id = p_school and a.holder_type = 'staff' and a.sign_in_at is not null and a.date between p_from and p_to
     and exists (select 1 from public.service_sessions s where s.school_id = p_school and s.date = a.date)
$$;

-- As in phase 5, with two changes: a first-timer is a family on their first visit (not one still marked on their
-- second), and the workers who served are counted.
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
    'first_timers', (select count(distinct c.family_id) from c join public.families f on f.id = c.family_id where f.was_first_timer
      and not exists (select 1 from public.church_checkins o join public.service_sessions e on e.id = o.session_id where o.family_id = f.id and e.date < p_day)),
    'registered', (select count(*) from public.families f, z where f.school_id = p_school and (f.created_at at time zone z.timezone)::date = p_day),
    'workers', (select count(distinct staff_id) from public.church_served(p_school, p_day, p_day)),
    'calls', (select count(*) from public.parent_calls p join c on c.id = p.checkin_id),
    'refused', (select count(*) from public.church_audit a, z where a.school_id = p_school and a.action like 'refused.%' and (a.at at time zone z.timezone)::date = p_day),
    'waiting', (select count(distinct w.child_id) from s cross join lateral public.church_waiting(s.id, p_now) w where s.ends_at <= p_now),
    'services', coalesce((select jsonb_agg(jsonb_build_object('name', s.name, 'children', (select count(distinct child_id) from c where c.session_id = s.id)) order by s.starts_at) from s), '[]')
  )
$$;

/*
 * The Reports page and its Excel file. Twelve weeks, Monday to Sunday; a week's figure is its fullest day, so a church
 * that meets on Saturdays reads right too.
 * Care: came on at least 3 days, then missed the last 4 finished weeks in which the church checked children in.
 */
create or replace function public.church_report(p_school uuid, p_now timestamptz default now())
returns jsonb language sql stable security definer set search_path = '' as $$
  with z as (select timezone as tz, (p_now at time zone timezone)::date as today from public.schools where id = p_school),
       w as (select (date_trunc('week', z.today)::date - 7 * n) as week from z, generate_series(0, 11) n),
       c as materialized (select k.child_id, k.family_id, k.room_id, k.session_id, s.date, s.name, s.starts_at, date_trunc('week', s.date)::date as week
                            from public.church_checkins k join public.service_sessions s on s.id = k.session_id where k.school_id = p_school),
       v as materialized (select family_id, min(date) as first_day, max(date) as last_day, max(week) as last_week, count(distinct date)::integer as days from c group by family_id),
       held as (select distinct c.week from c, z where c.week + 7 <= z.today),
       since as (select min(week) as day from w)
  select jsonb_build_object(
    'today', (select today from z),
    'weeks', (select jsonb_agg(jsonb_build_object('week', w.week, 'day', d.date, 'children', coalesce(d.n, 0)) order by w.week)
                from w left join lateral (select c.date, count(distinct c.child_id)::integer as n from c where c.week = w.week group by c.date order by 2 desc, 1 desc limit 1) d on true),
    'months', (select jsonb_agg(jsonb_build_object('month', m.month, 'families', (select count(*) from public.families f where f.school_id = p_school and date_trunc('month', f.created_at at time zone z.tz) = m.month)) order by m.month)
                 from z, lateral (select (date_trunc('month', z.today) - make_interval(months => n))::date as month from generate_series(0, 5) n) m),
    'services', coalesce((select jsonb_agg(jsonb_build_object('date', x.date, 'name', x.name, 'children', x.children, 'families', x.families, 'first_timers', x.firsts) order by x.starts_at)
                  from (select c.session_id, c.date, c.name, c.starts_at, count(distinct c.child_id) as children, count(distinct c.family_id) as families,
                               count(distinct c.family_id) filter (where f.was_first_timer and v.first_day = c.date) as firsts
                          from c join public.families f on f.id = c.family_id join v on v.family_id = c.family_id, since where c.week >= since.day
                         group by 1, 2, 3, 4) x), '[]'),
    'rooms', coalesce((select jsonb_agg(jsonb_build_object('date', x.date, 'service', x.name, 'room', x.room, 'children', x.children) order by x.starts_at, x.youngest nulls last, x.room)
                  from (select c.session_id, c.date, c.name, c.starts_at, r.name as room, r.min_age_months as youngest, count(distinct c.child_id) as children
                          from c left join public.rooms r on r.id = c.room_id, since where c.week >= since.day group by 1, 2, 3, 4, 5, 6) x), '[]'),
    'first_timers', coalesce((select jsonb_agg(jsonb_build_object('family_id', f.id, 'family', f.family_name, 'marked', f.first_timer, 'first_day', v.first_day, 'last_day', v.last_day, 'days', v.days,
                                'parents', (select coalesce(jsonb_agg(jsonb_build_object('name', g.name, 'phone', g.phone,
                                              'sent', o.created_at, 'status', (select m.status from public.sms_logs m where m.dedupe_key = 'church_welcome:' || o.id), 'reply', o.reply, 'stopped', o.stopped_at is not null) order by g.created_at), '[]')
                                              from public.guardians g left join public.church_followups o on o.guardian_id = g.id where g.family_id = f.id)) order by v.first_day desc, f.family_name)
                  from public.families f join v on v.family_id = f.id, since where f.school_id = p_school and f.was_first_timer and v.first_day >= since.day), '[]'),
    'care', coalesce((select jsonb_agg(jsonb_build_object('family_id', f.id, 'family', f.family_name, 'last_day', v.last_day, 'days', v.days,
                        'missed', (select count(*) from held where held.week > v.last_week),
                        'parents', (select coalesce(jsonb_agg(jsonb_build_object('name', g.name, 'phone', g.phone) order by g.created_at), '[]') from public.guardians g where g.family_id = f.id)) order by v.last_day desc, f.family_name)
                  from public.families f join v on v.family_id = f.id
                 where f.school_id = p_school and v.days >= 3 and (select count(*) from held where held.week > v.last_week) >= 4
                   and exists (select 1 from public.students k where k.family_id = f.id and k.status = 'active')), '[]'),
    'served', coalesce((select jsonb_agg(jsonb_build_object('staff_id', x.staff_id, 'name', p.name, 'day', x.day) order by p.name, x.day)
                  from z, since, lateral public.church_served(p_school, since.day, z.today) x join public.staff p on p.id = x.staff_id), '[]')
  )
$$;

revoke execute on function public.church_visit_days(uuid), public.keep_first_timer(), public.church_now_regular(),
  public.church_followups_due(timestamptz, uuid), public.church_followup_reply(text, text, boolean, timestamptz),
  public.church_call_parent(uuid, uuid, text, uuid, uuid[], boolean), public.church_hall(text, timestamptz),
  public.church_served(uuid, date, date), public.church_summary(uuid, date, timestamptz), public.church_report(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.church_visit_days(uuid),
  public.church_followups_due(timestamptz, uuid), public.church_followup_reply(text, text, boolean, timestamptz),
  public.church_call_parent(uuid, uuid, text, uuid, uuid[], boolean), public.church_hall(text, timestamptz),
  public.church_served(uuid, date, date), public.church_summary(uuid, date, timestamptz), public.church_report(uuid, timestamptz) to service_role;

-- ---------------------------------------------------------------------------
-- Access: a church admin reads their own church; only the server writes
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['church_followups', 'church_hall_settings'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('drop policy if exists %I on public.%I', t || '_read', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_school_admin(school_id))', t || '_read', t);
    execute format('drop policy if exists mfa_required on public.%I', t);
    execute format('create policy mfa_required on public.%I as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok())', t);
  end loop;
end $$;
