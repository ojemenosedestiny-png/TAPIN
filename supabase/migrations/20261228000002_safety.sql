-- Child safety, phase 4a: safety leads, the silent "I need to talk" button, and the safety audit.
--  * safety_people: per school, one principal and two or more safety leads (in escalation order), each a dashboard
--    login with a WhatsApp number. Chosen by a school admin in Settings.
--  * help_requests: a child taps their card on a class reader or the gate kiosk and presses "I need to talk", with an
--    optional word. The leads get a WhatsApp at once (no name or word in it: those are only on the Safety page) and
--    the request is on their Safety page. Not opened within N minutes (editable, default 30) → the principal.
--    Parents are never told automatically: the lead records whether they were told, by whom and why.
--  * safety_audit: every view and action on help requests (and incidents, phase 4b). Insert only: no one can edit
--    or delete a row, not even the server.
--  * Nothing here is readable through the API: the server reads it for safety people only, and writes an audit row
--    for every read. Safety messages are hidden from the message log for everyone else.
--  * New feature "child_safety": off for every existing school until switched on in Platform.

insert into public.features (key, name, description, package, status, sort) values
  ('child_safety', 'Child safety', 'The silent "I need to talk" button, safety leads, incident reports and the safety audit.', 'standard', 'coming_soon', 137)
on conflict (key) do nothing;
insert into public.school_features (school_id, feature, enabled)
select id, 'child_safety', false from public.schools
on conflict do nothing;

-- ---------------------------------------------------------------------------
-- Who: the principal and the safety leads
-- ---------------------------------------------------------------------------
create table if not exists public.safety_people (
  school_id   uuid not null references public.schools (id) on delete cascade,
  user_id     uuid not null references public.users (id) on delete cascade,
  role        text not null check (role in ('principal', 'lead')),
  position    integer not null default 1 check (position between 1 and 20), -- escalation order among leads
  phone       text not null check (phone ~ '^\+234[0-9]{10}$'),
  updated_at  timestamptz not null default now(),
  primary key (school_id, user_id)
);
create unique index if not exists safety_one_principal on public.safety_people (school_id) where role = 'principal';
create or replace function public.check_safety_person() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.users u where u.id = new.user_id and u.school_id = new.school_id and u.role in ('school_admin', 'teacher', 'nurse')) then
    raise exception 'not a login at this school';
  end if;
  return new;
end;
$$;
drop trigger if exists safety_people_check on public.safety_people;
create trigger safety_people_check before insert or update on public.safety_people for each row execute function public.check_safety_person();

create table if not exists public.safety_settings (
  school_id           uuid primary key references public.schools (id) on delete cascade,
  open_within_minutes integer not null default 30 check (open_within_minutes between 5 and 240),
  updated_by          uuid references public.users (id) on delete set null,
  updated_at          timestamptz not null default now()
);

create or replace function public.is_safety_person(target_school uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.safety_people p where p.school_id = target_school and p.user_id = auth.uid())
$$;
revoke execute on function public.is_safety_person(uuid) from public, anon;
grant execute on function public.is_safety_person(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Help requests
-- ---------------------------------------------------------------------------
create table if not exists public.help_requests (
  id                  uuid primary key default gen_random_uuid(),
  school_id           uuid not null references public.schools (id) on delete cascade,
  student_id          uuid not null references public.students (id) on delete cascade,
  class_id            uuid references public.classes (id) on delete set null,
  device_id           uuid references public.devices (id) on delete set null,
  source              text not null check (source in ('class_reader', 'gate')),
  word                text check (word is null or word in ('hurting', 'sad', 'scared', 'other')),
  client_id           text unique check (client_id is null or client_id ~ '^[A-Za-z0-9_-]{8,64}$'),
  created_at          timestamptz not null default now(),
  status              text not null default 'new' check (status in ('new', 'open', 'closed')),
  opened_by           uuid references public.users (id) on delete set null,
  opened_at           timestamptz,
  escalated_at        timestamptz,
  outcome             text check (outcome is null or length(trim(outcome)) between 2 and 1000),
  parent_told         boolean,
  parent_told_by      text check (parent_told_by is null or length(trim(parent_told_by)) between 2 and 120),
  parent_reason       text check (parent_reason is null or length(trim(parent_reason)) between 2 and 500),
  closed_by           uuid references public.users (id) on delete set null,
  closed_at           timestamptz,
  check ((status = 'new') = (opened_at is null)),
  check (status <> 'closed' or (closed_at is not null and outcome is not null and parent_told is not null and parent_reason is not null)),
  check (parent_told is not true or parent_told_by is not null)
);
create index if not exists help_requests_school on public.help_requests (school_id, created_at desc);
create index if not exists help_requests_new on public.help_requests (created_at) where status = 'new' and escalated_at is null;

-- ---------------------------------------------------------------------------
-- The audit: insert only
-- ---------------------------------------------------------------------------
create table if not exists public.safety_audit (
  id          bigint generated always as identity primary key,
  school_id   uuid not null references public.schools (id) on delete cascade,
  actor_id    uuid references public.users (id) on delete set null,
  action      text not null check (action ~ '^[a-z_]+\.[a-z_]+$'),
  entity      text not null check (entity in ('help_request', 'incident', 'student', 'settings')),
  entity_id   uuid,
  created_at  timestamptz not null default now()
);
create index if not exists safety_audit_school on public.safety_audit (school_id, created_at desc);
create or replace function public.safety_audit_no_change() returns trigger
language plpgsql set search_path = '' as $$
begin
  -- The only way a row goes: its whole school was deleted (the foreign key removes the school's rows afterwards).
  if tg_op = 'DELETE' and not exists (select 1 from public.schools s where s.id = old.school_id) then
    return old;
  end if;
  raise exception 'the safety audit is insert only';
end;
$$;
drop trigger if exists safety_audit_insert_only on public.safety_audit;
create trigger safety_audit_insert_only before update or delete on public.safety_audit for each row execute function public.safety_audit_no_change();

-- ---------------------------------------------------------------------------
-- Access: none through the API (the server reads for safety people and audits every read)
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['safety_people', 'safety_settings', 'help_requests', 'safety_audit'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('drop policy if exists mfa_required on public.%I', t);
    execute format('create policy mfa_required on public.%I as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok())', t);
  end loop;
end $$;
revoke update, delete, truncate on public.safety_audit from service_role;

-- Safety messages are hidden from the message log for anyone who isn't a safety person.
drop policy if exists sms_logs_safety_private on public.sms_logs;
create policy sms_logs_safety_private on public.sms_logs as restrictive for select to authenticated
  using (type::text not in ('safety_alert', 'incident_affected', 'incident_involved') or public.is_safety_person(school_id));
