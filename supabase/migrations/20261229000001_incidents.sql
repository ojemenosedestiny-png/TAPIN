-- Child safety, phase 4b: teacher incident reports.
--  * incidents / incident_people: what happened (fight, name-calling, exclusion, online, property, other), where,
--    when, a short note, who reported it; each child as affected, involved or witness. Reported from the dashboard
--    (any teacher or admin) or the class reader (a teacher, after tapping their card). Goes to the safety leads,
--    never straight to parents.
--  * After looking into it, a lead sends each affected child's parents a calm notice, and each involved child's
--    parents a separate one (editable per school). Witnesses' parents get nothing. A notice names only that family's
--    child. Parents can reply CALL to be rung (recorded here for the leads).
--  * Like help requests: not readable through the API; the server reads for safety people and audits every read.

create table if not exists public.incidents (
  id                 uuid primary key default gen_random_uuid(),
  school_id          uuid not null references public.schools (id) on delete cascade,
  type               text not null check (type in ('fight', 'name_calling', 'exclusion', 'online', 'property', 'other')),
  place              text not null check (length(trim(place)) between 2 and 80),
  happened_at        timestamptz not null,
  note               text check (note is null or length(note) <= 1000),
  source             text not null check (source in ('dashboard', 'class_reader')),
  reported_by_user   uuid references public.users (id) on delete set null,
  reported_by_staff  uuid references public.staff (id) on delete set null,
  device_id          uuid references public.devices (id) on delete set null,
  status             text not null default 'open' check (status in ('open', 'closed')),
  outcome            text check (outcome is null or length(trim(outcome)) between 2 and 1000),
  closed_by          uuid references public.users (id) on delete set null,
  closed_at          timestamptz,
  created_at         timestamptz not null default now(),
  check ((status = 'closed') = (closed_at is not null)),
  check (status = 'open' or outcome is not null),
  check (reported_by_user is not null or reported_by_staff is not null)
);
create index if not exists incidents_school on public.incidents (school_id, created_at desc);

create table if not exists public.incident_people (
  incident_id        uuid not null references public.incidents (id) on delete cascade,
  student_id         uuid not null references public.students (id) on delete cascade,
  school_id          uuid not null references public.schools (id) on delete cascade,
  role               text not null check (role in ('affected', 'involved', 'witness')),
  notice_sent_at     timestamptz,
  notice_sent_by     uuid references public.users (id) on delete set null,
  call_requested_at  timestamptz,
  primary key (incident_id, student_id),
  check (role <> 'witness' or notice_sent_at is null)
);
create index if not exists incident_people_student on public.incident_people (student_id);
create or replace function public.check_incident_person() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.incidents i join public.students s on s.school_id = i.school_id
                 where i.id = new.incident_id and s.id = new.student_id and i.school_id = new.school_id) then
    raise exception 'student and incident must be at the same school';
  end if;
  return new;
end;
$$;
drop trigger if exists incident_people_check on public.incident_people;
create trigger incident_people_check before insert or update on public.incident_people for each row execute function public.check_incident_person();

alter table public.safety_settings
  add column if not exists incident_affected_template text not null
    default 'There was an incident involving {first_name} at school today. Please contact the school office, or reply CALL and we''ll ring you.'
    check (length(trim(incident_affected_template)) between 5 and 300),
  add column if not exists incident_involved_template text not null
    default 'We''d like to talk with you about something that happened at school today involving {first_name}. Please contact the school office, or reply CALL and we''ll ring you.'
    check (length(trim(incident_involved_template)) between 5 and 300);

do $$
declare t text;
begin
  foreach t in array array['incidents', 'incident_people'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('drop policy if exists mfa_required on public.%I', t);
    execute format('create policy mfa_required on public.%I as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok())', t);
  end loop;
end $$;
