-- TapIn School OS, part 2: memberships.
--
-- One login can hold several roles, in one school or several. school_members lists them all. public.users keeps
-- the one the person is working in now (school_id, role, staff_id), so every existing access rule still reads one
-- school and one role, and a person never sees two schools at once. Switching copies another membership into users.
--
-- Not here on purpose:
--  * Parents. They sign in with their phone number, exactly as before, and are matched to their children by it. A
--    teacher who is also a parent uses their email for work and their phone for the parent portal.
--  * Super admins (platform staff). They belong to no school, and can't be given a school role.
--
-- Nobody's role changes in this migration.

create table if not exists public.school_members (
  user_id    uuid not null references public.users (id) on delete cascade,
  school_id  uuid not null references public.schools (id) on delete cascade,
  role       public.user_role not null,
  staff_id   uuid references public.staff (id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (user_id, school_id, role)
);
create index if not exists school_members_school_idx on public.school_members (school_id, role);
create index if not exists school_members_staff_idx on public.school_members (staff_id) where staff_id is not null;

alter table public.school_members enable row level security;
drop policy if exists school_members_select on public.school_members;
create policy school_members_select on public.school_members for select to authenticated
  using (user_id = (select auth.uid()) or public.is_school_admin(school_id) or public.is_super_admin());
drop policy if exists mfa_required on public.school_members;
create policy mfa_required on public.school_members as restrictive for all to authenticated
  using (public.mfa_ok()) with check (public.mfa_ok());
revoke all on public.school_members from anon, authenticated;
grant select on public.school_members to authenticated;
grant all on public.school_members to service_role;

-- What a membership may be.
create or replace function public.check_school_member() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.role::text not in ('director', 'school_admin', 'teacher', 'nurse') then
    raise exception 'role_not_available'; -- super_admin never; the rest when their module is built
  end if;
  if exists (select 1 from public.users u where u.id = new.user_id and u.role = 'super_admin') then
    raise exception 'super_admin_has_no_school';
  end if;
  if new.role = 'director' and not exists (select 1 from public.schools s where s.id = new.school_id and s.kind = 'school') then
    raise exception 'directors_are_for_schools';
  end if;
  if new.staff_id is not null then
    if not exists (select 1 from public.staff s where s.id = new.staff_id and s.school_id = new.school_id) then
      raise exception 'staff member belongs to another school';
    end if;
    if exists (select 1 from public.school_members m where m.staff_id = new.staff_id and m.user_id <> new.user_id) then
      raise exception 'staff_already_linked' using errcode = 'unique_violation';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists school_members_check on public.school_members;
create trigger school_members_check before insert or update on public.school_members
  for each row execute function public.check_school_member();

-- Today's logins become memberships, with the role they already have.
insert into public.school_members (user_id, school_id, role, staff_id, created_at)
select id, school_id, role, staff_id, created_at from public.users where school_id is not null
on conflict do nothing;

-- A super admin stays a super admin: no update can turn one into a school login (or a school login into one).
create or replace function public.keep_super_admin() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (old.role = 'super_admin') is distinct from (new.role = 'super_admin') then
    raise exception 'super_admin_is_fixed';
  end if;
  return new;
end $$;
drop trigger if exists users_keep_super_admin on public.users;
create trigger users_keep_super_admin before update of role on public.users
  for each row execute function public.keep_super_admin();

-- users → school_members, so a login created or edited the old way still has its membership.
create or replace function public.sync_school_member() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.school_id is null then return new; end if;
  if tg_op = 'UPDATE' and old.school_id = new.school_id and old.role <> new.role
     and not exists (select 1 from public.school_members where user_id = new.id and school_id = new.school_id and role = new.role) then
    update public.school_members set role = new.role, staff_id = new.staff_id
      where user_id = new.id and school_id = old.school_id and role = old.role;
  end if;
  insert into public.school_members (user_id, school_id, role, staff_id) values (new.id, new.school_id, new.role, new.staff_id)
  on conflict (user_id, school_id, role) do update set staff_id = excluded.staff_id
    where school_members.staff_id is distinct from excluded.staff_id;
  return new;
end $$;
drop trigger if exists users_sync_member on public.users;
create trigger users_sync_member after insert or update of school_id, role, staff_id on public.users
  for each row execute function public.sync_school_member();

-- ---------------------------------------------------------------------------
-- Who is an admin: the Director has everything a school admin has.
-- ---------------------------------------------------------------------------
create or replace function public.is_school_admin(target_school uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.users
    where id = auth.uid() and role in ('school_admin', 'director') and school_id = target_school
  )
$$;

create or replace function public.can_view_student(target_student uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.students s
    join public.users u on u.id = auth.uid() and u.school_id = s.school_id
    left join public.classes c on c.id = s.class_id
    where s.id = target_student
      and (u.role in ('school_admin', 'director') or (u.role = 'teacher' and c.class_teacher_id = u.id))
  )
$$;

-- Only while working as a teacher in that school: a class or a safety role in one school opens nothing from another.
create or replace function public.teaches_class(target_class uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.classes c join public.users u on u.id = auth.uid() and u.school_id = c.school_id
    where c.id = target_class and c.class_teacher_id = u.id and u.role = 'teacher'
  )
$$;
create or replace function public.is_safety_person(target_school uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.safety_people p join public.users u on u.id = p.user_id and u.school_id = p.school_id
    where p.school_id = target_school and p.user_id = auth.uid()
  )
$$;

-- Someone working in their other school just now can still be chosen here.
create or replace function public.check_safety_person() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.school_members m where m.user_id = new.user_id and m.school_id = new.school_id) then
    raise exception 'not a login at this school';
  end if;
  return new;
end $$;
create or replace function public.check_room_leader() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.rooms r where r.id = new.room_id and r.school_id = new.school_id)
     or not exists (select 1 from public.school_members m where m.user_id = new.user_id and m.school_id = new.school_id) then
    raise exception 'room leader belongs to another church';
  end if;
  return new;
end $$;

alter policy platform_settings_select on public.platform_settings
  using (public.is_super_admin() or public.app_role() in ('school_admin', 'director'));
alter policy photos_insert on storage.objects
  with check (bucket_id = 'photos' and (storage.foldername(name))[1] = public.current_school_id()::text and public.app_role() in ('school_admin', 'director'));
alter policy photos_update on storage.objects
  using (bucket_id = 'photos' and (storage.foldername(name))[1] = public.current_school_id()::text and public.app_role() in ('school_admin', 'director'));
alter policy photos_delete on storage.objects
  using (bucket_id = 'photos' and (storage.foldername(name))[1] = public.current_school_id()::text and public.app_role() in ('school_admin', 'director'));

-- ---------------------------------------------------------------------------
-- Changing memberships: server only. Each works on both tables together.
-- ---------------------------------------------------------------------------

/* Work as another of your own memberships. False if it isn't yours. */
create or replace function public.member_switch(p_user uuid, p_school uuid, p_role public.user_role) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_staff uuid;
begin
  select staff_id into v_staff from public.school_members where user_id = p_user and school_id = p_school and role = p_role;
  if not found then return false; end if;
  update public.users set school_id = p_school, role = p_role, staff_id = v_staff where id = p_user;
  return true;
end $$;

/* Change one membership's role and staff profile. */
create or replace function public.member_update(p_user uuid, p_school uuid, p_role public.user_role, p_new_role public.user_role, p_staff uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.schools where id = p_school for update; -- one team change at a time per school
  if p_role in ('director', 'school_admin') and p_new_role not in ('director', 'school_admin')
     and not exists (select 1 from public.school_members where school_id = p_school and role in ('director', 'school_admin') and user_id <> p_user) then
    raise exception 'last_admin';
  end if;
  update public.school_members set role = p_new_role, staff_id = p_staff
    where user_id = p_user and school_id = p_school and role = p_role;
  if not found then return false; end if;
  update public.users set role = p_new_role, staff_id = p_staff where id = p_user and school_id = p_school and role = p_role;
  return true;
end $$;

/* Take one role away. Returns 'removed', 'last' (it was their only one: delete the login) or 'missing'. */
create or replace function public.member_remove(p_user uuid, p_school uuid, p_role public.user_role) returns text
language plpgsql security definer set search_path = '' as $$
declare v_next record;
begin
  perform 1 from public.schools where id = p_school for update;
  if not exists (select 1 from public.school_members where user_id = p_user and school_id = p_school and role = p_role) then return 'missing'; end if;
  if p_role in ('director', 'school_admin')
     and not exists (select 1 from public.school_members where school_id = p_school and role in ('director', 'school_admin') and (user_id <> p_user or role <> p_role)) then
    raise exception 'last_admin';
  end if;
  select school_id, role, staff_id into v_next from public.school_members
    where user_id = p_user and (school_id <> p_school or role <> p_role) order by (school_id = p_school) desc, created_at limit 1;
  if not found then return 'last'; end if;
  update public.users set school_id = v_next.school_id, role = v_next.role, staff_id = v_next.staff_id
    where id = p_user and school_id = p_school and role = p_role;
  delete from public.school_members where user_id = p_user and school_id = p_school and role = p_role;
  -- No longer a teacher here: not a class teacher or room leader. Gone from the school: not a safety lead either.
  if p_role = 'teacher' then
    update public.classes set class_teacher_id = null where school_id = p_school and class_teacher_id = p_user;
    delete from public.room_leaders where school_id = p_school and user_id = p_user;
  end if;
  if not exists (select 1 from public.school_members where user_id = p_user and school_id = p_school) then
    delete from public.safety_people where school_id = p_school and user_id = p_user;
  end if;
  return 'removed';
end $$;

revoke all on function public.member_switch(uuid, uuid, public.user_role) from public, anon, authenticated;
revoke all on function public.member_update(uuid, uuid, public.user_role, public.user_role, uuid) from public, anon, authenticated;
revoke all on function public.member_remove(uuid, uuid, public.user_role) from public, anon, authenticated;
grant execute on function public.member_switch(uuid, uuid, public.user_role) to service_role;
grant execute on function public.member_update(uuid, uuid, public.user_role, public.user_role, uuid) to service_role;
grant execute on function public.member_remove(uuid, uuid, public.user_role) to service_role;

-- Deleting a school removes the logins working in it. Move people who also belong elsewhere out first, so they
-- keep their login.
create or replace function public.keep_shared_logins() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.users u set school_id = m.school_id, role = m.role, staff_id = m.staff_id
  from (select distinct on (user_id) user_id, school_id, role, staff_id from public.school_members
        where school_id <> old.id order by user_id, created_at) m
  where u.id = m.user_id and u.school_id = old.id;
  return old;
end $$;
drop trigger if exists schools_keep_shared_logins on public.schools;
create trigger schools_keep_shared_logins before delete on public.schools
  for each row execute function public.keep_shared_logins();

-- Trigger functions aren't for calling.
revoke all on function public.check_school_member(), public.keep_super_admin(), public.sync_school_member(), public.keep_shared_logins() from public, anon, authenticated;
