-- Moments, phase 6a: a few private photos a day, each parent seeing only their own child clearly.
--  * media_consents: each guardian's yes or no for each child. A child can be tagged (and appear clear) only when at
--    least one guardian said yes and none said no; otherwise they're blurred in every copy, for everyone.
--  * moments / moment_tags: a teacher takes a photo, taps each child's face to tag them (no face recognition), adds
--    a caption and shares. For each tagged child the server makes a copy where everything is blurred except that
--    child's circle. Photos only (no clips yet). Places that are never allowed: toilets, changing rooms, sick bay.
--  * The unblurred original is kept 24 hours for the teacher to fix tags; copies until the school's limit (default
--    30 days, at most 90). The deletion jobs come in phase 6b.
--  * moment_reports: any parent can report a Moment; it is hidden at once until the school reviews it.
--  * Files: the private "moments" bucket; parents see their copy through a 5-minute signed link with a watermark.
--  * Nothing here is readable through the API; the server reads it for the right people only.
--  * New feature "moments": off for every existing school until switched on in Platform.

insert into public.features (key, name, description, package, status, sort) values
  ('moments', 'Moments', 'A few private photos a day; each parent sees only their own child clearly, everyone else blurred.', 'premium', 'coming_soon', 139)
on conflict (key) do nothing;
insert into public.school_features (school_id, feature, enabled)
select id, 'moments', false from public.schools
on conflict do nothing;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('moments', 'moments', false, 5242880, array['image/jpeg'])
on conflict (id) do nothing;

create table if not exists public.moments_settings (
  school_id          uuid primary key references public.schools (id) on delete cascade,
  per_class_per_day  integer not null default 3 check (per_class_per_day between 1 and 10),
  who                text not null default 'teachers' check (who in ('teachers', 'teachers_and_admins')),
  keep_days          integer not null default 30 check (keep_days between 1 and 90),
  updated_by         uuid references public.users (id) on delete set null,
  updated_at         timestamptz not null default now()
);

create table if not exists public.media_consents (
  guardian_id   uuid not null references public.guardians (id) on delete cascade,
  student_id    uuid not null references public.students (id) on delete cascade,
  school_id     uuid not null references public.schools (id) on delete cascade,
  answer        text not null check (answer in ('yes', 'no')),
  answered_at   timestamptz not null default now(),
  first_yes_at  timestamptz,
  withdrawn_at  timestamptz,       -- when a yes became a no
  primary key (guardian_id, student_id)
);
create index if not exists media_consents_student on public.media_consents (student_id);
create or replace function public.check_media_consent() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.student_guardians sg join public.students s on s.id = sg.student_id
                 where sg.guardian_id = new.guardian_id and sg.student_id = new.student_id and s.school_id = new.school_id) then
    raise exception 'not this guardian''s child';
  end if;
  return new;
end;
$$;
drop trigger if exists media_consents_check on public.media_consents;
create trigger media_consents_check before insert or update of guardian_id, student_id, school_id on public.media_consents
  for each row execute function public.check_media_consent();

-- Yes from at least one guardian, and no guardian said no.
create or replace function public.media_consent_ok(p_student uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.media_consents c where c.student_id = p_student and c.answer = 'yes')
     and not exists (select 1 from public.media_consents c where c.student_id = p_student and c.answer = 'no')
$$;
revoke execute on function public.media_consent_ok(uuid) from public, anon, authenticated;
grant execute on function public.media_consent_ok(uuid) to service_role;

create table if not exists public.moments (
  id                   uuid primary key default gen_random_uuid(),
  school_id            uuid not null references public.schools (id) on delete cascade,
  class_id             uuid references public.classes (id) on delete set null,
  taken_by             uuid references public.users (id) on delete set null,
  date                 date not null,
  place                text not null check (place in ('classroom', 'sports', 'lunch', 'assembly', 'trip', 'other')),
  caption              text check (caption is null or length(trim(caption)) between 1 and 140),
  width                integer not null check (width between 100 and 4000),
  height               integer not null check (height between 100 and 4000),
  original_path        text,
  original_deleted_at  timestamptz,
  status               text not null default 'draft' check (status in ('draft', 'shared', 'hidden')),
  shared_at            timestamptz,
  expires_at           timestamptz,
  created_at           timestamptz not null default now(),
  check ((status = 'draft') = (shared_at is null)),
  check (status = 'draft' or expires_at is not null),
  check ((original_path is null) = (original_deleted_at is not null))
);
create index if not exists moments_class_day on public.moments (class_id, date);
create index if not exists moments_school on public.moments (school_id, created_at desc);

create table if not exists public.moment_tags (
  moment_id   uuid not null references public.moments (id) on delete cascade,
  student_id  uuid not null references public.students (id) on delete cascade,
  school_id   uuid not null references public.schools (id) on delete cascade,
  x           real not null check (x between 0 and 1),   -- the face's centre, as a fraction of the width
  y           real not null check (y between 0 and 1),
  r           real not null check (r between 0.02 and 0.5), -- radius, as a fraction of the shorter side
  copy_path   text,
  tagged_by   uuid references public.users (id) on delete set null,
  created_at  timestamptz not null default now(),
  primary key (moment_id, student_id)
);
create index if not exists moment_tags_student on public.moment_tags (student_id);
create or replace function public.check_moment_tag() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.moments m join public.students s on s.school_id = m.school_id
                 where m.id = new.moment_id and s.id = new.student_id and m.school_id = new.school_id) then
    raise exception 'child and moment must be at the same school';
  end if;
  if not public.media_consent_ok(new.student_id) then
    raise exception 'no photo consent for this child';
  end if;
  return new;
end;
$$;
drop trigger if exists moment_tags_check on public.moment_tags;
create trigger moment_tags_check before insert or update of moment_id, student_id, school_id on public.moment_tags
  for each row execute function public.check_moment_tag();

create table if not exists public.moment_reports (
  id           uuid primary key default gen_random_uuid(),
  moment_id    uuid not null references public.moments (id) on delete cascade,
  school_id    uuid not null references public.schools (id) on delete cascade,
  guardian_id  uuid references public.guardians (id) on delete set null,
  reason       text not null check (length(trim(reason)) between 2 and 300),
  created_at   timestamptz not null default now(),
  reviewed_by  uuid references public.users (id) on delete set null,
  reviewed_at  timestamptz,
  decision     text check (decision is null or decision in ('restore', 'delete')),
  check ((decision is null) = (reviewed_at is null))
);
create index if not exists moment_reports_open on public.moment_reports (school_id) where reviewed_at is null;

do $$
declare t text;
begin
  foreach t in array array['moments_settings', 'media_consents', 'moments', 'moment_tags', 'moment_reports'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('drop policy if exists mfa_required on public.%I', t);
    execute format('create policy mfa_required on public.%I as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok())', t);
  end loop;
end $$;
