-- School OS step 4: the lesson loop (feature lesson_loop, in the Lesson loop module).
--  * periods: each school's periods per weekday. timetable_slots: week, period, class, subject (none = a free period),
--    teacher and classroom. A class with no timetable for a week uses its most recent one (timetable_week()).
--  * classrooms, and two new kinds of device use: a smart board (devices.board, shown at /board/<classroom>) and a
--    reader placed in a classroom (devices.classroom_id).
--  * lessons gain the timetable slot, the classroom, "unscheduled", and the period's planned end; board_state holds
--    what each board shows (slide, open resource, blank screen).
--  * missed_lessons: no tap-in 15 minutes after a timetabled period starts (stored for step 6; no alerts).
--  * run_lesson_loop(), every 5 minutes: closes lessons still open at their period's end (flag auto_closed), flags
--    lessons under 60% of their period "short", and records missed lessons.
--  * Written by the server only; admins and teachers read the timetable, admins the rest.

insert into public.features (key, name, description, package, status, sort, kinds, module) values
  ('lesson_loop', 'Timetable and lesson boards', 'The timetable, classroom boards, tapping in to open the week''s lesson, and lesson records.',
   'premium', 'live', 116, '{school}', 'lesson_loop')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Periods and classrooms
-- ---------------------------------------------------------------------------
create table if not exists public.periods (
  id         uuid primary key default gen_random_uuid(),
  school_id  uuid not null references public.schools (id) on delete cascade,
  day        smallint not null check (day between 1 and 7), -- 1 Monday … 7 Sunday
  name       text not null check (length(trim(name)) between 1 and 30),
  starts_at  time not null,
  ends_at    time not null,
  kind       text not null default 'lesson' check (kind in ('lesson', 'break')),
  created_at timestamptz not null default now(),
  unique (school_id, day, starts_at),
  check (ends_at > starts_at)
);
create index if not exists periods_school_day on public.periods (school_id, day, starts_at);

create table if not exists public.classrooms (
  id         uuid primary key default gen_random_uuid(),
  school_id  uuid not null references public.schools (id) on delete cascade,
  name       text not null check (length(trim(name)) between 1 and 40),
  class_id   uuid references public.classes (id) on delete set null, -- the class whose home room it is
  created_at timestamptz not null default now(),
  unique (school_id, name)
);
create index if not exists classrooms_school on public.classrooms (school_id);
create index if not exists classrooms_class on public.classrooms (class_id) where class_id is not null;

-- ---------------------------------------------------------------------------
-- The timetable, week by week
-- ---------------------------------------------------------------------------
create table if not exists public.timetable_slots (
  id           uuid primary key default gen_random_uuid(),
  school_id    uuid not null references public.schools (id) on delete cascade,
  week_start   date not null check (extract(isodow from week_start) = 1),
  period_id    uuid not null references public.periods (id) on delete cascade,
  class_id     uuid not null references public.classes (id) on delete cascade,
  subject_id   uuid references public.subjects (id) on delete cascade,  -- null: a free period
  staff_id     uuid references public.staff (id) on delete set null,
  classroom_id uuid references public.classrooms (id) on delete set null, -- null: the class's home room
  created_by   uuid references public.users (id) on delete set null,
  created_at   timestamptz not null default now(),
  unique (class_id, week_start, period_id),
  check (subject_id is not null or staff_id is null)
);
create index if not exists timetable_slots_school_week on public.timetable_slots (school_id, week_start);
create index if not exists timetable_slots_class_week on public.timetable_slots (class_id, week_start desc);
create index if not exists timetable_slots_staff on public.timetable_slots (staff_id, week_start) where staff_id is not null;

-- ---------------------------------------------------------------------------
-- Devices: a smart board, or a reader placed in a classroom
-- ---------------------------------------------------------------------------
alter table public.devices
  add column if not exists classroom_id  uuid references public.classrooms (id) on delete set null,
  add column if not exists board         boolean not null default false,
  add column if not exists board_channel text unique check (board_channel is null or board_channel ~ '^[A-Za-z0-9_-]{24,64}$');
alter table public.devices drop constraint if exists devices_one_role;
alter table public.devices add constraint devices_one_role
  check (num_nonnulls(vendor_id, class_id) + (case when shared_room then 1 else 0 end) + (case when student_login then 1 else 0 end)
         + (case when board then 1 else 0 end) <= 1);
alter table public.devices drop constraint if exists devices_board_room;
alter table public.devices add constraint devices_board_room check (not board or (classroom_id is not null and board_channel is not null));
grant select (classroom_id, board) on public.devices to authenticated;

-- ---------------------------------------------------------------------------
-- Lessons and the boards
-- ---------------------------------------------------------------------------
alter table public.lessons
  add column if not exists slot_id        uuid references public.timetable_slots (id) on delete set null,
  add column if not exists classroom_id   uuid references public.classrooms (id) on delete set null,
  add column if not exists unscheduled    boolean not null default false,
  add column if not exists planned_end    timestamptz,
  add column if not exists period_minutes integer check (period_minutes is null or period_minutes between 1 and 600);
create index if not exists lessons_open_room on public.lessons (classroom_id) where status = 'open';
create index if not exists lessons_open_end on public.lessons (planned_end) where status = 'open' and planned_end is not null;
create index if not exists lessons_class_subject_day on public.lessons (class_id, subject_id, date);

create table if not exists public.board_state (
  classroom_id uuid primary key references public.classrooms (id) on delete cascade,
  school_id    uuid not null references public.schools (id) on delete cascade,
  lesson_id    uuid references public.lessons (id) on delete set null,
  slide        integer not null default 0 check (slide between 0 and 200),
  resource_id  uuid references public.scheme_resources (id) on delete set null,
  blank        boolean not null default false,
  updated_at   timestamptz not null default now()
);

create table if not exists public.missed_lessons (
  id           uuid primary key default gen_random_uuid(),
  school_id    uuid not null references public.schools (id) on delete cascade,
  slot_id      uuid references public.timetable_slots (id) on delete set null,
  date         date not null,
  class_id     uuid references public.classes (id) on delete set null,
  subject_id   uuid references public.subjects (id) on delete set null,
  staff_id     uuid references public.staff (id) on delete set null,
  class_name   text not null,
  subject_name text not null,
  period_name  text not null,
  starts_at    timestamptz not null,
  -- missed: nobody tapped in 15 minutes after the start. late: a lesson started after that (lesson_id).
  status       text not null default 'missed' check (status in ('missed', 'late')),
  lesson_id    uuid references public.lessons (id) on delete set null,
  recorded_at  timestamptz not null default now(),
  unique (slot_id, date)
);
create index if not exists missed_lessons_school_day on public.missed_lessons (school_id, date desc);
create index if not exists missed_lessons_staff on public.missed_lessons (staff_id, date desc) where staff_id is not null;

-- Every row points at things in its own school.
create or replace function public.check_loop_refs() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'classrooms' then
    if new.class_id is not null and not exists (select 1 from public.classes c where c.id = new.class_id and c.school_id = new.school_id) then
      raise exception 'classroom points at another school';
    end if;
  elsif tg_table_name = 'timetable_slots' then
    if not exists (select 1 from public.periods p where p.id = new.period_id and p.school_id = new.school_id and p.kind = 'lesson')
       or not exists (select 1 from public.classes c where c.id = new.class_id and c.school_id = new.school_id)
       or (new.subject_id is not null and not exists (select 1 from public.subjects s where s.id = new.subject_id and s.school_id = new.school_id))
       or (new.staff_id is not null and not exists (select 1 from public.staff s where s.id = new.staff_id and s.school_id = new.school_id))
       or (new.classroom_id is not null and not exists (select 1 from public.classrooms r where r.id = new.classroom_id and r.school_id = new.school_id)) then
      raise exception 'timetable slot points at another school';
    end if;
  elsif tg_table_name = 'devices' then
    if new.classroom_id is not null and not exists (select 1 from public.classrooms r where r.id = new.classroom_id and r.school_id = new.school_id) then
      raise exception 'classroom belongs to another school';
    end if;
  elsif tg_table_name = 'board_state' then
    if not exists (select 1 from public.classrooms r where r.id = new.classroom_id and r.school_id = new.school_id)
       or (new.lesson_id is not null and not exists (select 1 from public.lessons l where l.id = new.lesson_id and l.school_id = new.school_id)) then
      raise exception 'board points at another school';
    end if;
  end if;
  return new;
end;
$$;
revoke execute on function public.check_loop_refs() from public, anon, authenticated;
drop trigger if exists classrooms_refs on public.classrooms;
create trigger classrooms_refs before insert or update on public.classrooms for each row execute function public.check_loop_refs();
drop trigger if exists timetable_slots_refs on public.timetable_slots;
create trigger timetable_slots_refs before insert or update on public.timetable_slots for each row execute function public.check_loop_refs();
drop trigger if exists devices_classroom on public.devices;
create trigger devices_classroom before insert or update of classroom_id, school_id on public.devices for each row execute function public.check_loop_refs();
drop trigger if exists board_state_refs on public.board_state;
create trigger board_state_refs before insert or update on public.board_state for each row execute function public.check_loop_refs();

-- ---------------------------------------------------------------------------
-- Who reads: the timetable for the school's admins and teachers; boards and missed lessons for admins.
-- ---------------------------------------------------------------------------
do $$
declare
  t text;
  v_check text := 'school_id in (select public.schools_with(variadic array[''lesson_loop''])) or (select public.is_super_admin())';
begin
  foreach t in array array['periods', 'classrooms', 'timetable_slots', 'board_state', 'missed_lessons'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke insert, update, delete, truncate on public.%I from authenticated', t);
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format('create policy %I on public.%I for select to authenticated using (%s)', t || '_select', t,
      case when t in ('board_state', 'missed_lessons') then 'public.is_school_admin(school_id)' else 'public.can_read_schemes(school_id)' end);
    execute format('drop policy if exists mfa_required on public.%I', t);
    execute format('create policy mfa_required on public.%I as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok())', t);
    execute format('drop policy if exists module_on on public.%I', t);
    execute format('create policy module_on on public.%I as restrictive for all to authenticated using (%s) with check (%s)', t, v_check, v_check);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- The timetable on a day: each class's slots from its most recent week up to that day's week.
-- ---------------------------------------------------------------------------
create or replace function public.slots_on(p_school uuid, p_date date)
returns table (slot_id uuid, class_id uuid, subject_id uuid, staff_id uuid, classroom_id uuid, period_id uuid,
               period_name text, starts_at time, ends_at time, week_start date)
language sql stable security definer set search_path = '' as $$
  with wk as (
    select t.class_id, max(t.week_start) as week_start
    from public.timetable_slots t
    where t.school_id = p_school and t.week_start <= p_date - (extract(isodow from p_date)::integer - 1)
    group by t.class_id
  )
  select t.id, t.class_id, t.subject_id, t.staff_id, t.classroom_id, p.id, p.name, p.starts_at, p.ends_at, t.week_start
  from wk
  join public.timetable_slots t on t.class_id = wk.class_id and t.week_start = wk.week_start
  join public.periods p on p.id = t.period_id and p.day = extract(isodow from p_date)::integer
  where t.school_id = p_school
  order by p.starts_at
$$;
revoke execute on function public.slots_on(uuid, date) from public, anon, authenticated;
grant execute on function public.slots_on(uuid, date) to service_role;

-- ---------------------------------------------------------------------------
-- Every 5 minutes: close lessons at their period's end, flag short ones, record missed lessons.
-- ---------------------------------------------------------------------------
create or replace function public.run_lesson_loop(p_now timestamptz default now(), p_school uuid default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  s record;
  l record;
  v_date date;
  v_minutes integer;
  v_flags text[];
  v_count integer := 0;
  v_n integer;
begin
  for s in
    select sc.id, sc.timezone, coalesce(ls.min_minutes, 20) as min_minutes, coalesce(ls.max_minutes, 90) as max_minutes
    from public.schools sc left join public.lesson_settings ls on ls.school_id = sc.id
    where sc.kind = 'school' and (p_school is null or sc.id = p_school)
      and coalesce(sc.status, 'active') <> 'suspended'
      and public.school_has_feature(sc.id, 'lesson_loop')
  loop
    v_date := (p_now at time zone s.timezone)::date;

    -- Left open past the period's end: closed at the end, and flagged.
    for l in
      select id, started_at, planned_end, period_minutes from public.lessons
      where school_id = s.id and status = 'open' and planned_end is not null and planned_end <= p_now
    loop
      v_minutes := floor(extract(epoch from (l.planned_end - l.started_at)) / 60)::integer;
      v_flags := public.lesson_flags(v_minutes, s.min_minutes, s.max_minutes, true);
      if l.period_minutes is not null and v_minutes < ceil(l.period_minutes * 0.6) then v_flags := array_append(v_flags, 'short'); end if;
      update public.lessons set ended_at = greatest(l.planned_end, l.started_at), status = 'auto_closed', flags = v_flags
      where id = l.id and status = 'open';
      v_count := v_count + 1;
    end loop;

    -- Nobody tapped in 15 minutes after a timetabled period started.
    insert into public.missed_lessons (school_id, slot_id, date, class_id, subject_id, staff_id, class_name, subject_name, period_name, starts_at)
    select s.id, x.slot_id, v_date, x.class_id, x.subject_id, x.staff_id, c.name, sb.name, x.period_name,
           ((v_date + x.starts_at) at time zone s.timezone)
    from public.slots_on(s.id, v_date) x
    join public.classes c on c.id = x.class_id
    join public.subjects sb on sb.id = x.subject_id
    where x.subject_id is not null
      and ((v_date + x.starts_at) at time zone s.timezone) + interval '15 minutes' <= p_now
      and not exists (
        select 1 from public.lessons ll
        where ll.class_id = x.class_id and ll.date = v_date
          and (ll.slot_id = x.slot_id or (ll.subject_id = x.subject_id
               and ll.started_at between ((v_date + x.starts_at) at time zone s.timezone) - interval '10 minutes'
                                     and ((v_date + x.ends_at) at time zone s.timezone))))
    on conflict (slot_id, date) do nothing;
    get diagnostics v_n = row_count;
    v_count := v_count + v_n;
  end loop;
  return v_count;
end;
$$;
revoke execute on function public.run_lesson_loop(timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.run_lesson_loop(timestamptz, uuid) to service_role;

do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'tapin-lesson-loop-5min';
    perform cron.schedule('tapin-lesson-loop-5min', '*/5 * * * *', $job$ select public.run_lesson_loop(); $job$);
  end if;
end $$;
