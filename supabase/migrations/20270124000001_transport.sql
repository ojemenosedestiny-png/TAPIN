-- School OS step 8, part E: transport (module transport; feature "transport").
--  * transport_settings: which parent messages the school sends (got on in the morning, left school, got off at home).
--  * buses: name, plate, seats, driver and escort (staff).
--  * bus_routes, bus_stops: a route is run by one bus and has its stops in order, with optional times.
--  * student_transport: each bus child's route and stop.
--  * bus_trips, bus_taps: a trip on a bus reader (morning: to school; afternoon: going home), and each child's taps on
--    and off. Taps keep the time they were made on the reader (it works without signal) and are saved once.
-- Read by the Director, school admins and the Transport officer. Parents see their own child's bus through the parent
-- portal (the server reads it for them). Nobody writes from the browser.
--
-- Changes to existing tables, approved:
--  * devices gains bus_id: a bus reader is a device paired to a bus (one job per device, as before).
--  * notifications gains the kind 'bus_still_on' (a trip ended with a child still tapped on).
--  * the Transport officer may read class names (to find children by class when placing them on a bus).

alter type public.sms_type add value if not exists 'bus_home';
alter type public.sms_type add value if not exists 'bus_board';
alter type public.sms_type add value if not exists 'bus_alert';

-- ---------------------------------------------------------------------------
-- The feature, in its module
-- ---------------------------------------------------------------------------
update public.modules set built = true where key = 'transport';
insert into public.features (key, name, description, package, status, sort, kinds, module) values
  ('transport', 'Transport', 'Buses, routes and stops, children per bus, bus readers, and "left school" and "got off at home" messages.',
   'premium', 'live', 150, '{school}', 'transport')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table if not exists public.transport_settings (
  school_id   uuid primary key references public.schools (id) on delete cascade,
  board_alert boolean not null default false,  -- morning: "got on the bus"
  left_alert  boolean not null default true,   -- afternoon: "left school on the bus"
  home_alert  boolean not null default true,   -- afternoon: "got off at their stop"
  updated_by  uuid references public.users (id) on delete set null,
  updated_at  timestamptz not null default now()
);

create table if not exists public.buses (
  id              uuid primary key default gen_random_uuid(),
  school_id       uuid not null references public.schools (id) on delete cascade,
  name            text not null check (length(trim(name)) between 1 and 40),
  plate           text check (plate is null or length(trim(plate)) between 2 and 20),
  seats           integer check (seats is null or seats between 1 and 120),
  driver_staff_id uuid references public.staff (id) on delete set null,
  escort_staff_id uuid references public.staff (id) on delete set null,
  active          boolean not null default true,
  created_at      timestamptz not null default now()
);
create unique index if not exists buses_name_unique on public.buses (school_id, lower(trim(name))) where active;
create index if not exists buses_school_idx on public.buses (school_id);
create index if not exists buses_driver_idx on public.buses (driver_staff_id);
create index if not exists buses_escort_idx on public.buses (escort_staff_id);

create table if not exists public.bus_routes (
  id         uuid primary key default gen_random_uuid(),
  school_id  uuid not null references public.schools (id) on delete cascade,
  name       text not null check (length(trim(name)) between 1 and 60),
  bus_id     uuid references public.buses (id) on delete set null,
  active     boolean not null default true,
  created_at timestamptz not null default now()
);
create unique index if not exists bus_routes_name_unique on public.bus_routes (school_id, lower(trim(name))) where active;
create index if not exists bus_routes_school_idx on public.bus_routes (school_id);
create index if not exists bus_routes_bus_idx on public.bus_routes (bus_id);

create table if not exists public.bus_stops (
  id             uuid primary key default gen_random_uuid(),
  school_id      uuid not null references public.schools (id) on delete cascade,
  route_id       uuid not null references public.bus_routes (id) on delete cascade,
  name           text not null check (length(trim(name)) between 1 and 60),
  position       integer not null check (position between 0 and 200),
  morning_time   time,
  afternoon_time time,
  created_at     timestamptz not null default now()
);
create index if not exists bus_stops_route_idx on public.bus_stops (route_id, position);
create index if not exists bus_stops_school_idx on public.bus_stops (school_id);

create table if not exists public.student_transport (
  student_id uuid primary key references public.students (id) on delete cascade,
  school_id  uuid not null references public.schools (id) on delete cascade,
  route_id   uuid not null references public.bus_routes (id) on delete cascade,
  stop_id    uuid references public.bus_stops (id) on delete set null,
  updated_by uuid references public.users (id) on delete set null,
  updated_at timestamptz not null default now()
);
create index if not exists student_transport_school_idx on public.student_transport (school_id);
create index if not exists student_transport_route_idx on public.student_transport (route_id);
create index if not exists student_transport_stop_idx on public.student_transport (stop_id);

create table if not exists public.bus_trips (
  id          uuid primary key default gen_random_uuid(),
  school_id   uuid not null references public.schools (id) on delete cascade,
  bus_id      uuid not null references public.buses (id) on delete cascade,
  device_id   uuid references public.devices (id) on delete set null,
  client_id   text not null unique check (client_id ~ '^[A-Za-z0-9_-]{8,64}$'),
  direction   text not null check (direction in ('to_school', 'home')),
  date        date not null,                       -- school-local date the trip started
  started_at  timestamptz not null,                -- on the reader (earlier than created_at when it was offline)
  started_by  uuid references public.staff (id) on delete set null,
  ended_at    timestamptz,
  still_on    integer check (still_on is null or still_on >= 0), -- children still tapped on when the trip ended
  created_at  timestamptz not null default now(),
  check (ended_at is null or ended_at >= started_at)
);
create index if not exists bus_trips_bus_day on public.bus_trips (bus_id, date desc, started_at desc);
create index if not exists bus_trips_school_day on public.bus_trips (school_id, date desc);
create index if not exists bus_trips_device_idx on public.bus_trips (device_id);
create index if not exists bus_trips_started_by_idx on public.bus_trips (started_by);

create table if not exists public.bus_taps (
  id         bigint generated always as identity primary key,
  school_id  uuid not null references public.schools (id) on delete cascade,
  trip_id    uuid not null references public.bus_trips (id) on delete cascade,
  student_id uuid not null references public.students (id) on delete cascade,
  kind       text not null check (kind in ('on', 'off')),
  tapped_at  timestamptz not null,
  client_id  text not null unique check (client_id ~ '^[A-Za-z0-9_-]{8,64}$'),
  offline    boolean not null default false,
  on_list    boolean not null default true,        -- false: the child isn't on this bus's list
  stop_id    uuid references public.bus_stops (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists bus_taps_trip_student on public.bus_taps (trip_id, student_id, tapped_at desc);
create index if not exists bus_taps_student_day on public.bus_taps (student_id, tapped_at desc);
create index if not exists bus_taps_school_idx on public.bus_taps (school_id);
create index if not exists bus_taps_stop_idx on public.bus_taps (stop_id);

-- ---------------------------------------------------------------------------
-- Devices: a bus reader is paired to a bus
-- ---------------------------------------------------------------------------
alter table public.devices add column if not exists bus_id uuid references public.buses (id) on delete set null;
create index if not exists devices_bus_idx on public.devices (bus_id);
alter table public.devices drop constraint if exists devices_one_role;
alter table public.devices add constraint devices_one_role
  check (num_nonnulls(vendor_id, class_id, bus_id) + (case when shared_room then 1 else 0 end) + (case when student_login then 1 else 0 end)
         + (case when board then 1 else 0 end) <= 1);
grant select (bus_id) on public.devices to authenticated;

-- ---------------------------------------------------------------------------
-- Everything stays inside one school
-- ---------------------------------------------------------------------------
create or replace function public.check_transport_refs()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'buses' then
    if (new.driver_staff_id is not null and not exists (select 1 from public.staff where id = new.driver_staff_id and school_id = new.school_id))
       or (new.escort_staff_id is not null and not exists (select 1 from public.staff where id = new.escort_staff_id and school_id = new.school_id)) then
      raise exception 'cross_school';
    end if;
  elsif tg_table_name = 'bus_routes' then
    if new.bus_id is not null and not exists (select 1 from public.buses where id = new.bus_id and school_id = new.school_id) then raise exception 'cross_school'; end if;
  elsif tg_table_name = 'bus_stops' then
    if not exists (select 1 from public.bus_routes where id = new.route_id and school_id = new.school_id) then raise exception 'cross_school'; end if;
  elsif tg_table_name = 'student_transport' then
    if not exists (select 1 from public.students where id = new.student_id and school_id = new.school_id)
       or not exists (select 1 from public.bus_routes where id = new.route_id and school_id = new.school_id) then raise exception 'cross_school'; end if;
    if new.stop_id is not null and not exists (select 1 from public.bus_stops where id = new.stop_id and route_id = new.route_id) then raise exception 'stop_not_on_route'; end if;
  elsif tg_table_name = 'bus_trips' then
    if not exists (select 1 from public.buses where id = new.bus_id and school_id = new.school_id)
       or (new.started_by is not null and not exists (select 1 from public.staff where id = new.started_by and school_id = new.school_id))
       or (new.device_id is not null and not exists (select 1 from public.devices where id = new.device_id and school_id = new.school_id)) then
      raise exception 'cross_school';
    end if;
  elsif tg_table_name = 'bus_taps' then
    if not exists (select 1 from public.bus_trips where id = new.trip_id and school_id = new.school_id)
       or not exists (select 1 from public.students where id = new.student_id and school_id = new.school_id)
       or (new.stop_id is not null and not exists (select 1 from public.bus_stops where id = new.stop_id and school_id = new.school_id)) then
      raise exception 'cross_school';
    end if;
  elsif tg_table_name = 'devices' then
    if new.bus_id is not null and not exists (select 1 from public.buses where id = new.bus_id and school_id = new.school_id) then raise exception 'cross_school'; end if;
  end if;
  return new;
end $$;

drop trigger if exists buses_refs on public.buses;
create trigger buses_refs before insert or update on public.buses for each row execute function public.check_transport_refs();
drop trigger if exists bus_routes_refs on public.bus_routes;
create trigger bus_routes_refs before insert or update on public.bus_routes for each row execute function public.check_transport_refs();
drop trigger if exists bus_stops_refs on public.bus_stops;
create trigger bus_stops_refs before insert or update on public.bus_stops for each row execute function public.check_transport_refs();
drop trigger if exists student_transport_refs on public.student_transport;
create trigger student_transport_refs before insert or update on public.student_transport for each row execute function public.check_transport_refs();
drop trigger if exists bus_trips_refs on public.bus_trips;
create trigger bus_trips_refs before insert or update on public.bus_trips for each row execute function public.check_transport_refs();
drop trigger if exists bus_taps_refs on public.bus_taps;
create trigger bus_taps_refs before insert or update on public.bus_taps for each row execute function public.check_transport_refs();
drop trigger if exists devices_bus on public.devices;
create trigger devices_bus before insert or update of bus_id, school_id on public.devices
  for each row when (new.bus_id is not null) execute function public.check_transport_refs();

-- A trip's taps are its record: they can't be changed later (deleting the trip, child or school still works).
create or replace function public.bus_taps_lock()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    -- Only a removed stop may be cleared.
    if new.stop_id is null and old.stop_id is not null
       and row(new.id, new.school_id, new.trip_id, new.student_id, new.kind, new.tapped_at, new.client_id, new.offline, new.on_list)
           is not distinct from row(old.id, old.school_id, old.trip_id, old.student_id, old.kind, old.tapped_at, old.client_id, old.offline, old.on_list) then
      return new;
    end if;
    raise exception 'tap_locked';
  end if;
  return new;
end $$;
drop trigger if exists bus_taps_lock on public.bus_taps;
create trigger bus_taps_lock before update on public.bus_taps for each row execute function public.bus_taps_lock();

-- ---------------------------------------------------------------------------
-- Who reads transport: the Director, school admins and the Transport officer
-- ---------------------------------------------------------------------------
create or replace function public.transport_reader(p_school uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.has_role(p_school, 'director', 'school_admin', 'transport')
$$;
revoke execute on function public.transport_reader(uuid) from public, anon;
grant execute on function public.transport_reader(uuid) to authenticated, service_role;

do $$
declare
  t text;
  v_check text := 'school_id in (select public.schools_with(variadic array[''transport''])) or (select public.is_super_admin())';
begin
  foreach t in array array['transport_settings', 'buses', 'bus_routes', 'bus_stops', 'student_transport', 'bus_trips', 'bus_taps'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke insert, update, delete, truncate on public.%I from authenticated', t);
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.transport_reader(school_id))', t || '_select', t);
    execute format('drop policy if exists mfa_required on public.%I', t);
    execute format('create policy mfa_required on public.%I as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok())', t);
    execute format('drop policy if exists module_on on public.%I', t);
    execute format('create policy module_on on public.%I as restrictive for all to authenticated using (%s) with check (%s)', t, v_check, v_check);
  end loop;
end $$;

-- The Transport officer finds children by class when placing them on a bus (class names only; nothing else changes).
drop policy if exists classes_transport_read on public.classes;
create policy classes_transport_read on public.classes for select to authenticated using (public.has_role(school_id, 'transport'));

-- ---------------------------------------------------------------------------
-- Dashboard notice: a trip ended with a child still tapped on
-- ---------------------------------------------------------------------------
alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('unknown_card', 'device_offline', 'late_arrival', 'sms_failed', 'allowance', 'attendance_watch',
                  'pickup_denied', 'emergency',
                  'handover_flag', 'early_pickup', 'code_lock', 'renewal_due',
                  'staff_late', 'staff_early', 'staff_pin', 'staff_no_checkout',
                  'no_card', 'wallet', 'absence_chase', 'missing_child', 'pattern', 'teacher_note', 'fees',
                  'out_of_class', 'church_code', 'church_waiting', 'staff_break', 'bus_still_on'));
