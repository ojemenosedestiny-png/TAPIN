-- TapIn for Churches: a first-timer's pass for one service day, and a lock on the schools table.
--  * A first-time parent shows a QR code on their own phone instead of a family card. It uses Safe pickup's QR pass
--    (pickup_people.qr_token_hash), with an end: noon on the day after the service, so a vigil's pickup still works.
--  * The check-in desk sends either a card number or a pass's hash in p_uid. They can't be confused: 8 to 20 capital
--    letters and digits, or 64 small ones.
--  * A school's own admin login may change only its settings, never its package, prices, billing details or name.

-- ---------------------------------------------------------------------------
-- Passes
-- ---------------------------------------------------------------------------
alter table public.pickup_people add column if not exists qr_until timestamptz; -- null = until it is replaced
-- The phone that filled in the form opens /pass/<this>, which starts to work once the church approves the family.
-- Kept only while the form waits: the row is deleted on approval, and then only the pass's hash is stored.
alter table public.family_signups add column if not exists pass_token text unique check (pass_token ~ '^[A-Za-z0-9_-]{30,64}$');

-- When a pass made now should end: noon on the day after the next service that hasn't finished.
create or replace function public.church_pass_until(p_school uuid, p_now timestamptz default now())
returns timestamptz language sql stable security definer set search_path = '' as $$
  with s as (select id, timezone, (p_now at time zone timezone)::date as today from public.schools where id = p_school),
       d as (select s.*, s.today + n as day from s cross join generate_series(-1, 7) n)
  select (coalesce(min(x.day), max(x.today)) + 1 + time '12:00') at time zone max(x.timezone)
    from (
      select d.day, d.today, d.timezone
        from d join public.services v on v.school_id = d.id and v.active and (v.on_date = d.day or v.weekday = extract(isodow from d.day))
        cross join lateral public.service_times(v.id, d.day) t
       where t.ends_at > p_now
      union all
      select null, s.today, s.timezone from s
    ) x
$$;

-- Gives a parent a pass. A new one cancels the old one. Null when the parent isn't this church's.
create or replace function public.church_issue_pass(p_school uuid, p_guardian uuid, p_hash text, p_actor uuid, p_now timestamptz default now())
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare
  v_person uuid;
  v_until timestamptz;
begin
  if p_hash !~ '^[0-9a-f]{64}$' then raise exception 'not a pass'; end if;
  if not exists (select 1 from public.schools where id = p_school and kind = 'church') then return null; end if;
  v_until := public.church_pass_until(p_school, p_now);
  update public.pickup_people set qr_token_hash = p_hash, qr_issued_at = p_now, qr_until = v_until, updated_at = p_now
   where school_id = p_school and guardian_id = p_guardian and status = 'active' returning id into v_person;
  if v_person is null then return null; end if;
  insert into public.church_audit (school_id, action, person_id, actor_id, details) values (p_school, 'pass.issued', v_person, p_actor, jsonb_build_object('until', v_until));
  return v_until;
end;
$$;

revoke execute on function public.church_pass_until(uuid, timestamptz), public.church_issue_pass(uuid, uuid, text, uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.church_pass_until(uuid, timestamptz), public.church_issue_pass(uuid, uuid, text, uuid, timestamptz) to service_role;

-- As before, and a pass works like a card until it ends. One already printed for (no internet) is always kept.
create or replace function public.church_check_in(p_school uuid, p_device uuid, p_service uuid, p_date date, p_uid text,
                                                  p_at timestamptz, p_printed boolean, p_items jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_person public.pickup_people;
  v_session public.service_sessions;
  v_desk smallint;
  t record;
  i record;
  v_child record;
  v_row public.church_checkins;
  v_code text;
  v_owner uuid;
  v_room uuid;
  v_state text;
  v_out jsonb := '[]';
  v_pass boolean;
begin
  if not exists (select 1 from public.schools where id = p_school and kind = 'church') then return jsonb_build_object('result', 'not_a_church'); end if;
  select * into v_person from public.pickup_people where school_id = p_school and (card_uid = p_uid or qr_token_hash = p_uid);
  v_pass := coalesce(v_person.qr_token_hash = p_uid, false);
  if not p_printed and (v_person.id is null or v_person.status <> 'active' or (v_person.card_blocked and not v_pass)) then
    return jsonb_build_object('result', case when v_person.id is null then 'unknown' else 'blocked' end);
  end if;
  if not p_printed and v_pass and v_person.qr_until <= p_at then return jsonb_build_object('result', 'ended'); end if;

  select * into v_session from public.service_sessions where school_id = p_school and service_id = p_service and date = p_date for update;
  if v_session.id is null then
    -- The 5-minute job hasn't opened it yet, or the tablet was offline the whole time.
    select st.*, v.name, v.active into t from public.services v cross join lateral public.service_times(v.id, p_date) st
     where v.id = p_service and v.school_id = p_school;
    if not found or p_at < t.opens_at or p_at >= t.ends_at or (not t.active and not p_printed) then return jsonb_build_object('result', 'closed'); end if;
    insert into public.service_sessions (school_id, service_id, name, date, opens_at, starts_at, ends_at)
    values (p_school, p_service, t.name, p_date, t.opens_at, t.starts_at, t.ends_at) on conflict (service_id, date) do nothing;
    select * into v_session from public.service_sessions where service_id = p_service and date = p_date for update;
  end if;
  if not p_printed and (v_session.status <> 'open' or p_at >= v_session.ends_at) then return jsonb_build_object('result', 'closed'); end if;
  select desk_no into v_desk from public.devices where id = p_device;

  for i in select (x ->> 'child_id')::uuid as child_id, x ->> 'client_id' as client_id, upper(x ->> 'code') as code from jsonb_array_elements(p_items) x loop
    select s.id, s.family_id, s.date_of_birth into v_child from public.students s
     where s.id = i.child_id and s.school_id = p_school and s.status = 'active' and s.family_id is not null
       and (p_printed or exists (select 1 from public.pickup_people_students l where l.person_id = v_person.id and l.student_id = s.id));
    if not found then
      v_out := v_out || jsonb_build_object('child_id', i.child_id, 'client_id', i.client_id, 'state', 'not_linked');
      continue;
    end if;
    if i.code !~ '^[A-HJKMNP-Z][0-9][0-9A-HJKMNP-Z]$' then i.code := null; end if;
    select family_id into v_owner from public.church_family_codes where session_id = v_session.id and code = i.code;

    -- Already here: the same request again, or the other parent brought them in first.
    select * into v_row from public.church_checkins where client_id = i.client_id and school_id = p_school;
    if v_row.id is null then
      select * into v_row from public.church_checkins where session_id = v_session.id and child_id = v_child.id and released_at is null;
    end if;
    if v_row.id is not null then
      v_state := 'already';
      -- The band on the child's wrist is what the worker will read: take its code, if no other family has it.
      if p_printed and i.code is not null and i.code <> v_row.code and v_row.session_id = v_session.id and (v_owner is null or v_owner = v_child.family_id) then
        insert into public.church_family_codes (session_id, code, family_id, school_id) values (v_session.id, i.code, v_child.family_id, p_school) on conflict do nothing;
        update public.church_checkins set code = i.code where id = v_row.id returning * into v_row;
        insert into public.church_audit (school_id, action, session_id, child_id, checkin_id, person_id, device_id, details, at)
        values (p_school, 'checkin.recoded', v_session.id, v_child.id, v_row.id, v_person.id, p_device, jsonb_build_object('code', i.code), p_at);
        v_state := 'recoded';
      end if;
      v_out := v_out || jsonb_build_object('child_id', v_child.id, 'client_id', i.client_id, 'state', v_state, 'checkin_id', v_row.id, 'code', v_row.code, 'room_id', v_row.room_id, 'family_id', v_row.family_id);
      continue;
    end if;

    v_state := 'new';
    v_code := null;
    if p_printed and i.code is not null and (v_owner is null or v_owner = v_child.family_id) then
      v_code := i.code;
    elsif not p_printed then
      select code into v_code from public.church_family_codes where session_id = v_session.id and family_id = v_child.family_id order by created_at desc limit 1;
      if v_code is null and v_owner is null then v_code := i.code; end if;
    end if;
    if v_code is null then
      v_code := public.church_free_code(v_session.id, v_desk);
      if v_code is null then raise exception 'no codes left'; end if;
      if p_printed then v_state := 'code_changed'; end if; -- the desk must be told: the band says something else
    end if;
    insert into public.church_family_codes (session_id, code, family_id, school_id) values (v_session.id, v_code, v_child.family_id, p_school) on conflict do nothing;
    v_room := public.church_room_for(p_school, v_child.date_of_birth, p_date);
    insert into public.church_checkins (school_id, session_id, child_id, family_id, room_id, code, method, brought_by, checked_in_at, device_id, offline, client_id)
    values (p_school, v_session.id, v_child.id, v_child.family_id, v_room, v_code, case when v_pass then 'qr' else 'card' end, v_person.id, p_at, p_device, p_printed, i.client_id)
    returning * into v_row;
    insert into public.church_audit (school_id, action, session_id, child_id, checkin_id, person_id, device_id, details, at)
    values (p_school, case when v_pass then 'checkin.qr' else 'checkin.card' end, v_session.id, v_child.id, v_row.id, v_person.id, p_device,
            jsonb_build_object('code', v_code, 'room_id', v_room, 'offline', p_printed) || case when v_state = 'code_changed' then jsonb_build_object('printed', i.code) else '{}' end, p_at);
    if v_state = 'code_changed' then
      insert into public.notifications (school_id, kind, message, dedupe_key)
      values (p_school, 'church_code', 'A wristband says ' || coalesce(i.code, 'no code') || ' but the code is now ' || v_code || '. Write the new code on it.', 'church_code:' || v_row.id)
      on conflict (dedupe_key) do nothing;
    end if;
    v_out := v_out || jsonb_build_object('child_id', v_child.id, 'client_id', i.client_id, 'state', v_state, 'checkin_id', v_row.id, 'code', v_code, 'room_id', v_room, 'family_id', v_child.family_id);
  end loop;
  return jsonb_build_object('result', 'ok', 'session_id', v_session.id, 'service', v_session.name, 'ends_at', v_session.ends_at, 'children', v_out);
end;
$$;

-- As before, and a child can be released offline on a pass saved on the tablet.
create or replace function public.church_release(p_school uuid, p_device uuid, p_worker uuid, p_pickup uuid, p_uid text,
                                                 p_at timestamptz, p_offline boolean, p_items jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_staff uuid;
  v_since date;
  v_pick public.church_pickups;
  v_person public.pickup_people;
  v_used timestamptz;
  v_allowed uuid[];
  v_method text;
  v_flag boolean := false;
  i record;
  v_row public.church_checkins;
  v_out jsonb := '[]';
begin
  if p_offline then
    -- A tablet's clock can be wrong: a release is never before its worker signed in, nor in the future.
    select staff_id, least(greatest(p_at, started_at), now()) into v_staff, p_at from public.church_worker_sessions
     where id = p_worker and school_id = p_school and device_id = p_device and started_at > now() - interval '3 days';
  else
    v_staff := public.church_worker(p_school, p_device, p_worker);
  end if;
  if v_staff is null then return jsonb_build_object('result', 'signed_out'); end if;
  select (p_at at time zone timezone)::date - 1 into v_since from public.schools where id = p_school and kind = 'church';
  if v_since is null then return jsonb_build_object('result', 'signed_out'); end if;

  if p_pickup is not null then
    select * into v_pick from public.church_pickups where id = p_pickup and school_id = p_school and device_id = p_device and verified_at is not null for update;
    if v_pick.id is null or (not p_offline and v_pick.expires_at <= now()) then return jsonb_build_object('result', 'expired'); end if;
    v_allowed := v_pick.children;
    v_method := v_pick.method;
    select * into v_person from public.pickup_people where id = v_pick.person_id;
    if v_pick.code_id is not null then
      select used_at into v_used from public.pickup_codes where id = v_pick.code_id for update;
      v_flag := v_used is not null and v_pick.done_at is null;
    else
      v_flag := v_person.id is null or v_person.status <> 'active' or (v_method = 'card' and v_person.card_blocked);
    end if;
    if v_flag and not p_offline then return jsonb_build_object('result', 'refused'); end if;
  elsif p_offline and p_uid is not null then
    select * into v_person from public.pickup_people where school_id = p_school and (card_uid = p_uid or qr_token_hash = p_uid);
    select coalesce(array_agg(student_id), '{}') into v_allowed from public.pickup_people_students where person_id = v_person.id;
    v_method := case when v_person.qr_token_hash = p_uid then 'qr' else 'card' end;
    v_flag := v_person.id is null or v_person.status <> 'active' or (v_method = 'card' and v_person.card_blocked)
      or (v_method = 'qr' and coalesce(v_person.qr_until <= p_at, false));
  else
    return jsonb_build_object('result', 'expired');
  end if;

  -- In a fixed order, so two tablets releasing the same family wait for each other instead of failing.
  for i in select distinct on (1) (x ->> 'child_id')::uuid as child_id, upper(x ->> 'code') as code from jsonb_array_elements(p_items) x order by 1 loop
    select c.* into v_row from public.church_checkins c join public.service_sessions s on s.id = c.session_id
     where c.school_id = p_school and c.child_id = i.child_id and c.released_at is null and s.date >= v_since
     order by c.checked_in_at desc limit 1 for update of c;
    if v_row.id is null then
      -- The same release sent twice, or another worker was first.
      v_out := v_out || jsonb_build_object('child_id', i.child_id, 'state', case when exists (
        select 1 from public.church_checkins c where c.school_id = p_school and c.child_id = i.child_id
           and (c.released_pickup = p_pickup or (c.released_device = p_device and c.released_at = p_at))) then 'again' else 'gone' end);
      continue;
    end if;
    if not (i.child_id = any (v_allowed)) then
      if not p_offline then
        v_out := v_out || jsonb_build_object('child_id', i.child_id, 'state', 'not_linked');
        continue;
      end if;
      v_flag := true;
    end if;
    if i.code is distinct from v_row.code then
      if not p_offline then
        v_out := v_out || jsonb_build_object('child_id', i.child_id, 'state', 'wrong_code');
        continue;
      end if;
      v_flag := true;
    end if;
    update public.church_checkins
       set released_at = greatest(p_at, checked_in_at), released_to = v_person.id, released_by_staff = v_staff,
           released_pickup = v_pick.id, released_method = v_method, released_device = p_device
     where id = v_row.id;
    -- Still down as in from the service before: the child has left that one too.
    update public.church_checkins c
       set released_at = greatest(p_at, c.checked_in_at), released_to = v_person.id, released_by_staff = v_staff,
           released_pickup = v_pick.id, released_method = v_method, released_device = p_device
      from public.service_sessions s
     where s.id = c.session_id and s.date >= v_since and c.school_id = p_school and c.child_id = i.child_id and c.released_at is null;
    insert into public.church_audit (school_id, action, session_id, child_id, checkin_id, person_id, actor_id, device_id, details, at)
    values (p_school, 'release.' || v_method, v_row.session_id, i.child_id, v_row.id, v_person.id, v_staff, p_device,
            jsonb_build_object('code', i.code, 'offline', p_offline, 'pickup', v_pick.id) || case when v_flag then '{"check": true}' else '{}' end::jsonb, p_at);
    v_out := v_out || jsonb_build_object('child_id', i.child_id, 'state', 'released', 'checkin_id', v_row.id, 'family_id', v_row.family_id);
  end loop;

  if v_flag and v_out @> '[{"state": "released"}]' then
    insert into public.notifications (school_id, kind, message, dedupe_key)
    values (p_school, 'pickup_denied', 'While a tablet had no internet, a child was released on a card or code that did not check out afterwards. Ask the worker who released them.',
            'church-offline-release:' || coalesce(p_pickup, p_worker) || ':' || extract(epoch from p_at)::bigint)
    on conflict (dedupe_key) do nothing;
  end if;
  if v_pick.id is not null and v_out @> '[{"state": "released"}]' then
    update public.church_pickups set done_at = coalesce(done_at, now()) where id = v_pick.id;
    -- A one-day code is spent once none of its children is left in a room.
    update public.pickup_codes set used_at = now()
     where id = v_pick.code_id and used_at is null
       and not exists (select 1 from public.church_checkins c join public.service_sessions s on s.id = c.session_id
                        where c.child_id = any (v_allowed) and c.school_id = p_school and c.released_at is null and s.date >= v_since);
  end if;
  return jsonb_build_object('result', 'ok', 'person_id', v_person.id, 'code_id', v_pick.code_id, 'children', v_out);
end;
$$;

-- ---------------------------------------------------------------------------
-- The schools table: what a school's own login may change (Settings). Anything else, now or added later, is TapIn's,
-- and goes through the server.
-- ---------------------------------------------------------------------------
revoke update on public.schools from authenticated;
grant update (resumption_time, absence_cutoff_time, closing_time, timezone, sms_sender_name, logo_url, retention_months,
              handover_enabled, late_pickup_minutes,
              staff_pin_required, staff_photo, staff_alerts, staff_from, staff_until) on public.schools to authenticated;
