-- TapIn for Churches, phase 1: the Church type, families, rooms, services and service sessions.
--  * A church lives in the schools table with kind = 'church' (as organisations do), so "org_id" in the spec is
--    school_id here and every existing security rule applies unchanged.
--  * Children are students (with family_id, date_of_birth, allergy and medical notes), parents are guardians (with
--    family_id), and family cards / approved collectors are pickup_people. No second copy of any of them.
--  * Features now say which kinds of organisation they're for, so a church can never get a school feature (wallet,
--    fees, Moments, child safety...) and a school never gets a church one, whatever its package or switches.
--  * A church has no school days, so the absence, chase, wrap-up, pattern and missing-child jobs never touch it.
--  * family_signups: what a family types into the QR poster's form. Nothing becomes a child record until the church
--    approves it; unanswered forms are deleted after 60 days.

-- ---------------------------------------------------------------------------
-- The type
-- ---------------------------------------------------------------------------
alter table public.schools drop constraint if exists schools_kind_check;
alter table public.schools add constraint schools_kind_check check (kind in ('school', 'organisation', 'church'));
alter table public.demo_requests drop constraint if exists demo_requests_kind_check;
alter table public.demo_requests add constraint demo_requests_kind_check check (kind in ('school', 'organisation', 'church'));

-- Only TapIn changes the type, and never to or from a church once there are children on record.
create or replace function public.guard_school_kind() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.kind is distinct from old.kind then
    if auth.uid() is not null and not public.is_super_admin() then
      raise exception 'only TapIn can change the type';
    end if;
    if 'church' in (old.kind, new.kind) and exists (select 1 from public.students s where s.school_id = old.id) then
      raise exception 'has_children';
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists schools_guard_kind on public.schools;
create trigger schools_guard_kind before update of kind on public.schools
  for each row execute function public.guard_school_kind();

-- ---------------------------------------------------------------------------
-- Features by type
-- ---------------------------------------------------------------------------
alter table public.features add column if not exists kinds text[] not null default '{school,organisation}'
  check (kinds <@ array['school', 'organisation', 'church'] and cardinality(kinds) > 0);
update public.features set kinds = '{school,organisation,church}' where key in ('attendance', 'photo_snap', 'emergency');
insert into public.features (key, name, description, package, status, sort, kinds) values
  ('church_checkin', 'Children''s check-in', 'Families, rooms and services; parents check their children in and collect them with a family card.', 'basic', 'coming_soon', 200, '{church}')
on conflict (key) do nothing;

create or replace function public.school_access(p_school uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'plan', s.plan,
    'features', coalesce((
      select jsonb_object_agg(f.key, s.kind = any (f.kinds) and coalesce(o.enabled, fp.sort <= sp.sort))
      from public.features f
      join public.packages fp on fp.key = f.package
      left join public.school_features o on o.school_id = s.id and o.feature = f.key
    ), '{}'::jsonb))
  from public.schools s
  join public.packages sp on sp.key = s.plan
  where s.id = p_school
$$;
revoke execute on function public.school_access(uuid) from public, anon, authenticated;
grant execute on function public.school_access(uuid) to service_role;

-- A church has services, not school days: this one line keeps every school-day job away from its children.
create or replace function public.is_school_day(p_school uuid, p_date date)
returns boolean language sql stable security definer set search_path = '' as $$
  select extract(isodow from p_date) < 6
     and not exists (select 1 from public.schools s where s.id = p_school and s.kind = 'church')
     and not exists (select 1 from public.school_calendar c where c.school_id = p_school and c.date = p_date and c.is_holiday)
$$;

-- The school parent portal never lists church children.
create or replace function public.parent_children()
returns table (student_id uuid, first_name text, last_name text, class_name text, school_name text, timezone text,
               resumption_time time, absence_cutoff_time time, photo_url text, guardian_id uuid, channel text)
language sql stable security definer set search_path = '' as $$
  select s.id, s.first_name, s.last_name, c.name, sc.name, sc.timezone, sc.resumption_time, sc.absence_cutoff_time,
         case when s.consent_at is not null then s.photo_url end, g.id, g.channel
  from public.guardians g
  join public.student_guardians sg on sg.guardian_id = g.id
  join public.students s on s.id = sg.student_id and s.status = 'active'
  join public.schools sc on sc.id = s.school_id and sc.kind <> 'church'
  left join public.classes c on c.id = s.class_id
  where public.parent_phone() is not null and g.phone = public.parent_phone()
  order by s.first_name
$$;

-- ---------------------------------------------------------------------------
-- Families
-- ---------------------------------------------------------------------------
create table if not exists public.families (
  id           uuid primary key default gen_random_uuid(),
  school_id    uuid not null references public.schools (id) on delete cascade,
  family_name  text not null check (length(trim(family_name)) between 2 and 80),
  first_timer  boolean not null default false,
  source       text not null default 'desk' check (source in ('desk', 'form')),
  created_by   uuid references public.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists families_school on public.families (school_id, family_name);

alter table public.guardians add column if not exists family_id uuid references public.families (id) on delete set null;
create index if not exists guardians_family on public.guardians (family_id) where family_id is not null;
alter table public.students
  add column if not exists family_id     uuid references public.families (id) on delete set null,
  add column if not exists date_of_birth date check (date_of_birth is null or date_of_birth >= date '1990-01-01'),
  add column if not exists allergy_note  text check (allergy_note is null or length(trim(allergy_note)) between 1 and 200),
  add column if not exists medical_note  text check (medical_note is null or length(trim(medical_note)) between 1 and 500);
create index if not exists students_family on public.students (family_id) where family_id is not null;

create or replace function public.check_family_ref() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.family_id is not null and not exists (select 1 from public.families f where f.id = new.family_id and f.school_id = new.school_id) then
    raise exception 'family belongs to another church';
  end if;
  return new;
end;
$$;
drop trigger if exists guardians_family_ref on public.guardians;
create trigger guardians_family_ref before insert or update of family_id, school_id on public.guardians
  for each row execute function public.check_family_ref();
drop trigger if exists students_family_ref on public.students;
create trigger students_family_ref before insert or update of family_id, school_id on public.students
  for each row execute function public.check_family_ref();

-- The QR poster's form. join_code is the secret part of the link on the poster.
create table if not exists public.church_settings (
  school_id   uuid primary key references public.schools (id) on delete cascade,
  join_code   text not null unique check (join_code ~ '^[A-Za-z0-9_-]{12,40}$'),
  join_open   boolean not null default true,
  updated_by  uuid references public.users (id) on delete set null,
  updated_at  timestamptz not null default now()
);
create table if not exists public.family_signups (
  id          uuid primary key default gen_random_uuid(),
  school_id   uuid not null references public.schools (id) on delete cascade,
  family      jsonb not null check (jsonb_typeof(family) = 'object' and length(family::text) <= 20000),
  created_at  timestamptz not null default now()
);
create index if not exists family_signups_school on public.family_signups (school_id, created_at);

-- ---------------------------------------------------------------------------
-- Rooms
-- ---------------------------------------------------------------------------
create table if not exists public.rooms (
  id              uuid primary key default gen_random_uuid(),
  school_id       uuid not null references public.schools (id) on delete cascade,
  name            text not null check (length(trim(name)) between 2 and 40),
  min_age_months  integer not null check (min_age_months between 0 and 240),
  max_age_months  integer not null check (max_age_months between 0 and 240), -- inclusive: "0 to 2 years" is 0 to 35
  capacity        integer not null check (capacity between 1 and 1000),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  check (min_age_months <= max_age_months)
);
create unique index if not exists rooms_name on public.rooms (school_id, lower(trim(name)));

-- ---------------------------------------------------------------------------
-- Services, and each time one is held
-- ---------------------------------------------------------------------------
create table if not exists public.services (
  id                uuid primary key default gen_random_uuid(),
  school_id         uuid not null references public.schools (id) on delete cascade,
  name              text not null check (length(trim(name)) between 2 and 60),
  weekday           integer check (weekday between 1 and 7),  -- every week on this day (1 = Monday), or...
  on_date           date,                                     -- ...once, on this date
  checkin_opens_at  time not null,
  starts_at         time not null,
  ends_at           time not null,                            -- earlier than starts_at = after midnight (a vigil)
  active            boolean not null default true,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  check ((weekday is null) <> (on_date is null)),
  check (checkin_opens_at <= starts_at),
  check (ends_at <> starts_at)
);
create index if not exists services_school on public.services (school_id, weekday, starts_at);

create table if not exists public.service_sessions (
  id          uuid primary key default gen_random_uuid(),
  school_id   uuid not null references public.schools (id) on delete cascade,
  service_id  uuid references public.services (id) on delete set null,
  name        text not null,                 -- as it was that day, so later edits don't rewrite history
  date        date not null,
  opens_at    timestamptz not null,
  starts_at   timestamptz not null,
  ends_at     timestamptz not null,
  status      text not null default 'open' check (status in ('open', 'closed')),
  opened_by   uuid references public.users (id) on delete set null, -- null = opened by itself
  closed_by   uuid references public.users (id) on delete set null,
  closed_at   timestamptz,
  created_at  timestamptz not null default now(),
  unique (service_id, date),
  check (opens_at <= starts_at and starts_at < ends_at),
  check ((status = 'closed') = (closed_at is not null))
);
create index if not exists service_sessions_school on public.service_sessions (school_id, date desc);
create index if not exists service_sessions_open on public.service_sessions (ends_at) where status = 'open';

create or replace function public.check_service_session() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.service_id is not null and not exists (select 1 from public.services v where v.id = new.service_id and v.school_id = new.school_id) then
    raise exception 'service belongs to another church';
  end if;
  return new;
end;
$$;
drop trigger if exists service_sessions_ref on public.service_sessions;
create trigger service_sessions_ref before insert or update of service_id, school_id on public.service_sessions
  for each row execute function public.check_service_session();

-- A service's times on one date, in the church's own time zone.
create or replace function public.service_times(p_service uuid, p_date date)
returns table (opens_at timestamptz, starts_at timestamptz, ends_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select (p_date + v.checkin_opens_at) at time zone s.timezone,
         (p_date + v.starts_at) at time zone s.timezone,
         (p_date + v.ends_at + case when v.ends_at < v.starts_at then interval '1 day' else interval '0' end) at time zone s.timezone
  from public.services v join public.schools s on s.id = v.school_id
  where v.id = p_service
$$;

-- Every 5 minutes: open each service when its check-in opens, follow edited times while it's open, and close it
-- two hours after it ends. A service the church closed by hand stays closed.
create or replace function public.sync_service_sessions(p_now timestamptz default now(), p_school uuid default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  v_opened integer;
begin
  update public.service_sessions ss
     set name = n.name, opens_at = n.opens_at, starts_at = n.starts_at, ends_at = n.ends_at
    from (
      select o.id, v.name, t.opens_at, t.starts_at, t.ends_at
        from public.service_sessions o
        join public.services v on v.id = o.service_id
        cross join lateral public.service_times(v.id, o.date) t
       where o.status = 'open' and (p_school is null or o.school_id = p_school)
         and (o.name, o.opens_at, o.starts_at, o.ends_at) is distinct from (v.name, t.opens_at, t.starts_at, t.ends_at)
    ) n
   where ss.id = n.id;

  insert into public.service_sessions (school_id, service_id, name, date, opens_at, starts_at, ends_at)
  select s.id, v.id, v.name, d.date, t.opens_at, t.starts_at, t.ends_at
    from public.schools s
    join public.services v on v.school_id = s.id and v.active
    cross join lateral (select (p_now at time zone s.timezone)::date - n as date from generate_series(0, 1) n) d
    cross join lateral public.service_times(v.id, d.date) t
   where s.kind = 'church' and (p_school is null or s.id = p_school)
     and public.school_has_feature(s.id, 'church_checkin')
     and (v.on_date = d.date or v.weekday = extract(isodow from d.date))
     and t.opens_at <= p_now and p_now < t.ends_at
  on conflict (service_id, date) do nothing;
  get diagnostics v_opened = row_count;

  update public.service_sessions set status = 'closed', closed_at = p_now
   where status = 'open' and ends_at + interval '2 hours' <= p_now and (p_school is null or school_id = p_school);

  -- Forms nobody answered don't stay: they hold families' details.
  delete from public.family_signups where created_at < p_now - interval '60 days' and (p_school is null or school_id = p_school);
  return v_opened;
end;
$$;

-- Open a service by hand today (early, or on an unusual day), or open it again after closing it.
create or replace function public.open_service_session(p_school uuid, p_service uuid, p_actor uuid, p_now timestamptz default now())
returns text language plpgsql security definer set search_path = '' as $$
declare
  v record;
  v_date date;
  t record;
begin
  select sv.name, s.timezone into v from public.services sv join public.schools s on s.id = sv.school_id
   where sv.id = p_service and sv.school_id = p_school;
  if not found then return 'not_found'; end if;
  v_date := (p_now at time zone v.timezone)::date;
  select * into t from public.service_times(p_service, v_date);
  if t.ends_at <= p_now then return 'ended'; end if;
  insert into public.service_sessions (school_id, service_id, name, date, opens_at, starts_at, ends_at, opened_by)
  values (p_school, p_service, v.name, v_date, t.opens_at, t.starts_at, t.ends_at, p_actor)
  on conflict (service_id, date) do update set status = 'open', closed_at = null, closed_by = null, opened_by = excluded.opened_by;
  return 'opened';
end;
$$;

-- ---------------------------------------------------------------------------
-- Registering and changing a family: one transaction each, so a family is never half saved
-- ---------------------------------------------------------------------------
create or replace function public.church_add_parent(p_family uuid, p_name text, p_phone text, p_relationship text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_school uuid;
  v_guardian uuid;
  v_person uuid;
begin
  select school_id into v_school from public.families where id = p_family;
  if v_school is null then raise exception 'family not found'; end if;
  insert into public.guardians (school_id, family_id, name, phone, relationship, channel)
  values (v_school, p_family, p_name, p_phone, p_relationship, 'whatsapp') returning id into v_guardian;
  -- Their place in Safe pickup: the family card is linked here.
  insert into public.pickup_people (school_id, name, phone, relationship, guardian_id, status, added_by)
  values (v_school, p_name, p_phone, coalesce(p_relationship, 'Parent'), v_guardian, 'active', 'school') returning id into v_person;
  insert into public.student_guardians (school_id, student_id, guardian_id)
    select v_school, s.id, v_guardian from public.students s where s.family_id = p_family;
  insert into public.pickup_people_students (school_id, person_id, student_id)
    select v_school, v_person, s.id from public.students s where s.family_id = p_family;
  return v_guardian;
end;
$$;

create or replace function public.church_add_child(p_family uuid, p_child jsonb, p_consent_note text, p_actor uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_school uuid;
  v_child uuid;
  v_photo boolean := coalesce((p_child ->> 'photo_ok')::boolean, false);
begin
  select school_id into v_school from public.families where id = p_family;
  if v_school is null then raise exception 'family not found'; end if;
  insert into public.students (school_id, family_id, admission_no, first_name, last_name, date_of_birth, allergy_note, medical_note,
                               consent_at, consent_note, consent_recorded_by)
  values (v_school, p_family, 'CH-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10)),
          p_child ->> 'first_name', p_child ->> 'last_name', (p_child ->> 'date_of_birth')::date,
          nullif(trim(p_child ->> 'allergy_note'), ''), nullif(trim(p_child ->> 'medical_note'), ''),
          case when v_photo then now() end, case when v_photo then p_consent_note end, case when v_photo then p_actor end)
  returning id into v_child;
  insert into public.student_guardians (school_id, student_id, guardian_id)
    select v_school, v_child, g.id from public.guardians g where g.family_id = p_family;
  insert into public.pickup_people_students (school_id, person_id, student_id)
    select v_school, p.id, v_child from public.pickup_people p join public.guardians g on g.id = p.guardian_id where g.family_id = p_family;
  return v_child;
end;
$$;

create or replace function public.church_register_family(p_school uuid, p_family jsonb, p_source text, p_actor uuid, p_signup uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_family uuid;
  r jsonb;
begin
  if not exists (select 1 from public.schools where id = p_school and kind = 'church') then raise exception 'not a church'; end if;
  if coalesce(jsonb_array_length(p_family -> 'parents'), 0) < 1 or coalesce(jsonb_array_length(p_family -> 'children'), 0) < 1 then
    raise exception 'a family needs a parent and a child';
  end if;
  if p_signup is not null then
    -- Two people approving the same form: only the first one registers the family.
    delete from public.family_signups where id = p_signup and school_id = p_school;
    if not found then raise exception 'signup_gone'; end if;
  end if;
  insert into public.families (school_id, family_name, first_timer, source, created_by)
  values (p_school, p_family ->> 'family_name', coalesce((p_family ->> 'first_timer')::boolean, false), p_source, p_actor) returning id into v_family;
  for r in select * from jsonb_array_elements(p_family -> 'parents') loop
    perform public.church_add_parent(v_family, r ->> 'name', r ->> 'phone', nullif(r ->> 'relationship', ''));
  end loop;
  for r in select * from jsonb_array_elements(p_family -> 'children') loop
    perform public.church_add_child(v_family, r, case when p_source = 'form' then 'Parent said yes on the registration form' else 'Parent said yes at the welcome desk' end, p_actor);
  end loop;
  return v_family;
end;
$$;

-- Removes a parent and their card. A family always keeps at least one parent.
create or replace function public.church_remove_parent(p_school uuid, p_guardian uuid)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_family uuid;
begin
  select family_id into v_family from public.guardians where id = p_guardian and school_id = p_school;
  if v_family is null then return 'not_found'; end if;
  perform 1 from public.families where id = v_family for update; -- two removals at once can't leave nobody
  if (select count(*) from public.guardians where family_id = v_family) < 2 then return 'last_parent'; end if;
  delete from public.pickup_people where guardian_id = p_guardian;
  delete from public.guardians where id = p_guardian;
  return 'removed';
end;
$$;

-- Removes a family: its children, parents, cards, and collectors who were only for these children.
create or replace function public.church_delete_family(p_school uuid, p_family uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  v_kids uuid[];
  v_people uuid[];
begin
  perform 1 from public.families where id = p_family and school_id = p_school for update;
  if not found then return false; end if;
  select coalesce(array_agg(id), '{}') into v_kids from public.students where family_id = p_family;
  select coalesce(array_agg(distinct person_id), '{}') into v_people from public.pickup_people_students where student_id = any (v_kids);
  delete from public.pickup_people p using public.guardians g where g.id = p.guardian_id and g.family_id = p_family;
  perform public.delete_student_records(v_kids);
  delete from public.guardians where family_id = p_family;
  delete from public.pickup_people p where p.id = any (v_people)
    and not exists (select 1 from public.pickup_people_students l where l.person_id = p.id);
  delete from public.families where id = p_family;
  return true;
end;
$$;

revoke execute on function
  public.guard_school_kind(), public.check_family_ref(), public.check_service_session(),
  public.service_times(uuid, date), public.sync_service_sessions(timestamptz, uuid),
  public.open_service_session(uuid, uuid, uuid, timestamptz),
  public.church_add_parent(uuid, text, text, text), public.church_add_child(uuid, jsonb, text, uuid),
  public.church_register_family(uuid, jsonb, text, uuid, uuid),
  public.church_remove_parent(uuid, uuid), public.church_delete_family(uuid, uuid)
from public, anon, authenticated;
grant execute on function
  public.service_times(uuid, date), public.sync_service_sessions(timestamptz, uuid),
  public.open_service_session(uuid, uuid, uuid, timestamptz),
  public.church_add_parent(uuid, text, text, text), public.church_add_child(uuid, jsonb, text, uuid),
  public.church_register_family(uuid, jsonb, text, uuid, uuid),
  public.church_remove_parent(uuid, uuid), public.church_delete_family(uuid, uuid)
to service_role;

-- ---------------------------------------------------------------------------
-- Access: a church admin reads their own church; only the server writes
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['families', 'church_settings', 'family_signups', 'rooms', 'services', 'service_sessions'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke insert, update, delete, truncate on public.%I from authenticated', t);
    execute format('drop policy if exists %I on public.%I', t || '_read', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_school_admin(school_id))', t || '_read', t);
    execute format('drop policy if exists mfa_required on public.%I', t);
    execute format('create policy mfa_required on public.%I as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok())', t);
  end loop;
end $$;

do $$ begin perform cron.unschedule(jobid) from cron.job where jobname = 'tapin-church-5min'; end $$;
select cron.schedule('tapin-church-5min', '*/5 * * * *', $job$ select public.sync_service_sessions(); $job$);
