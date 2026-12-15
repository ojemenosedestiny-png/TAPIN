-- TapIn for Churches, phase 2: the children's check-in desk.
--  * church_family_codes: a pickup code belongs to one family for one service (brothers and sisters share it).
--  * church_checkins: each child brought in, with the room, the code, who brought them and the tablet used.
--  * church_audit: every check-in (and later every release and parent call). Insert only, like safety_audit.
--  * devices.desk_no: each tablet makes codes starting with its own letter, so two offline tablets can't clash.

insert into public.features (key, name, description, package, status, sort, kinds) values
  ('wristband_print', 'Wristband printing', 'Prints a wristband for each child, and a matching parent tag if you want one.', 'basic', 'coming_soon', 201, '{church}')
on conflict (key) do nothing;

create table if not exists public.church_desk_settings (
  school_id   uuid primary key references public.schools (id) on delete cascade,
  parent_tag  boolean not null default false, -- print a matching tag for the parent
  updated_by  uuid references public.users (id) on delete set null,
  updated_at  timestamptz not null default now()
);

alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('unknown_card', 'device_offline', 'late_arrival', 'sms_failed', 'allowance', 'attendance_watch',
                  'pickup_denied', 'emergency',
                  'handover_flag', 'early_pickup', 'code_lock', 'renewal_due',
                  'staff_late', 'staff_early', 'staff_pin', 'staff_no_checkout',
                  'no_card', 'wallet', 'absence_chase', 'missing_child', 'pattern', 'teacher_note', 'fees',
                  'out_of_class', 'church_code'));

-- ---------------------------------------------------------------------------
-- Desks
-- ---------------------------------------------------------------------------
alter table public.devices add column if not exists desk_no smallint check (desk_no between 1 and 23);
create unique index if not exists devices_desk_no on public.devices (school_id, desk_no) where desk_no is not null and revoked_at is null;

-- The tablet's own number (its letter), given the first time it asks. Null when a church has over 23 tablets.
create or replace function public.church_desk_no(p_device uuid)
returns smallint language plpgsql security definer set search_path = '' as $$
declare
  v_school uuid;
  v_no smallint;
begin
  select d.school_id, d.desk_no into v_school, v_no from public.devices d where d.id = p_device and d.revoked_at is null;
  if v_school is null or v_no is not null then return v_no; end if;
  perform 1 from public.schools where id = v_school for update; -- two new tablets at once get different numbers
  select min(n) into v_no from generate_series(1, 23) n
   where not exists (select 1 from public.devices d where d.school_id = v_school and d.revoked_at is null and d.desk_no = n);
  update public.devices set desk_no = v_no where id = p_device and desk_no is null;
  select d.desk_no into v_no from public.devices d where d.id = p_device;
  return v_no;
end;
$$;

-- ---------------------------------------------------------------------------
-- Codes and check-ins
-- ---------------------------------------------------------------------------
create table if not exists public.church_family_codes (
  session_id  uuid not null references public.service_sessions (id) on delete cascade,
  code        text not null check (code ~ '^[A-HJKMNP-Z][0-9][0-9A-HJKMNP-Z]$'), -- no I, L or O
  family_id   uuid not null references public.families (id) on delete cascade,
  school_id   uuid not null references public.schools (id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (session_id, code)
);
create index if not exists church_family_codes_family on public.church_family_codes (session_id, family_id);

create table if not exists public.church_checkins (
  id                  uuid primary key default gen_random_uuid(),
  school_id           uuid not null references public.schools (id) on delete cascade,
  session_id          uuid not null references public.service_sessions (id) on delete cascade,
  child_id            uuid not null references public.students (id) on delete cascade,
  family_id           uuid not null references public.families (id) on delete cascade,
  room_id             uuid references public.rooms (id) on delete set null,
  code                text not null,
  method              text not null default 'card' check (method in ('card', 'otp', 'qr', 'code')),
  brought_by          uuid references public.pickup_people (id) on delete set null, -- whose card was tapped
  checked_in_by       uuid references public.users (id) on delete set null,         -- a signed-in worker, when one did it
  checked_in_at       timestamptz not null,
  device_id           uuid references public.devices (id) on delete set null,
  offline             boolean not null default false,
  client_id           text not null unique check (client_id ~ '^[A-Za-z0-9_-]{8,64}$'),
  released_at         timestamptz,
  released_to         uuid references public.pickup_people (id) on delete set null,
  released_by_worker  uuid references public.users (id) on delete set null,
  created_at          timestamptz not null default now(),
  foreign key (session_id, code) references public.church_family_codes (session_id, code)
);
create unique index if not exists church_checkins_open on public.church_checkins (session_id, child_id) where released_at is null;
create index if not exists church_checkins_session on public.church_checkins (session_id, room_id);
create index if not exists church_checkins_child on public.church_checkins (child_id, checked_in_at desc);
create index if not exists church_checkins_school on public.church_checkins (school_id, checked_in_at desc);

-- ---------------------------------------------------------------------------
-- The audit: insert only. Ids, never names; no links to other tables, so removing a person never changes it.
-- ---------------------------------------------------------------------------
create table if not exists public.church_audit (
  id          bigint generated always as identity primary key,
  school_id   uuid not null references public.schools (id) on delete cascade,
  action      text not null check (action ~ '^[a-z_]+\.[a-z_]+$'),
  session_id  uuid,
  child_id    uuid,
  checkin_id  uuid,
  person_id   uuid, -- the parent or collector
  actor_id    uuid, -- the signed-in worker
  device_id   uuid,
  details     jsonb not null default '{}',
  at          timestamptz not null default now(), -- when it happened (an offline check-in is saved later)
  created_at  timestamptz not null default now()
);
create index if not exists church_audit_school on public.church_audit (school_id, created_at desc);
create or replace function public.church_audit_no_change() returns trigger
language plpgsql set search_path = '' as $$
begin
  -- The only way a row goes: its whole church was deleted.
  if tg_op = 'DELETE' and not exists (select 1 from public.schools s where s.id = old.school_id) then
    return old;
  end if;
  raise exception 'the church audit is insert only';
end;
$$;
drop trigger if exists church_audit_insert_only on public.church_audit;
create trigger church_audit_insert_only before update or delete on public.church_audit for each row execute function public.church_audit_no_change();

-- ---------------------------------------------------------------------------
-- Checking in
-- ---------------------------------------------------------------------------
-- The room for a child's age on a date: the narrowest that fits (roomForAge in lib/church.ts).
create or replace function public.church_room_for(p_school uuid, p_dob date, p_on date)
returns uuid language sql stable security definer set search_path = '' as $$
  select r.id from public.rooms r,
    lateral (select ((extract(year from p_on) - extract(year from p_dob)) * 12 + extract(month from p_on) - extract(month from p_dob)
                     - case when extract(day from p_on) < extract(day from p_dob) then 1 else 0 end)::integer as months) a
   where r.school_id = p_school and a.months between r.min_age_months and r.max_age_months
   order by r.max_age_months - r.min_age_months, r.name limit 1
$$;

-- A free code for this service: from the tablet's own letter first, two digits before a digit and a letter.
create or replace function public.church_free_code(p_session uuid, p_desk smallint)
returns text language sql volatile security definer set search_path = '' as $$
  with l as (select substr('ABCDEFGHJKMNPQRSTUVWXYZ', n, 1) c, n from generate_series(1, 23) n),
       t as (select c from l union all select d::text from generate_series(0, 9) d)
  select l.c || d || t.c
    from l cross join generate_series(0, 9) d cross join t
   where not exists (select 1 from public.church_family_codes f where f.session_id = p_session and f.code = l.c || d || t.c)
   order by (l.n = p_desk) desc nulls last, (t.c ~ '[0-9]') desc, random() limit 1
$$;

/*
 * One tap of a family card: checks in the chosen children. p_items: [{child_id, client_id, code}], where code is the
 * one the tablet suggests. Online (p_printed false) the answer's code is the one to print. Offline the wristband is
 * already on the child, so the check-in is always kept, with the printed code unless another family has it.
 * Sending the same items again changes nothing (client_id).
 */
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
begin
  if not exists (select 1 from public.schools where id = p_school and kind = 'church') then return jsonb_build_object('result', 'not_a_church'); end if;
  select * into v_person from public.pickup_people where school_id = p_school and card_uid = p_uid;
  if not p_printed and (v_person.id is null or v_person.status <> 'active' or v_person.card_blocked) then
    return jsonb_build_object('result', case when v_person.id is null then 'unknown' else 'blocked' end);
  end if;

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
    values (p_school, v_session.id, v_child.id, v_child.family_id, v_room, v_code, 'card', v_person.id, p_at, p_device, p_printed, i.client_id)
    returning * into v_row;
    insert into public.church_audit (school_id, action, session_id, child_id, checkin_id, person_id, device_id, details, at)
    values (p_school, 'checkin.card', v_session.id, v_child.id, v_row.id, v_person.id, p_device,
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

-- A family can't be deleted while one of its children is in a room.
create or replace function public.church_delete_family(p_school uuid, p_family uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_kids uuid[];
  v_people uuid[];
begin
  perform 1 from public.families where id = p_family and school_id = p_school for update;
  if not found then return false; end if;
  if exists (select 1 from public.church_checkins c join public.service_sessions s on s.id = c.session_id
              where c.family_id = p_family and c.released_at is null and s.status = 'open') then
    raise exception 'checked_in';
  end if;
  select coalesce(array_agg(id), '{}') into v_kids from public.students where family_id = p_family;
  select coalesce(array_agg(distinct person_id), '{}') into v_people from public.pickup_people_students where student_id = any (v_kids);
  delete from public.church_checkins where family_id = p_family; -- before its codes
  delete from public.pickup_people p using public.guardians g where g.id = p.guardian_id and g.family_id = p_family;
  perform public.delete_student_records(v_kids);
  delete from public.guardians where family_id = p_family;
  delete from public.pickup_people p where p.id = any (v_people)
    and not exists (select 1 from public.pickup_people_students l where l.person_id = p.id);
  delete from public.families where id = p_family;
  return true;
end;
$$;

-- "Kiosk is offline": for a church, while check-in is open (it has no school days).
create or replace function public.check_offline_devices(p_now timestamptz default now(), p_school uuid default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  d record;
  v_local timestamp;
  v_count integer := 0;
begin
  for d in
    select dv.id, dv.name, dv.last_seen, sc.id as school_id, sc.timezone, sc.resumption_time, sc.closing_time, sc.kind
    from public.devices dv join public.schools sc on sc.id = dv.school_id
    where dv.revoked_at is null
      and dv.last_seen is not null
      and dv.last_seen < p_now - interval '10 minutes'
      and (dv.offline_notified_at is null or dv.offline_notified_at < dv.last_seen)
      and (p_school is null or dv.school_id = p_school)
  loop
    if d.kind = 'church' then
      -- Only a tablet used in the last two weeks: a spare in the cupboard isn't news.
      continue when d.last_seen < p_now - interval '14 days'
        or not exists (select 1 from public.service_sessions s where s.school_id = d.school_id and s.status = 'open' and p_now between s.opens_at + interval '10 minutes' and s.ends_at);
    else
      v_local := p_now at time zone d.timezone;
      continue when not public.is_school_day(d.school_id, v_local::date);
      -- From an hour before resumption until an hour after closing.
      continue when v_local::time < d.resumption_time - interval '1 hour' or v_local::time > d.closing_time + interval '1 hour';
    end if;

    insert into public.notifications (school_id, kind, message, dedupe_key)
    values (d.school_id, 'device_offline', d.name || ' kiosk is offline.', 'offline:' || d.id || ':' || d.last_seen)
    on conflict (dedupe_key) do nothing;
    update public.devices set offline_notified_at = p_now where id = d.id;
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;

revoke execute on function
  public.church_desk_no(uuid), public.church_audit_no_change(), public.church_room_for(uuid, date, date), public.church_free_code(uuid, smallint),
  public.church_check_in(uuid, uuid, uuid, date, text, timestamptz, boolean, jsonb)
from public, anon, authenticated;
grant execute on function
  public.church_desk_no(uuid), public.church_room_for(uuid, date, date), public.church_free_code(uuid, smallint),
  public.church_check_in(uuid, uuid, uuid, date, text, timestamptz, boolean, jsonb)
to service_role;

-- ---------------------------------------------------------------------------
-- Access: a church admin reads their own church; only the server writes
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['church_desk_settings', 'church_family_codes', 'church_checkins', 'church_audit'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke insert, update, delete, truncate on public.%I from authenticated', t);
    execute format('drop policy if exists %I on public.%I', t || '_read', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_school_admin(school_id))', t || '_read', t);
    execute format('drop policy if exists mfa_required on public.%I', t);
    execute format('create policy mfa_required on public.%I as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok())', t);
  end loop;
end $$;
revoke update, delete, truncate on public.church_audit from service_role;
