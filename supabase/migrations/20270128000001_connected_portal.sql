-- School OS step 8, the connected portal (module connected_portal; feature "portal_link").
-- For schools that already have their own website and parent portal (e.g. New World Emerald): TapIn sends what
-- happens at the gate to that portal, so its parents see it there.
--  * Arrivals: unchanged. Each student sign-in still goes to <portal>/api/kiosk/tap as before (queued by the server).
--  * New: departures (a student signs out at the gate), absences (no sign-in by the school's absence cut-off, not
--    excused) and pickups (a child handed over at safe pickup) go to <portal>/api/kiosk/event. The database queues
--    them itself, whichever kiosk or screen caused them; a queueing problem never stops a tap or a pickup.
--  * The school chooses which of the four go (portal_links.events). Default: arrivals only, as today.
--  * Every request is also signed (Standard Webhooks: webhook-id, webhook-timestamp, webhook-signature) with a secret
--    made for each link, so the portal can prove a request came from TapIn. The secret is server-only, like the key.
--  * Each event has its own id; a retry never marks a child twice. No names or phone numbers are sent: the child is
--    named by card number or admission number, and a pickup says only how and by whom (e.g. "mother").
-- Changes to existing tables (approved): portal_links gets events and signing_secret; portal_deliveries gets event and
-- event_key, and tap_event_id becomes optional (arrivals still always have one). Existing rows stay valid.
-- The module is switched on for every school that already has a link, so nothing that works today stops.

-- ---------------------------------------------------------------------------
-- The module and its feature
-- ---------------------------------------------------------------------------
insert into public.modules (key, name, description, package, addon_in, built, sort) values
  ('connected_portal', 'Connected portal', 'For schools with their own portal: arrivals, departures, absences and pickups go to it.',
   'standard', '{basic}', true, 178)
on conflict (key) do nothing;
insert into public.features (key, name, description, package, status, sort, kinds, module) values
  ('portal_link', 'School portal link', 'Sends arrivals, departures, absences and pickups to the school''s own portal.',
   'standard', 'live', 178, '{school}', 'connected_portal')
on conflict (key) do nothing;

insert into public.school_modules (school_id, module, enabled)
select l.school_id, 'connected_portal', true
from public.portal_links l join public.schools s on s.id = l.school_id and s.kind = 'school'
on conflict (school_id, module) do nothing;

-- ---------------------------------------------------------------------------
-- Changes to the two existing tables
-- ---------------------------------------------------------------------------
alter table public.portal_links
  add column if not exists events text[] not null default '{arrival}',
  add column if not exists signing_secret text not null default ('whsec_' || encode(extensions.gen_random_bytes(32), 'base64'));
alter table public.portal_links drop constraint if exists portal_links_events_check;
alter table public.portal_links add constraint portal_links_events_check
  check (events <@ array['arrival', 'departure', 'absent', 'pickup']::text[]);
alter table public.portal_links drop constraint if exists portal_links_signing_secret_check;
alter table public.portal_links add constraint portal_links_signing_secret_check
  check (signing_secret ~ '^whsec_[A-Za-z0-9+/]{40,}={0,2}$');
-- The browser may read which events are on; never the key or the secret.
grant select (events) on public.portal_links to authenticated;

alter table public.portal_deliveries
  add column if not exists event text not null default 'arrival',
  add column if not exists event_key text;
alter table public.portal_deliveries alter column tap_event_id drop not null;
alter table public.portal_deliveries drop constraint if exists portal_deliveries_event_check;
alter table public.portal_deliveries add constraint portal_deliveries_event_check
  check (event in ('arrival', 'departure', 'absent', 'pickup'));
alter table public.portal_deliveries drop constraint if exists portal_deliveries_ref_check;
alter table public.portal_deliveries add constraint portal_deliveries_ref_check
  check ((event = 'arrival' and tap_event_id is not null) or (event <> 'arrival' and event_key is not null));
alter table public.portal_deliveries drop constraint if exists portal_deliveries_event_key_check;
alter table public.portal_deliveries add constraint portal_deliveries_event_key_check
  check (event_key is null or event_key ~ '^[a-z]+:[A-Za-z0-9:-]{1,100}$');
create unique index if not exists portal_deliveries_event_key on public.portal_deliveries (school_id, event_key) where event_key is not null;
create index if not exists portal_deliveries_student on public.portal_deliveries (student_id);

-- ---------------------------------------------------------------------------
-- Queueing (server-only functions)
-- ---------------------------------------------------------------------------
-- How the portal knows the child: their admission number, or a card number (the tapped card when it's theirs,
-- otherwise their newest active card). Null when the school's choice can't name them.
create or replace function public.portal_child_ref(p_school uuid, p_student uuid, p_match text, p_uid text default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v text;
begin
  if p_match = 'admission' then
    select nullif(trim(admission_no), '') into v from public.students where id = p_student and school_id = p_school;
    return case when v is null then null else jsonb_build_object('studentId', v) end;
  end if;
  if p_uid is not null and exists (select 1 from public.cards c where c.school_id = p_school and c.uid = p_uid
                                   and c.holder_type = 'student' and c.holder_id = p_student) then
    return jsonb_build_object('cardId', p_uid);
  end if;
  select c.uid into v from public.cards c
  where c.school_id = p_school and c.holder_type = 'student' and c.holder_id = p_student and c.status = 'active'
  order by c.created_at desc limit 1;
  return case when v is null then null else jsonb_build_object('cardId', v) end;
end;
$$;

-- Queues one event for the school's portal, if the school sends that kind. Returns true when queued.
create or replace function public.queue_portal_event(p_school uuid, p_student uuid, p_event text, p_key text,
  p_at timestamptz, p_uid text default null, p_details jsonb default '{}'::jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  l record;
  v_ref jsonb;
  v_n integer;
begin
  select match_by, enabled, events into l from public.portal_links where school_id = p_school;
  if not found then return false; end if;
  if not l.enabled or not (p_event = any (l.events)) then return false; end if;
  if not public.school_has_feature(p_school, 'portal_link') then return false; end if;
  v_ref := public.portal_child_ref(p_school, p_student, l.match_by, p_uid);
  if v_ref is null then return false; end if;
  insert into public.portal_deliveries (school_id, student_id, event, event_key, payload, next_at)
  values (p_school, p_student, p_event, p_event || ':' || p_key,
          v_ref || jsonb_build_object(
            'event', p_event,
            'eventId', 'tapin-' || p_event || '-' || replace(p_key, ':', '-'),
            'at', to_char(p_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            'details', coalesce(p_details, '{}'::jsonb)),
          now())
  on conflict (school_id, event_key) where event_key is not null do nothing;
  get diagnostics v_n = row_count;
  return v_n > 0;
end;
$$;

-- A student signs out at the gate → departure.
create or replace function public.portal_on_tap() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.holder_type = 'student' and new.result = 'signed_out' and new.holder_id is not null then
    begin
      perform public.queue_portal_event(new.school_id, new.holder_id, 'departure', new.id::text, new.tapped_at, new.uid, '{}'::jsonb);
    exception when others then
      raise warning 'portal departure not queued: %', sqlstate; -- never stop the tap
    end;
  end if;
  return null;
end;
$$;

-- A child handed over at safe pickup → pickup (how, and the collector's relationship: no names or numbers).
create or replace function public.portal_on_pickup() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_rel text;
begin
  if new.kind = 'picked_up' and new.student_id is not null then
    begin
      if new.person_id is not null then
        select nullif(trim(relationship), '') into v_rel from public.pickup_people where id = new.person_id;
      end if;
      perform public.queue_portal_event(new.school_id, new.student_id, 'pickup', new.id::text, new.at, null,
        jsonb_strip_nulls(jsonb_build_object(
          'method', case when new.code_id is not null then 'one_day_code' else 'approved_person' end,
          'relationship', left(v_rel, 40))));
    exception when others then
      raise warning 'portal pickup not queued: %', sqlstate; -- never stop the pickup
    end;
  end if;
  return null;
end;
$$;

drop trigger if exists tap_events_portal on public.tap_events;
create trigger tap_events_portal after insert on public.tap_events for each row execute function public.portal_on_tap();
drop trigger if exists pickup_events_portal on public.pickup_events;
create trigger pickup_events_portal after insert on public.pickup_events for each row execute function public.portal_on_pickup();

-- Absences, with the same rules as the absence alerts: after the school's cut-off and before closing, on a school
-- day, an active student added before today, no sign-in today and not excused. Run every 2 minutes; once per day each.
create or replace function public.queue_portal_absences(p_now timestamptz default now(), p_school uuid default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  s record;
  st record;
  v_local timestamp;
  v_date date;
  v_count integer := 0;
begin
  for s in
    select sc.id, sc.timezone, sc.absence_cutoff_time, sc.closing_time
    from public.portal_links l join public.schools sc on sc.id = l.school_id
    where l.enabled and 'absent' = any (l.events) and sc.kind = 'school' and (p_school is null or sc.id = p_school)
  loop
    continue when not public.school_has_feature(s.id, 'portal_link');
    v_local := p_now at time zone s.timezone;
    v_date := v_local::date;
    continue when s.absence_cutoff_time is null or v_local::time < s.absence_cutoff_time
               or (s.closing_time is not null and v_local::time >= s.closing_time);
    continue when not public.is_school_day(s.id, v_date);
    for st in
      select x.id from public.students x
      where x.school_id = s.id and x.status = 'active'
        and (x.created_at at time zone s.timezone)::date < v_date
        and not exists (select 1 from public.attendance a where a.holder_type = 'student' and a.holder_id = x.id and a.date = v_date)
        and not exists (select 1 from public.excusals e where e.student_id = x.id and e.date = v_date)
        and not exists (select 1 from public.portal_deliveries d where d.school_id = s.id and d.event_key = 'absent:' || x.id || ':' || v_date)
    loop
      if public.queue_portal_event(s.id, st.id, 'absent', st.id || ':' || v_date, p_now, null,
                                   jsonb_build_object('date', to_char(v_date, 'YYYY-MM-DD'))) then
        v_count := v_count + 1;
      end if;
    end loop;
  end loop;
  return v_count;
end;
$$;

revoke execute on function public.portal_child_ref(uuid, uuid, text, text) from public, anon, authenticated;
revoke execute on function public.queue_portal_event(uuid, uuid, text, text, timestamptz, text, jsonb) from public, anon, authenticated;
revoke execute on function public.queue_portal_absences(timestamptz, uuid) from public, anon, authenticated;
revoke execute on function public.portal_on_tap() from public, anon, authenticated;
revoke execute on function public.portal_on_pickup() from public, anon, authenticated;
grant execute on function public.queue_portal_event(uuid, uuid, text, text, timestamptz, text, jsonb) to service_role;
grant execute on function public.queue_portal_absences(timestamptz, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- For signed-in people the database also refuses a school without the module.
-- ---------------------------------------------------------------------------
do $$
declare
  t text;
  v_check text := 'school_id in (select public.schools_with(variadic array[''portal_link''])) or (select public.is_super_admin())';
begin
  foreach t in array array['portal_links', 'portal_deliveries'] loop
    execute format('drop policy if exists module_on on public.%I', t);
    execute format('create policy module_on on public.%I as restrictive for all to authenticated using (%s) with check (%s)', t, v_check, v_check);
  end loop;
end $$;
