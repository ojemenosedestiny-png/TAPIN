-- School OS step 3: the scheme of work (feature scheme_of_work, in the Lesson loop module).
--  * academic_terms: each school's terms. Week 1 is the week the term starts; a full week of mid-term break isn't counted.
--  * schemes: one per class, subject and term (draft → submitted → approved). scheme_weeks: the topic, objectives and
--    lesson notes for each week. scheme_resources: files (private bucket lesson-resources) and web links for a week.
--  * lessons gain the scheme week they taught and how much of it was covered; a topic left partly or not covered is
--    carried forward by todays_lesson() until a later lesson covers it fully.
--  * Written by the server only (teachers' and admins' permissions are checked there); read through row-level security.
--  * The Lesson loop module is marked built, so schools on Full Automation have the scheme of work from now on.

-- ---------------------------------------------------------------------------
-- The feature, in the Lesson loop module
-- ---------------------------------------------------------------------------
update public.modules set built = true where key = 'lesson_loop';
insert into public.features (key, name, description, package, status, sort, kinds, module) values
  ('scheme_of_work', 'Scheme of work', 'Each class and subject''s topics, objectives, lesson notes and resources, week by week.',
   'premium', 'live', 115, '{school}', 'lesson_loop')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Terms
-- ---------------------------------------------------------------------------
create table if not exists public.academic_terms (
  id           uuid primary key default gen_random_uuid(),
  school_id    uuid not null references public.schools (id) on delete cascade,
  name         text not null check (length(trim(name)) between 2 and 60),
  starts_on    date not null,
  ends_on      date not null,
  break_starts date,
  break_ends   date,
  created_by   uuid references public.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  unique (school_id, name),
  check (ends_on > starts_on and ends_on - starts_on <= 150),
  check ((break_starts is null) = (break_ends is null)),
  check (break_starts is null or (break_starts > starts_on and break_ends >= break_starts and break_ends < ends_on))
);
create index if not exists academic_terms_school on public.academic_terms (school_id, starts_on desc);

-- The term week a date falls in: week 1 is the week (Monday to Sunday) the term starts in. A week the mid-term break
-- covers from Monday to Friday isn't counted (nor its weekend); a date in the break, or outside the term, has no week.
-- Same rules as termWeek() in lib/scheme.ts (unit tested there).
create or replace function public.term_week(p_start date, p_end date, p_break_start date, p_break_end date, p_date date)
returns integer language sql immutable set search_path = '' as $$
  with m as (
    select p_date - (extract(isodow from p_date)::integer - 1) as d,
           p_start - (extract(isodow from p_start)::integer - 1) as s
  )
  select case
    when p_date is null or p_date < p_start or p_date > p_end then null
    when p_break_start is not null and p_date between p_break_start and p_break_end then null
    -- The weekend of a full week of break belongs to the break.
    when p_break_start is not null and m.d >= p_break_start and m.d + 4 <= p_break_end then null
    else (m.d - m.s) / 7 + 1 - coalesce((
      select count(*)::integer
      from generate_series(p_break_start - (extract(isodow from p_break_start)::integer - 1), p_break_end, interval '7 days') g(mon)
      where g.mon::date >= p_break_start and g.mon::date + 4 <= p_break_end and g.mon::date < m.d
    ), 0)
  end
  from m
$$;

-- ---------------------------------------------------------------------------
-- Schemes, their weeks and resources
-- ---------------------------------------------------------------------------
create table if not exists public.schemes (
  id           uuid primary key default gen_random_uuid(),
  school_id    uuid not null references public.schools (id) on delete cascade,
  term_id      uuid not null references public.academic_terms (id) on delete cascade,
  class_id     uuid not null references public.classes (id) on delete cascade,
  subject_id   uuid not null references public.subjects (id) on delete cascade,
  status       text not null default 'draft' check (status in ('draft', 'submitted', 'approved')),
  submitted_at timestamptz,
  approved_at  timestamptz,
  approved_by  uuid references public.users (id) on delete set null,
  updated_by   uuid references public.users (id) on delete set null,
  updated_at   timestamptz not null default now(),
  created_at   timestamptz not null default now(),
  unique (term_id, class_id, subject_id),
  check ((status = 'approved') = (approved_at is not null))
);
create index if not exists schemes_school_term on public.schemes (school_id, term_id);
create index if not exists schemes_class_subject on public.schemes (class_id, subject_id);

create table if not exists public.scheme_weeks (
  id          uuid primary key default gen_random_uuid(),
  school_id   uuid not null references public.schools (id) on delete cascade,
  scheme_id   uuid not null references public.schemes (id) on delete cascade,
  week_no     integer not null check (week_no between 1 and 20),
  topic       text not null check (length(trim(topic)) between 2 and 200),
  objectives  text[] not null default '{}' check (cardinality(objectives) <= 12),
  notes       text not null default '' check (length(notes) <= 20000),
  updated_by  uuid references public.users (id) on delete set null,
  updated_at  timestamptz not null default now(),
  unique (scheme_id, week_no)
);
create index if not exists scheme_weeks_school on public.scheme_weeks (school_id);

create table if not exists public.scheme_resources (
  id          uuid primary key default gen_random_uuid(),
  school_id   uuid not null references public.schools (id) on delete cascade,
  week_id     uuid not null references public.scheme_weeks (id) on delete cascade,
  kind        text not null check (kind in ('file', 'link')),
  title       text not null check (length(trim(title)) between 1 and 120),
  url         text check (url is null or (url ~ '^https://' and length(url) <= 500)),
  path        text check (path is null or length(path) <= 300),
  mime        text check (mime is null or length(mime) <= 100),
  size_bytes  integer check (size_bytes is null or size_bytes between 1 and 20971520),
  sort        integer not null default 0,
  created_by  uuid references public.users (id) on delete set null,
  created_at  timestamptz not null default now(),
  check ((kind = 'link') = (url is not null and path is null)),
  check ((kind = 'file') = (path is not null and url is null))
);
create index if not exists scheme_resources_week on public.scheme_resources (week_id, sort);
create index if not exists scheme_resources_school on public.scheme_resources (school_id);

-- Every row points at things in its own school.
create or replace function public.check_scheme_refs() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'schemes' then
    if not exists (select 1 from public.academic_terms t where t.id = new.term_id and t.school_id = new.school_id)
       or not exists (select 1 from public.classes c where c.id = new.class_id and c.school_id = new.school_id)
       or not exists (select 1 from public.subjects s where s.id = new.subject_id and s.school_id = new.school_id) then
      raise exception 'scheme points at another school';
    end if;
  elsif tg_table_name = 'scheme_weeks' then
    if not exists (select 1 from public.schemes s where s.id = new.scheme_id and s.school_id = new.school_id) then
      raise exception 'scheme week points at another school';
    end if;
  elsif not exists (select 1 from public.scheme_weeks w where w.id = new.week_id and w.school_id = new.school_id) then
    raise exception 'resource points at another school';
  elsif new.kind = 'file' and split_part(new.path, '/', 1) <> new.school_id::text then
    raise exception 'file is in another school''s folder';
  end if;
  return new;
end;
$$;
revoke execute on function public.check_scheme_refs() from public, anon, authenticated;
drop trigger if exists schemes_refs on public.schemes;
create trigger schemes_refs before insert or update on public.schemes for each row execute function public.check_scheme_refs();
drop trigger if exists scheme_weeks_refs on public.scheme_weeks;
create trigger scheme_weeks_refs before insert or update on public.scheme_weeks for each row execute function public.check_scheme_refs();
drop trigger if exists scheme_resources_refs on public.scheme_resources;
create trigger scheme_resources_refs before insert or update on public.scheme_resources for each row execute function public.check_scheme_refs();

-- Files: private, opened only through short-lived links the server makes.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('lesson-resources', 'lesson-resources', false, 20971520,
        array['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'video/mp4', 'audio/mpeg'])
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Lessons: the week taught, and how much of it was covered (filled in at tap out, step 4)
-- ---------------------------------------------------------------------------
alter table public.lessons
  add column if not exists scheme_week_id uuid references public.scheme_weeks (id) on delete set null,
  add column if not exists coverage text check (coverage is null or coverage in ('full', 'partial', 'none')),
  add column if not exists coverage_note text check (coverage_note is null or length(coverage_note) <= 300);
create index if not exists lessons_scheme_week on public.lessons (scheme_week_id, started_at desc) where scheme_week_id is not null;

-- ---------------------------------------------------------------------------
-- Who reads: the school's admins and teachers. Nobody writes from the browser.
-- ---------------------------------------------------------------------------
create or replace function public.can_read_schemes(p_school uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.is_school_admin(p_school) or exists (
    select 1 from public.users u where u.id = auth.uid() and u.school_id = p_school and u.role = 'teacher')
$$;
revoke execute on function public.can_read_schemes(uuid) from public, anon;
grant execute on function public.can_read_schemes(uuid) to authenticated, service_role;

do $$
declare t text;
begin
  foreach t in array array['academic_terms', 'schemes', 'scheme_weeks', 'scheme_resources'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke insert, update, delete, truncate on public.%I from authenticated', t);
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.can_read_schemes(school_id))', t || '_select', t);
    execute format('drop policy if exists mfa_required on public.%I', t);
    execute format('create policy mfa_required on public.%I as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok())', t);
    execute format('drop policy if exists module_on on public.%I', t);
    execute format('create policy module_on on public.%I as restrictive for all to authenticated using (%s) with check (%s)', t,
      'school_id in (select public.schools_with(variadic array[''scheme_of_work''])) or (select public.is_super_admin())',
      'school_id in (select public.schools_with(variadic array[''scheme_of_work''])) or (select public.is_super_admin())');
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Today's lesson for a class and subject (server only)
-- ---------------------------------------------------------------------------
-- The week's topic, objectives, notes and resources. When an earlier week's topic was last marked partly or not
-- covered, that week comes first ("carried_forward"). reason says why there is no topic: off (the feature isn't on),
-- no_term, break, no_scheme or no_week.
create or replace function public.todays_lesson(p_class uuid, p_subject uuid, p_date date default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_school uuid;
  v_date date;
  t public.academic_terms;
  v_week integer;
  v_scheme public.schemes;
  w public.scheme_weeks;
  v_carried boolean := false;
begin
  select c.school_id, coalesce(p_date, (now() at time zone sc.timezone)::date) into v_school, v_date
  from public.classes c join public.schools sc on sc.id = c.school_id where c.id = p_class;
  if v_school is null or not exists (select 1 from public.subjects s where s.id = p_subject and s.school_id = v_school) then
    return null;
  end if;
  if not public.school_has_feature(v_school, 'scheme_of_work') then
    return jsonb_build_object('reason', 'off', 'date', v_date);
  end if;

  select * into t from public.academic_terms
  where school_id = v_school and v_date between starts_on and ends_on order by starts_on desc limit 1;
  if t.id is null then return jsonb_build_object('reason', 'no_term', 'date', v_date); end if;
  v_week := public.term_week(t.starts_on, t.ends_on, t.break_starts, t.break_ends, v_date);
  if v_week is null then
    return jsonb_build_object('reason', 'break', 'date', v_date, 'term_id', t.id, 'term_name', t.name);
  end if;

  select * into v_scheme from public.schemes where term_id = t.id and class_id = p_class and subject_id = p_subject;
  if v_scheme.id is null then
    return jsonb_build_object('reason', 'no_scheme', 'date', v_date, 'term_id', t.id, 'term_name', t.name, 'week_no', v_week);
  end if;

  -- The earliest earlier week whose latest lesson didn't cover it fully.
  select ww.* into w
  from public.scheme_weeks ww
  where ww.scheme_id = v_scheme.id and ww.week_no < v_week
    and (select l.coverage from public.lessons l
         where l.scheme_week_id = ww.id and l.class_id = p_class and l.coverage is not null
         order by coalesce(l.ended_at, l.started_at) desc, l.created_at desc limit 1) in ('partial', 'none')
  order by ww.week_no limit 1;
  if w.id is not null then
    v_carried := true;
  else
    select * into w from public.scheme_weeks where scheme_id = v_scheme.id and week_no = v_week;
  end if;

  return jsonb_build_object(
    'reason', case when w.id is null then 'no_week' end,
    'date', v_date, 'term_id', t.id, 'term_name', t.name, 'week_no', v_week,
    'scheme_id', v_scheme.id, 'status', v_scheme.status,
    'week_id', w.id, 'lesson_week_no', w.week_no, 'carried_forward', v_carried,
    'topic', w.topic, 'objectives', to_jsonb(coalesce(w.objectives, '{}'::text[])), 'notes', w.notes,
    'resources', coalesce((
      select jsonb_agg(jsonb_build_object('id', r.id, 'kind', r.kind, 'title', r.title, 'url', r.url, 'path', r.path, 'mime', r.mime)
                       order by r.sort, r.created_at)
      from public.scheme_resources r where r.week_id = w.id), '[]'::jsonb)
  );
end;
$$;
revoke execute on function public.todays_lesson(uuid, uuid, date) from public, anon, authenticated;
grant execute on function public.todays_lesson(uuid, uuid, date) to service_role;
