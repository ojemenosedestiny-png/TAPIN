-- Scale: the row rules (RLS policies) and the feature check, for schools with thousands of students.
--
-- Measured on a 5,000-student school: reading today's 4,800 sign-ins took 1.3 ms without the row rules and 703 ms
-- with them, because each rule called its checks (mfa_ok(), is_school_admin(school_id), ...) once per row.
--
-- 1. Three helpers return "the schools I'm an admin of / a member of / have one of these roles at". A rule then asks
--    "is this row's school in that list", and the list is worked out once per query.
-- 2. Every policy in the public schema is rewritten mechanically:
--      mfa_ok()                    -> (SELECT public.mfa_ok())
--      is_super_admin()            -> (SELECT public.is_super_admin())
--      current_school_id()         -> (SELECT public.current_school_id())
--      is_school_admin(x)          -> COALESCE((x IN (SELECT public.admin_school_ids())), false)
--      is_school_member(x)         -> COALESCE((x IN (SELECT public.member_school_ids())), false)
--      has_role(x, VARIADIC roles) -> COALESCE((x IN (SELECT public.role_school_ids(VARIADIC roles))), false)
--    Each gives exactly the same answer as before (no row, a null school, several roles), so who sees what is unchanged.
--    Calls that are already wrapped in a SELECT are left alone.
-- 3. school_has_feature() works out the one feature asked for, instead of every feature and module of the school.
-- 4. An index on cards.holder_id: the student list looks up each child's card by holder alone, and the existing
--    (holder_type, holder_id) index could only be scanned whole for that (0.15 ms a child, 770 ms for 5,000).

-- ---------------------------------------------------------------------------------------------------------------
-- 1. The helpers (same rules as is_school_admin / is_school_member / has_role)
-- ---------------------------------------------------------------------------------------------------------------
create or replace function public.admin_school_ids()
returns setof uuid language sql stable security definer set search_path = '' as $$
  select school_id from public.users
  where id = auth.uid() and role in ('school_admin', 'director') and school_id is not null
$$;

create or replace function public.member_school_ids()
returns setof uuid language sql stable security definer set search_path = '' as $$
  select school_id from public.users where id = auth.uid() and school_id is not null
$$;

create or replace function public.role_school_ids(variadic p_roles text[])
returns setof uuid language sql stable security definer set search_path = '' as $$
  select school_id from public.users
  where id = (select auth.uid()) and school_id is not null and role::text = any (p_roles)
$$;

revoke execute on function public.admin_school_ids() from public, anon;
revoke execute on function public.member_school_ids() from public, anon;
revoke execute on function public.role_school_ids(text[]) from public, anon;
grant execute on function public.admin_school_ids() to authenticated, service_role;
grant execute on function public.member_school_ids() to authenticated, service_role;
grant execute on function public.role_school_ids(text[]) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- 2. The policies
-- ---------------------------------------------------------------------------------------------------------------
create or replace function pg_temp.scale_rule(e text) returns text language plpgsql immutable as $f$
declare
  arg constant text := '([a-z_][a-z0-9_]*(?:\.[a-z_][a-z0-9_]*)?)';
  roles constant text := '(''[^'']*''::text\[\]|ARRAY\[[^\]]*\])';
  -- not part of a longer name, and not already the first thing in a SELECT
  free constant text := '(?<![A-Za-z0-9_.])(?<!SELECT )(?<!SELECT public\.)(?:public\.)?';
begin
  if e is null then return null; end if;
  e := regexp_replace(e, free || 'mfa_ok\(\)', '( SELECT public.mfa_ok())', 'g');
  e := regexp_replace(e, free || 'is_super_admin\(\)', '( SELECT public.is_super_admin())', 'g');
  e := regexp_replace(e, free || 'current_school_id\(\)', '( SELECT public.current_school_id())', 'g');
  e := regexp_replace(e, free || 'is_school_admin\(' || arg || '\)', 'COALESCE((\1 IN ( SELECT public.admin_school_ids())), false)', 'g');
  e := regexp_replace(e, free || 'is_school_member\(' || arg || '\)', 'COALESCE((\1 IN ( SELECT public.member_school_ids())), false)', 'g');
  e := regexp_replace(e, free || 'has_role\(' || arg || ', VARIADIC ' || roles || '\)', 'COALESCE((\1 IN ( SELECT public.role_school_ids(VARIADIC \2))), false)', 'g');
  return e;
end;
$f$;

do $$
declare
  p record;
  q text;
  c text;
  n integer := 0;
begin
  for p in select schemaname, tablename, policyname, cmd, qual, with_check from pg_policies where schemaname = 'public' loop
    q := pg_temp.scale_rule(p.qual);
    c := pg_temp.scale_rule(p.with_check);
    if q is distinct from p.qual then
      execute format('alter policy %I on %I.%I using (%s)', p.policyname, p.schemaname, p.tablename, q);
    end if;
    if c is distinct from p.with_check then
      execute format('alter policy %I on %I.%I with check (%s)', p.policyname, p.schemaname, p.tablename, c);
    end if;
    if q is distinct from p.qual or c is distinct from p.with_check then n := n + 1; end if;
  end loop;
  raise notice 'policies rewritten: %', n;
  -- Nothing per-row is left behind.
  if exists (select 1 from pg_policies where schemaname = 'public'
             and (pg_temp.scale_rule(qual) is distinct from qual or pg_temp.scale_rule(with_check) is distinct from with_check)) then
    raise exception 'a policy still calls a check per row';
  end if;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- 3. One feature, not the whole table (same rules as school_access)
-- ---------------------------------------------------------------------------------------------------------------
create or replace function public.school_has_feature(p_school uuid, p_feature text)
returns boolean language sql stable security definer set search_path = '' as $$
  with s as (
    select sc.id, sc.kind, sc.status = 'suspended' as suspended, sp.sort, (now() at time zone sc.timezone)::date as today
    from public.schools sc join public.packages sp on sp.key = sc.plan
    where sc.id = p_school
  )
  select coalesce((
    select (ft.keeps_when_suspended or not s.suspended)
      and s.kind = any (ft.kinds)
      and coalesce(m.switched, true)
      and coalesce(o.enabled,
                   case when m.switched and not m.in_package then true end,
                   fp.sort <= s.sort and coalesce(m.in_package, true))
    from s
    join public.features ft on ft.key = p_feature
    join public.packages fp on fp.key = ft.package
    left join lateral (
      select mp.sort <= s.sort as in_package,
             case when md.built then sm.enabled else false end as switched
      from public.modules md
      join public.packages mp on mp.key = md.package
      left join public.school_modules sm on sm.school_id = s.id and sm.module = md.key
        and (sm.starts_on is null or sm.starts_on <= s.today) and (sm.ends_on is null or sm.ends_on >= s.today)
      where md.key = ft.module and s.kind = 'school'
    ) m on true
    left join public.school_features o on o.school_id = s.id and o.feature = ft.key
  ), false)
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- 4. A child's card, by holder
-- ---------------------------------------------------------------------------------------------------------------
create index if not exists cards_holder_id_idx on public.cards (holder_id);
