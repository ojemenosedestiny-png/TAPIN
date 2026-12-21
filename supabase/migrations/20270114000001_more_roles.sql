-- School OS step 2, part 1: the accountant, cashier and transport officer, and two job titles.
--
-- A Principal is a school admin with the title "principal"; a Head of department is a teacher with the title
-- "head_of_department". They have the same access as the role, so no access rule changes for them.
-- The accountant, cashier and transport officer only READ what their pages show. Every change they may make goes
-- through the server, which checks their role first (as for every other role).

-- ---------------------------------------------------------------------------
-- Job titles
-- ---------------------------------------------------------------------------
alter table public.school_members add column if not exists title text;
alter table public.school_members drop constraint if exists school_members_title_ok;
alter table public.school_members add constraint school_members_title_ok check (
  title is null
  or (title = 'principal' and role = 'school_admin')
  or (title = 'head_of_department' and role = 'teacher')
);

-- What a membership may be: as in 20270111000002_school_members.sql, plus the three new roles and the titles.
create or replace function public.check_school_member() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_kind text;
begin
  select kind into v_kind from public.schools where id = new.school_id;
  if new.role::text not in ('director', 'school_admin', 'teacher', 'nurse', 'accountant', 'cashier', 'transport') then
    raise exception 'role_not_available'; -- super_admin never; students when their sign-in is built
  end if;
  if exists (select 1 from public.users u where u.id = new.user_id and u.role = 'super_admin') then
    raise exception 'super_admin_has_no_school';
  end if;
  if new.role = 'director' and v_kind is distinct from 'school' then
    raise exception 'directors_are_for_schools';
  end if;
  -- Offices and churches have their admins (and a church its room leaders); the rest belong to schools.
  if (new.role::text in ('nurse', 'accountant', 'cashier', 'transport') or new.title is not null) and v_kind is distinct from 'school' then
    raise exception 'role_is_for_schools';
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

-- ---------------------------------------------------------------------------
-- has_role: is the signed-in person working in one of these roles at this school (now, not in another of their roles)?
-- ---------------------------------------------------------------------------
create or replace function public.has_role(p_school uuid, variadic p_roles text[]) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.users where id = (select auth.uid()) and school_id = p_school and role::text = any (p_roles))
$$;
-- The same, at the school they are working in now.
create or replace function public.has_role(p_role text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.users where id = (select auth.uid()) and school_id is not null and role::text = p_role)
$$;
revoke execute on function public.has_role(uuid, text[]) from public, anon;
revoke execute on function public.has_role(text) from public, anon;
grant execute on function public.has_role(uuid, text[]) to authenticated, service_role;
grant execute on function public.has_role(text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Read access for the new roles: only the tables their pages show. The module switches and two-factor rules
-- (restrictive policies) still apply on top.
-- ---------------------------------------------------------------------------
do $$
declare
  t text;
  r text[];
  plan constant jsonb := jsonb_build_object(
    -- Fees and the tuck shop's money, and TapIn's invoices to the school. Not bank accounts (they hold the full number, encrypted).
    'accountant', jsonb_build_array('fee_terms', 'fee_items', 'fee_bills', 'fee_bill_lines', 'fee_discounts', 'fee_payments', 'parent_payments',
      'wallets', 'ledger_entries', 'ledger_transactions', 'topups', 'payouts', 'sales', 'sale_items', 'devices',
      'invoices', 'invoice_payments', 'students'),
    -- The tuck shop.
    'cashier', jsonb_build_array('wallets', 'sales', 'sale_items', 'payouts', 'devices', 'students'),
    -- Who may collect which child, and who did today.
    'transport', jsonb_build_array('pickup_people', 'pickup_people_students', 'pickup_events', 'pickup_codes', 'guardians', 'student_guardians', 'students')
  );
begin
  for t in select distinct jsonb_array_elements_text(v) from jsonb_each(plan) as e(k, v) loop
    select array_agg(k order by k) into r from jsonb_each(plan) as e(k, v) where v ? t;
    if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = t and column_name = 'school_id') then
      execute format('drop policy if exists %I on public.%I', t || '_job_read', t);
      execute format('create policy %I on public.%I for select to authenticated using (public.has_role(school_id, variadic %L::text[]))', t || '_job_read', t, r);
    else
      raise notice 'skipped %: no school_id', t;
    end if;
  end loop;
end $$;
