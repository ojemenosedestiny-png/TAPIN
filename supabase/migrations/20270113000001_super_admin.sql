-- School OS part 4: suspending a school, and set-password links for the people TapIn adds.

-- ---------------------------------------------------------------------------
-- Suspension. The school's own status decides; the subscription's "suspended" mark always follows it, and the other
-- way round, so there is one answer wherever it is changed.
-- ---------------------------------------------------------------------------
alter table public.schools add column if not exists status text not null default 'active';
alter table public.schools drop constraint if exists schools_status_ok;
alter table public.schools add constraint schools_status_ok check (status in ('active', 'suspended'));
update public.schools s set status = 'suspended' from public.subscriptions b where b.school_id = s.id and b.suspended and s.status = 'active';

create or replace function public.sync_school_status() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'schools' then
    update public.subscriptions set suspended = (new.status = 'suspended')
    where school_id = new.id and suspended is distinct from (new.status = 'suspended');
  elsif tg_op = 'INSERT' then
    new.suspended := exists (select 1 from public.schools where id = new.school_id and status = 'suspended');
  else
    update public.schools set status = case when new.suspended then 'suspended' else 'active' end
    where id = new.school_id and (status = 'suspended') is distinct from new.suspended;
  end if;
  return new;
end;
$$;
revoke execute on function public.sync_school_status() from public, anon, authenticated;
drop trigger if exists schools_sync_status on public.schools;
create trigger schools_sync_status after update of status on public.schools
  for each row when (old.status is distinct from new.status) execute function public.sync_school_status();
drop trigger if exists subscriptions_new_status on public.subscriptions;
create trigger subscriptions_new_status before insert on public.subscriptions
  for each row execute function public.sync_school_status();
drop trigger if exists subscriptions_sync_status on public.subscriptions;
create trigger subscriptions_sync_status after update of suspended on public.subscriptions
  for each row when (old.suspended is distinct from new.suspended) execute function public.sync_school_status();

-- What keeps children safe is never switched off by a suspension: taps and arrival messages, collecting a child,
-- one-day codes, the roll call and help requests; at a church, check-in, release and calling a parent.
alter table public.features add column if not exists keeps_when_suspended boolean not null default false;
update public.features set keeps_when_suspended = true
where key in ('attendance', 'photo_snap', 'emergency', 'pickup', 'whatsapp_assistant', 'child_safety', 'church_checkin', 'wristband_print', 'call_parent', 'hall_screen');

-- The same function as in 20270110000001_modules.sql, plus the suspension. Every page, kiosk, job and database policy
-- already asks it, so nothing else needs to know.
create or replace function public.school_access(p_school uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  with s as (
    select sc.id, sc.kind, sc.plan, sc.status = 'suspended' as suspended, sp.sort, (now() at time zone sc.timezone)::date as today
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
      (ft.keeps_when_suspended or not s.suspended)
      and s.kind = any (ft.kinds)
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
      select jsonb_object_agg(m.key, m.built and case
        when s.suspended then exists (select 1 from f where f.module = m.key and f.is_on)
        else coalesce(m.switched, m.in_package or exists (select 1 from f where f.module = m.key and f.is_on)) end) from m), '{}'::jsonb))
  from s
$$;

-- ---------------------------------------------------------------------------
-- Set-password links. Only a fingerprint of each link is kept, it works once, and only the server can read them.
-- ---------------------------------------------------------------------------
create table if not exists public.login_invites (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.users (id) on delete cascade,
  school_id  uuid not null references public.schools (id) on delete cascade,
  token_hash text not null unique check (length(token_hash) = 64),
  phone      text check (phone is null or length(phone) <= 20),
  expires_at timestamptz not null,
  used_at    timestamptz,
  created_by uuid references public.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists login_invites_user_idx on public.login_invites (user_id, created_at desc);
create index if not exists login_invites_school_id_idx on public.login_invites (school_id);
alter table public.login_invites enable row level security;
revoke all on public.login_invites from anon, authenticated;
