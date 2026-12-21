-- Modules for schools (part 1 of the multi-school plan).
--
-- A module groups the feature switches that already exist (features, school_features). Schools buy modules
-- through a package; TapIn can switch one module on or off for one school, with optional start and end dates.
--   * Only schools have modules. Offices and churches keep their packages and switches exactly as they were.
--   * A module that isn't built yet (built = false) can't be switched on, and only TapIn can see that it exists.
--   * A module or feature that is off is refused by the database too, not just hidden (module_on policies below).
-- Nothing is deleted when something is switched off.

-- ---------------------------------------------------------------------------
-- The catalogue
-- ---------------------------------------------------------------------------
create table if not exists public.modules (
  key         text primary key check (key ~ '^[a-z_]{2,40}$'),
  name        text not null check (length(trim(name)) between 2 and 60),
  description text check (description is null or length(description) <= 300),
  package     text not null references public.packages (key),  -- the lowest package that includes it
  addon_in    text[] not null default '{}' check (addon_in <@ array['basic', 'standard', 'premium']), -- offered as an add-on
  built       boolean not null default false,
  sort        integer not null default 0,
  updated_by  uuid references public.users (id) on delete set null,
  updated_at  timestamptz not null default now()
);
insert into public.modules (key, name, description, package, addon_in, built, sort) values
  ('gate_tap',           'Gate tap',            'Students and staff tap in and out at the kiosk; parents are told on WhatsApp.', 'basic', '{}', true, 10),
  ('safe_pickup',        'Safe pickup',         'Parents tap with their child; one-day WhatsApp pickup codes.', 'basic', '{}', true, 20),
  ('whatsapp_assistant', 'WhatsApp assistant',  'Has my child arrived, absence reports and pickup codes, on WhatsApp.', 'basic', '{}', true, 30),
  ('class_tap',          'Class tap',           'Students and teachers tap into each class; missing-child alerts.', 'standard', '{basic}', true, 40),
  ('wallet',             'Wallet and tuck shop', 'Cashless card payments, top-ups, spending limits and vendor payouts.', 'standard', '{basic}', true, 50),
  ('parent_portal',      'Parent portal',       'Parents sign in to see their own children.', 'standard', '{}', true, 60),
  ('fees_accounts',      'Fees and accounts',   'Term bills, payments, receipts, reminders and who still owes.', 'standard', '{}', true, 70),
  ('teacher_portal',     'Teacher portal',      'Classes, attendance, scores, assignments and class reports.', 'standard', '{}', false, 80),
  ('student_portal',     'Student portal',      'Timetable, notes, assignments and results.', 'standard', '{}', false, 90),
  ('lesson_loop',        'Lesson loop',         'Tapping in opens the week''s lesson on the laptop; the lesson is logged.', 'premium', '{}', false, 100),
  ('daily_quiz',         'Daily quiz',          'A short quiz on the day''s topic after each lesson, marked automatically.', 'premium', '{}', false, 110),
  ('director_report',    'Director''s report',  'The morning briefing on WhatsApp.', 'premium', '{}', true, 120),
  ('results_cbt',        'Results and CBT',     'Score entry, report cards and computer-based tests.', 'premium', '{}', false, 130),
  ('payroll',            'Payroll and expenses', 'Staff salaries, payslips and expense approvals.', 'premium', '{}', false, 140),
  ('transport',          'Transport',           'Bus routes, students per bus, departure and arrival alerts.', 'premium', '{basic,standard}', false, 150),
  ('admissions',         'Admissions',          'Online applications, documents and the form fee.', 'premium', '{standard}', false, 160),
  ('media_gallery',      'Media gallery',       'Photos shared privately with the parents of the children in them.', 'premium', '{standard}', true, 170)
on conflict (key) do nothing;

-- What schools call the three packages. Offices and churches keep Basic, Standard and Premium.
alter table public.packages add column if not exists school_name text check (school_name is null or length(trim(school_name)) between 2 and 40);
alter table public.packages add column if not exists school_description text check (school_description is null or length(school_description) <= 300);
update public.packages p set school_name = v.name, school_description = v.descr
from (values
  ('basic', 'Safety', 'Gate tap, safe pickup and the WhatsApp assistant.'),
  ('standard', 'Smart School', 'Safety, plus class tap, the wallet and tuck shop, the parent portal, and fees and accounts.'),
  ('premium', 'Full Automation', 'Smart School, plus the director''s report and the media gallery.')
) as v(key, name, descr)
where p.key = v.key and p.school_name is null;

-- ---------------------------------------------------------------------------
-- Which module each school feature belongs to
-- ---------------------------------------------------------------------------
alter table public.features add column if not exists module text references public.modules (key);
insert into public.features (key, name, description, package, status, sort, kinds) values
  ('parent_portal', 'Parent portal', 'Parents sign in to see their own children.', 'standard', 'live', 45, '{school}')
on conflict (key) do nothing;
update public.features f set module = v.module
from (values
  ('attendance', 'gate_tap'), ('photo_snap', 'gate_tap'), ('emergency', 'gate_tap'), ('monthly_reports', 'gate_tap'),
  ('absence_chase', 'gate_tap'), ('pattern_alerts', 'gate_tap'), ('wrapup', 'gate_tap'), ('child_safety', 'gate_tap'),
  ('pickup', 'safe_pickup'),
  ('whatsapp_assistant', 'whatsapp_assistant'), ('teacher_notes', 'whatsapp_assistant'),
  ('class_mode', 'class_tap'), ('missing_child', 'class_tap'), ('class_updates', 'class_tap'), ('lessons', 'class_tap'),
  ('wallet', 'wallet'), ('fees', 'fees_accounts'), ('parent_portal', 'parent_portal'),
  ('briefing', 'director_report'), ('moments', 'media_gallery')
) as v(feature, module)
where f.key = v.feature and f.module is null;

-- The wallet and fees move to the middle package. They are for schools only (an office never saw them), so this
-- doesn't switch anything on for an office.
update public.features set package = 'standard', kinds = '{school}', updated_at = now() where key in ('wallet', 'fees');

-- ---------------------------------------------------------------------------
-- One school's module switches. Outside its dates (both days included, in the school's own time) a switch
-- does nothing and the school is back on its package: a trial ends by itself, and so does a pause.
-- ---------------------------------------------------------------------------
create table if not exists public.school_modules (
  school_id  uuid not null references public.schools (id) on delete cascade,
  module     text not null references public.modules (key) on delete cascade,
  enabled    boolean not null,
  starts_on  date,
  ends_on    date,
  updated_by uuid references public.users (id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (school_id, module),
  check (starts_on is null or ends_on is null or ends_on >= starts_on)
);

create or replace function public.guard_school_module() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.enabled and not exists (select 1 from public.modules m where m.key = new.module and m.built) then
    raise exception 'module_not_built';
  end if;
  if not exists (select 1 from public.schools s where s.id = new.school_id and s.kind = 'school') then
    raise exception 'modules_are_for_schools';
  end if;
  return new;
end;
$$;
drop trigger if exists school_modules_guard on public.school_modules;
create trigger school_modules_guard before insert or update on public.school_modules
  for each row execute function public.guard_school_module();
revoke execute on function public.guard_school_module() from public, anon, authenticated;

-- Only TapIn reads these: a school never learns what isn't built, or how it is switched.
alter table public.modules enable row level security;
alter table public.school_modules enable row level security;
revoke all on public.modules, public.school_modules from anon;
revoke insert, update, delete, truncate on public.modules, public.school_modules from authenticated;
drop policy if exists modules_super on public.modules;
create policy modules_super on public.modules for select to authenticated using (public.is_super_admin());
drop policy if exists school_modules_super on public.school_modules;
create policy school_modules_super on public.school_modules for select to authenticated using (public.is_super_admin());
do $$
declare t text;
begin
  foreach t in array array['modules', 'school_modules'] loop
    execute format('drop policy if exists mfa_required on public.%I', t);
    execute format('create policy mfa_required on public.%I as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok())', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- What one school can use. A module's own switch comes first (off beats everything inside it), then the
-- feature's own switch, then the package. A module bought as an add-on brings everything in it.
-- ---------------------------------------------------------------------------
create or replace function public.school_access(p_school uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  with s as (
    select sc.id, sc.kind, sc.plan, sp.sort, (now() at time zone sc.timezone)::date as today
    from public.schools sc join public.packages sp on sp.key = sc.plan
    where sc.id = p_school
  ),
  m as (
    select md.key, md.built, mp.sort <= s.sort as in_package,
           case when md.built then sm.enabled else false end as switched
    from s
    cross join public.modules md
    join public.packages mp on mp.key = md.package
    left join public.school_modules sm on sm.school_id = s.id and sm.module = md.key
      and (sm.starts_on is null or sm.starts_on <= s.today) and (sm.ends_on is null or sm.ends_on >= s.today)
    where s.kind = 'school'
  ),
  f as (
    select ft.key, ft.module,
      s.kind = any (ft.kinds)
      and coalesce(m.switched, true)
      and coalesce(o.enabled,
                   case when m.switched and not m.in_package then true end,
                   fp.sort <= s.sort and coalesce(m.in_package, true)) as is_on
    from s
    cross join public.features ft
    join public.packages fp on fp.key = ft.package
    left join m on m.key = ft.module
    left join public.school_features o on o.school_id = s.id and o.feature = ft.key
  )
  select jsonb_build_object(
    'plan', s.plan,
    'features', coalesce((select jsonb_object_agg(f.key, f.is_on) from f), '{}'::jsonb),
    'modules', coalesce((
      select jsonb_object_agg(m.key, m.built and coalesce(m.switched,
        m.in_package or exists (select 1 from f where f.module = m.key and f.is_on))) from m), '{}'::jsonb))
  from s
$$;

create or replace function public.module_enabled(p_school uuid, p_module text)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((public.school_access(p_school) -> 'modules' ->> p_module)::boolean, false)
$$;
revoke execute on function public.school_access(uuid), public.module_enabled(uuid, text) from public, anon, authenticated;
grant execute on function public.school_access(uuid), public.module_enabled(uuid, text) to service_role;

-- ---------------------------------------------------------------------------
-- The database refuses a feature that is off, for signed-in staff and parents alike.
-- ---------------------------------------------------------------------------
-- The caller's own schools (staff: theirs; a parent: their children's) that have any of these features.
-- Used as a set, so a query asks once and not once per row.
create or replace function public.schools_with(variadic p_features text[])
returns setof uuid language sql stable security definer set search_path = '' as $$
  select mine.id
  from (
    select public.current_school_id() as id
    union
    select g.school_id from public.guardians g where g.phone = public.parent_phone()
  ) mine
  where mine.id is not null
    and exists (select 1 from unnest(p_features) f where public.school_has_feature(mine.id, f))
$$;
revoke execute on function public.schools_with(text[]) from public, anon;
grant execute on function public.schools_with(text[]) to authenticated, service_role;

do $$
declare
  r record;
  v_check text;
begin
  for r in
    select * from (values
      ('attendance', array['attendance']), ('tap_events', array['attendance']),
      ('absence_replies', array['absence_chase']), ('pattern_alerts', array['pattern_alerts']),
      ('emergencies', array['emergency']), ('emergency_people', array['emergency']),
      ('photo_snap_settings', array['photo_snap']),
      ('pickup_people', array['pickup', 'church_checkin']), ('pickup_people_students', array['pickup', 'church_checkin']),
      ('pickup_codes', array['pickup']), ('pickup_code_students', array['pickup']), ('pickup_events', array['pickup']),
      ('handovers', array['pickup']), ('early_pickup_requests', array['pickup']),
      ('whatsapp_messages', array['whatsapp_assistant', 'church_checkin']), ('teacher_notes', array['teacher_notes']),
      ('lessons', array['lessons']), ('lesson_settings', array['lessons']),
      ('subjects', array['lessons', 'class_mode']), ('teacher_assignments', array['lessons', 'class_mode']),
      ('class_taps', array['class_mode']), ('class_outings', array['class_mode']), ('lesson_notes', array['class_mode']),
      ('sick_bay_visits', array['class_mode']), ('missing_alerts', array['missing_child']), ('class_update_prefs', array['class_updates']),
      ('fee_terms', array['fees']), ('fee_items', array['fees']), ('fee_discounts', array['fees']),
      ('fee_bills', array['fees']), ('fee_bill_lines', array['fees']), ('fee_payments', array['fees']),
      ('vendors', array['wallet']), ('products', array['wallet']), ('sales', array['wallet']), ('sale_items', array['wallet']),
      ('topups', array['wallet']), ('spending_rules', array['wallet']),
      -- Fees and the wallet share the school's money tables.
      ('wallets', array['wallet', 'fees']), ('wallet_settings', array['wallet', 'fees']),
      ('ledger_transactions', array['wallet', 'fees']), ('ledger_entries', array['wallet', 'fees']),
      ('payouts', array['wallet', 'fees']), ('bank_accounts', array['wallet', 'fees']),
      ('briefing_settings', array['briefing']),
      ('families', array['church_checkin']), ('family_signups', array['church_checkin']), ('church_family_codes', array['church_checkin']),
      ('church_checkins', array['church_checkin']), ('church_pickups', array['church_checkin']), ('church_settings', array['church_checkin']),
      ('church_workers', array['church_checkin']), ('church_worker_sessions', array['church_checkin']), ('church_alert_settings', array['church_checkin']),
      ('rooms', array['church_checkin']), ('room_leaders', array['church_checkin']),
      ('services', array['church_checkin']), ('service_sessions', array['church_checkin']),
      ('church_desk_settings', array['wristband_print']), ('parent_calls', array['call_parent']),
      ('church_hall_settings', array['hall_screen']), ('church_followups', array['first_timer_followup']),
      ('staff_breaks', array['staff_breaks']), ('staff_break_settings', array['staff_breaks'])
    ) as v(tbl, feats)
  loop
    v_check := format('school_id in (select public.schools_with(variadic %L::text[])) or (select public.is_super_admin())', r.feats);
    execute format('drop policy if exists module_on on public.%I', r.tbl);
    execute format('create policy module_on on public.%I as restrictive for all to authenticated using (%s) with check (%s)', r.tbl, v_check, v_check);
  end loop;
end $$;

-- The parent portal: a school without it doesn't appear there. (WhatsApp messages and the assistant are separate.)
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
    and sc.id in (select public.schools_with('parent_portal'))
  order by s.first_name
$$;

-- ---------------------------------------------------------------------------
-- Changes to functions that stay otherwise the same: one condition is added to each, and the migration stops
-- (changing nothing) if a function isn't what we expect.
-- ---------------------------------------------------------------------------
do $$
declare
  r record;
  v_def text;
begin
  for r in
    select * from (values
      -- Scheduled jobs skip a school where the feature is off.
      ('public.queue_absence_alerts(timestamptz, uuid)',     '(p_school is null or sc.id = p_school)', 'and public.school_has_feature(sc.id, ''attendance'')'),
      ('public.queue_daily_summaries(timestamptz, uuid)',    '(p_school is null or sc.id = p_school)', 'and public.school_has_feature(sc.id, ''attendance'')'),
      ('public.flag_absence_chase(timestamptz, uuid)',       '(p_school is null or sc.id = p_school)', 'and public.school_has_feature(sc.id, ''absence_chase'')'),
      ('public.queue_director_summaries(timestamptz, uuid)', '(p_school is null or sc.id = p_school)', 'and public.school_has_feature(sc.id, ''lessons'')'),
      ('public.auto_close_lessons(timestamptz, uuid)',       '(p_school is null or sc.id = p_school)', 'and public.school_has_feature(sc.id, ''lessons'')'),
      ('public.check_outings(timestamptz, uuid)',            '(p_school is null or sc.id = p_school)', 'and public.school_has_feature(sc.id, ''class_mode'')'),
      ('public.queue_watch_notifications(timestamptz, uuid)', 'where p_school is null or id = p_school', null),
      -- Parents' attendance history belongs to the portal.
      ('public.parent_attendance(uuid, date, date)',         'public.is_parent_of(p_student)', 'and st.school_id in (select public.schools_with(''parent_portal''))')
    ) as v(fn, find, extra)
  loop
    v_def := pg_get_functiondef(r.fn::regprocedure);
    if (length(v_def) - length(replace(v_def, r.find, ''))) / length(r.find) <> 1 then
      raise exception '% is not the version this migration expects', r.fn;
    end if;
    v_def := replace(v_def, r.find, coalesce(r.find || ' ' || r.extra,
      'where (p_school is null or id = p_school) and public.school_has_feature(id, ''attendance'')'));
    execute v_def;
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Every school_id can be looked up quickly.
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['pickup_people_students', 'pickup_code_students', 'student_guardians', 'emergency_people', 'staff_pins', 'quotes',
    'invoice_payments', 'products', 'spending_rules', 'sale_items', 'class_taps', 'fee_items', 'fee_discounts', 'fee_bill_lines', 'lesson_notes',
    'incident_people', 'media_consents', 'moment_tags', 'church_family_codes'] loop
    execute format('create index if not exists %I on public.%I (school_id)', t || '_school_id_idx', t);
  end loop;
end $$;

-- The pilot school's name was typed as one word.
update public.schools set name = 'New World Emerald Private School' where name = 'newworldemearldprivateschool';
