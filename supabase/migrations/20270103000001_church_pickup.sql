-- TapIn for Churches, phase 3: pickup.
--  * church_workers: the staff who may release children (ticked on the Staff page).
--  * church_worker_sessions: a worker signed in on one tablet with their staff card and PIN.
--  * church_pickups: one proven collector (card, WhatsApp code, QR pass or one-day code) and the children they may take.
--  * church_release: the only way a child is released. Checks the worker, the collector and the wristband code again.

create table if not exists public.church_workers (
  staff_id    uuid primary key references public.staff (id) on delete cascade,
  school_id   uuid not null references public.schools (id) on delete cascade,
  added_by    uuid references public.users (id) on delete set null,
  created_at  timestamptz not null default now()
);
create index if not exists church_workers_school on public.church_workers (school_id);

create table if not exists public.church_worker_sessions (
  id            uuid primary key default gen_random_uuid(),
  school_id     uuid not null references public.schools (id) on delete cascade,
  device_id     uuid not null references public.devices (id) on delete cascade,
  staff_id      uuid not null references public.staff (id) on delete cascade,
  started_at    timestamptz not null default now(),
  last_used_at  timestamptz not null default now(),
  ended_at      timestamptz
);
create index if not exists church_worker_sessions_device on public.church_worker_sessions (device_id) where ended_at is null;
create index if not exists church_worker_sessions_school on public.church_worker_sessions (school_id, started_at desc);
create index if not exists church_worker_sessions_staff on public.church_worker_sessions (staff_id);

create table if not exists public.church_pickups (
  id              uuid primary key default gen_random_uuid(),
  school_id       uuid not null references public.schools (id) on delete cascade,
  device_id       uuid not null references public.devices (id) on delete cascade,
  worker_session  uuid not null references public.church_worker_sessions (id) on delete cascade,
  method          text not null check (method in ('card', 'otp', 'qr', 'code')),
  person_id       uuid references public.pickup_people (id) on delete cascade,
  code_id         uuid references public.pickup_codes (id) on delete cascade,
  children        uuid[] not null check (cardinality(children) between 1 and 60),
  otp_hash        text,
  otp_tries       smallint not null default 0,
  verified_at     timestamptz,                -- null until the WhatsApp code is right
  expires_at      timestamptz not null,
  done_at         timestamptz,
  created_at      timestamptz not null default now(),
  check ((method = 'code') = (code_id is not null)),
  check (method = 'code' or person_id is not null),
  check (method = 'otp' or verified_at is not null)
);
create index if not exists church_pickups_school on public.church_pickups (school_id, created_at desc);
create index if not exists church_pickups_session on public.church_pickups (worker_session);
create index if not exists church_pickups_person on public.church_pickups (person_id);
create index if not exists church_pickups_code on public.church_pickups (code_id);

alter table public.church_checkins
  add column if not exists released_by_staff uuid references public.staff (id) on delete set null,
  add column if not exists released_pickup   uuid references public.church_pickups (id) on delete set null,
  add column if not exists released_method   text check (released_method in ('card', 'otp', 'qr', 'code')),
  add column if not exists released_device   uuid references public.devices (id) on delete set null;
create index if not exists church_checkins_released_pickup on public.church_checkins (released_pickup) where released_pickup is not null;

-- ---------------------------------------------------------------------------
-- The signed-in worker
-- ---------------------------------------------------------------------------
-- The worker signed in on this tablet, or null: ended, 20 minutes without use, 6 hours in all, or no longer allowed.
create or replace function public.church_worker(p_school uuid, p_device uuid, p_session uuid)
returns uuid language sql volatile security definer set search_path = '' as $$
  update public.church_worker_sessions w set last_used_at = now()
   where w.id = p_session and w.school_id = p_school and w.device_id = p_device and w.ended_at is null
     and w.last_used_at > now() - interval '20 minutes' and w.started_at > now() - interval '6 hours'
     and exists (select 1 from public.church_workers c join public.staff s on s.id = c.staff_id
                  where c.staff_id = w.staff_id and c.school_id = p_school and s.school_id = p_school and s.status = 'active')
  returning w.staff_id
$$;

-- The code sent to the parent's WhatsApp. Five tries, then a new one is needed.
create or replace function public.church_pickup_verify(p_school uuid, p_device uuid, p_pickup uuid, p_hash text)
returns text language plpgsql security definer set search_path = '' as $$
declare v public.church_pickups;
begin
  select * into v from public.church_pickups where id = p_pickup and school_id = p_school and device_id = p_device and method = 'otp' for update;
  if v.id is null or v.verified_at is not null or v.otp_hash is null or v.expires_at <= now() or v.otp_tries >= 5 then return 'expired'; end if;
  if v.otp_hash = p_hash then
    update public.church_pickups set verified_at = now(), otp_hash = null, expires_at = now() + interval '5 minutes' where id = v.id;
    return 'ok';
  end if;
  update public.church_pickups set otp_tries = otp_tries + 1 where id = v.id;
  return case when v.otp_tries + 1 >= 5 then 'expired' else 'wrong' end;
end;
$$;

-- ---------------------------------------------------------------------------
-- Releasing
-- ---------------------------------------------------------------------------
/*
 * Releases children to a proven collector. p_items: [{child_id, code}], code being the one the worker checked on the
 * wristband. Online, everything is checked again here and a child who fails is not released. Offline (p_offline) the
 * child has already gone with someone whose card was on the tablet, so it is always recorded, and the church is told if
 * the card had since been blocked or the code was another one. Sending the same release again changes nothing.
 */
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
    select * into v_person from public.pickup_people where school_id = p_school and card_uid = p_uid;
    select coalesce(array_agg(student_id), '{}') into v_allowed from public.pickup_people_students where person_id = v_person.id;
    v_method := 'card';
    v_flag := v_person.id is null or v_person.status <> 'active' or v_person.card_blocked;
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

revoke execute on function public.church_worker(uuid, uuid, uuid), public.church_pickup_verify(uuid, uuid, uuid, text),
  public.church_release(uuid, uuid, uuid, uuid, text, timestamptz, boolean, jsonb) from public, anon, authenticated;
grant execute on function public.church_worker(uuid, uuid, uuid), public.church_pickup_verify(uuid, uuid, uuid, text),
  public.church_release(uuid, uuid, uuid, uuid, text, timestamptz, boolean, jsonb) to service_role;

-- ---------------------------------------------------------------------------
-- Access: a church admin sees who may release children; sessions and pickup codes stay on the server
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['church_workers', 'church_worker_sessions', 'church_pickups'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('drop policy if exists %I on public.%I', t || '_read', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_school_admin(school_id))', t || '_read', t);
    execute format('drop policy if exists mfa_required on public.%I', t);
    execute format('create policy mfa_required on public.%I as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok())', t);
  end loop;
end $$;
grant select on public.church_workers to authenticated;
