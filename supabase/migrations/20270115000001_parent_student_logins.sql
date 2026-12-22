-- School OS step 2, part 3: parents' and students' own sign-in.
--
-- Parents keep signing in with their phone and a WhatsApp code (nothing about that changes); they can now also be
-- sent a personal link, and choose a password.
-- Students get their own login, kept apart from staff logins exactly as parents' are: a student has no row in
-- public.users, so no staff rule ever lets them see anything. They read only their own record, through student_me().

-- ---------------------------------------------------------------------------
-- Student logins and card sign-in
-- ---------------------------------------------------------------------------
alter table public.students add column if not exists login_id uuid unique references auth.users (id) on delete set null;

-- Younger classes sign in on a school laptop by tapping their card (set per class by the school).
alter table public.classes add column if not exists card_sign_in boolean not null default false;

-- A laptop registered for student sign-in by card: it does nothing else.
alter table public.devices add column if not exists student_login boolean not null default false;
alter table public.devices drop constraint if exists devices_one_role;
alter table public.devices add constraint devices_one_role
  check (num_nonnulls(vendor_id, class_id) + (case when shared_room then 1 else 0 end) + (case when student_login then 1 else 0 end) <= 1);
grant select (student_login) on public.devices to authenticated;

-- ---------------------------------------------------------------------------
-- Personal links for parents and for students (sent to the parent), not only for staff
-- ---------------------------------------------------------------------------
alter table public.login_invites alter column user_id drop not null;
alter table public.login_invites add column if not exists guardian_id uuid references public.guardians (id) on delete cascade;
alter table public.login_invites add column if not exists student_id uuid references public.students (id) on delete cascade;
alter table public.login_invites drop constraint if exists login_invites_for_one;
alter table public.login_invites add constraint login_invites_for_one check (num_nonnulls(user_id, guardian_id, student_id) = 1);
create index if not exists login_invites_guardian_idx on public.login_invites (guardian_id, created_at desc) where guardian_id is not null;
create index if not exists login_invites_student_idx on public.login_invites (student_id, created_at desc) where student_id is not null;

-- Send each new parent their link when their child is registered. Off until the Director turns it on.
alter table public.schools add column if not exists parent_links_auto boolean not null default false;

-- ---------------------------------------------------------------------------
-- What a signed-in student sees: their own name, class, school and attendance. Nothing about anyone else.
-- ---------------------------------------------------------------------------
create or replace function public.student_me(p_days integer default 60)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'first_name', s.first_name, 'last_name', s.last_name, 'admission_no', s.admission_no,
    'class_name', c.name, 'school_name', sc.name, 'school_id', sc.id, 'timezone', sc.timezone,
    'resumption_time', sc.resumption_time, 'school_status', sc.status,
    'days', coalesce((
      select jsonb_agg(jsonb_build_object('date', a.date, 'in', a.sign_in_at, 'out', a.sign_out_at) order by a.date desc)
      from public.attendance a
      where a.school_id = s.school_id and a.holder_type = 'student' and a.holder_id = s.id
        and a.date >= (now() at time zone sc.timezone)::date - least(greatest(p_days, 1), 366)
    ), '[]'::jsonb))
  from public.students s
  join public.schools sc on sc.id = s.school_id
  left join public.classes c on c.id = s.class_id
  where s.login_id = (select auth.uid()) and s.status = 'active'
  limit 1
$$;
revoke execute on function public.student_me(integer) from public, anon;
grant execute on function public.student_me(integer) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Has each parent of a school signed in, and when? (For the school's list: service role only, never a phone out.)
-- ---------------------------------------------------------------------------
create or replace function public.guardian_sign_ins(p_school uuid)
returns table (guardian_id uuid, last_sign_in_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select g.id, max(u.last_sign_in_at)
  from public.guardians g
  join auth.users u on u.phone = ltrim(g.phone, '+')
  where g.school_id = p_school
  group by g.id
$$;
revoke execute on function public.guardian_sign_ins(uuid) from public, anon, authenticated;
grant execute on function public.guardian_sign_ins(uuid) to service_role;
