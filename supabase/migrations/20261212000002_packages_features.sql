-- Packages and feature switches.
--
-- TapIn is sold as Basic, Standard and Premium. Each feature belongs to the lowest package that
-- includes it; a school gets every feature of its package and below, and TapIn can switch any single
-- feature on or off for one school (school_features). Packages, the package each feature sits in, and
-- the price of each package (a percentage of the size-band price) are edited in Platform → Pricing.
--
-- Existing schools move to Standard, which holds every feature built so far, so nobody loses anything.
-- The code knows which features exist (it has to implement them); the database decides who has them.

create table if not exists public.packages (
  key           text primary key check (key in ('basic', 'standard', 'premium')),
  name          text not null check (length(trim(name)) between 2 and 40),
  description   text check (description is null or length(description) <= 300),
  price_percent numeric(6, 2) not null check (price_percent between 10 and 500), -- of the size-band price
  sort          integer not null,
  updated_by    uuid references public.users (id) on delete set null,
  updated_at    timestamptz not null default now()
);
insert into public.packages (key, name, description, price_percent, sort) values
  ('basic', 'Basic', 'Gate tap in and out, WhatsApp parent alerts, safe pickup and pickup codes, bus taps.', 80, 1),
  ('standard', 'Standard', 'Basic, plus class mode, missing-child alerts, the daily wrap-up, absence chase, pattern alerts and teacher notes.', 100, 2),
  ('premium', 'Premium', 'Standard, plus the cashless wallet and tuck shop, fees on WhatsApp and the proprietor''s morning briefing.', 135, 3)
on conflict (key) do nothing;

create table if not exists public.features (
  key         text primary key check (key ~ '^[a-z_]{2,40}$'),
  name        text not null check (length(trim(name)) between 2 and 60),
  description text check (description is null or length(description) <= 300),
  package     text not null references public.packages (key),
  status      text not null default 'live' check (status in ('live', 'coming_soon')),
  sort        integer not null default 0,
  updated_by  uuid references public.users (id) on delete set null,
  updated_at  timestamptz not null default now()
);
insert into public.features (key, name, description, package, status, sort) values
  ('attendance',         'Gate tap in and out',     'Kiosk taps, WhatsApp arrival and departure alerts, absence alerts, bus taps.', 'basic', 'live', 10),
  ('pickup',             'Safe pickup',             'Approved pickup people, pickup cards, one-day codes and QR passes.', 'basic', 'live', 20),
  ('whatsapp_assistant', 'WhatsApp assistant',      'Parents and staff ask TapIn on WhatsApp: attendance, pickup codes, report absent, early collection.', 'basic', 'live', 30),
  ('monthly_reports',    'Monthly reports',         'Monthly attendance and teacher reports.', 'basic', 'live', 40),
  ('lessons',            'Teacher lessons',         'Teachers tap to start and end lessons; director alerts.', 'standard', 'live', 50),
  ('emergency',          'Emergency roll call',     'One button turns every kiosk into an assembly-point roll call.', 'standard', 'live', 60),
  ('photo_snap',         'Photo at every tap',      'The kiosk snaps the child at each tap and the parent''s alert includes it (with photo consent).', 'standard', 'coming_soon', 70),
  ('class_mode',         'Class mode',              'Students tap in at the start of each lesson on a class phone.', 'standard', 'coming_soon', 80),
  ('missing_child',      'Missing-child alerts',    'In at the gate but not in class: alert the principal, teacher, then the parent.', 'standard', 'coming_soon', 90),
  ('wrapup',             'Daily parent wrap-up',    'One friendly WhatsApp message per child at the end of the day.', 'standard', 'coming_soon', 100),
  ('absence_chase',      'Absence chase',           '"Is Chidi coming to school today?" with quick replies, logged on the register.', 'standard', 'coming_soon', 110),
  ('pattern_alerts',     'Pattern alerts',          'Nightly check for lateness, missed subjects and attendance drops.', 'standard', 'coming_soon', 120),
  ('teacher_notes',      'Teacher notes',           'Teachers send a voice note or text; TapIn drafts a polite message for approval.', 'standard', 'coming_soon', 130),
  ('wallet',             'Cashless wallet',         'Card wallet, WhatsApp top-ups and the tuck-shop till.', 'premium', 'coming_soon', 140),
  ('fees',               'Fees on WhatsApp',        'Bills, reminders and receipts on WhatsApp with an OPay link.', 'premium', 'coming_soon', 150),
  ('briefing',           'Morning briefing',        'The proprietor''s 8:30 WhatsApp summary.', 'premium', 'coming_soon', 160)
on conflict (key) do nothing;

-- One school's exceptions to its package: switch a single feature on (a trial) or off.
create table if not exists public.school_features (
  school_id  uuid not null references public.schools (id) on delete cascade,
  feature    text not null references public.features (key) on delete cascade,
  enabled    boolean not null,
  updated_by uuid references public.users (id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (school_id, feature)
);

-- Basic / Premium → Basic / Standard / Premium. Every existing school goes to Standard.
do $$
declare c text;
begin
  for c in
    select con.conname from pg_constraint con
    join pg_attribute a on a.attrelid = con.conrelid and a.attnum = any (con.conkey)
    where con.conrelid = 'public.schools'::regclass and con.contype = 'c' and a.attname = 'plan'
  loop
    execute format('alter table public.schools drop constraint %I', c);
  end loop;
end $$;
update public.schools set plan = 'standard' where plan in ('basic', 'premium');
alter table public.schools alter column plan set default 'standard';
alter table public.schools add constraint schools_plan_check check (plan in ('basic', 'standard', 'premium'));

-- Quotes remember which package they priced.
alter table public.quotes add column if not exists package text not null default 'standard'
  check (package in ('basic', 'standard', 'premium'));

-- Everything one school can use: {"plan": "standard", "features": {"attendance": true, ...}}.
create or replace function public.school_access(p_school uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'plan', s.plan,
    'features', coalesce((
      select jsonb_object_agg(f.key, coalesce(o.enabled, fp.sort <= sp.sort))
      from public.features f
      join public.packages fp on fp.key = f.package
      left join public.school_features o on o.school_id = s.id and o.feature = f.key
    ), '{}'::jsonb))
  from public.schools s
  join public.packages sp on sp.key = s.plan
  where s.id = p_school
$$;

create or replace function public.school_has_feature(p_school uuid, p_feature text)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((public.school_access(p_school) -> 'features' ->> p_feature)::boolean, false)
$$;

revoke execute on function public.school_access(uuid), public.school_has_feature(uuid, text) from public, anon, authenticated;
grant execute on function public.school_access(uuid), public.school_has_feature(uuid, text) to service_role;

-- Access: anyone signed in may read the catalogue; a school sees its own overrides; only the server writes.
alter table public.packages enable row level security;
alter table public.features enable row level security;
alter table public.school_features enable row level security;
revoke all on public.packages, public.features, public.school_features from anon;
revoke insert, update, delete, truncate on public.packages, public.features, public.school_features from authenticated;

create policy packages_read on public.packages for select to authenticated using (true);
create policy features_read on public.features for select to authenticated using (true);
create policy school_features_read on public.school_features for select to authenticated
  using (public.is_school_member(school_id) or public.is_super_admin());

do $$
declare t text;
begin
  foreach t in array array['packages', 'features', 'school_features'] loop
    execute format('drop policy if exists mfa_required on public.%I', t);
    execute format('create policy mfa_required on public.%I as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok())', t);
  end loop;
end $$;
