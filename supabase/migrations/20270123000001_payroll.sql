-- School OS step 8, part D: payroll and expenses (module payroll; features "payroll" and "expenses").
--  * payroll_settings: each school's pension rule, payslip note, expense categories, who else may see pay.
--  * pay_components: the school's allowances and deductions (Housing, Tax, Loan...): a fixed amount or a % of basic.
--  * staff_pay: each staff member's basic monthly pay, their own amounts, and how they're paid (bank or cash).
--  * payroll_runs, payroll_lines: one run per month: prepared (draft), submitted (locked), approved by the Director,
--    then marked paid. Each line is a snapshot of that month's pay and attendance. TapIn sends no money here.
--  * payslip_links: a private link per payslip, sent by WhatsApp, that expires.
--  * expenses: requests with a receipt, approved by the Director (or the Accountant below a limit), then marked paid.
-- Pay is read by the Director and the Accountant (and school admins only if the Director allows it); a staff member
-- reads their own approved payslips and their own expense requests. Nobody writes from the browser.
--
-- Changes to an existing table, approved: bank_accounts gains the owner 'staff' and a staff_id column, and staff
-- accounts are readable only by those who may see pay. Vendor, parent and school accounts are unchanged.

alter type public.sms_type add value if not exists 'payslip';
alter type public.sms_type add value if not exists 'payroll_approval';

-- ---------------------------------------------------------------------------
-- The features, in their module
-- ---------------------------------------------------------------------------
update public.modules set built = true where key = 'payroll';
insert into public.features (key, name, description, package, status, sort, kinds, module) values
  ('payroll', 'Payroll', 'Salaries, allowances and deductions, a monthly run approved by the Director, payslips and the bank file.',
   'premium', 'live', 140, '{school}', 'payroll'),
  ('expenses', 'Expenses', 'Expense requests with receipts, approved by the Director, and monthly expense reports.',
   'premium', 'live', 141, '{school}', 'payroll')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table if not exists public.payroll_settings (
  school_id            uuid primary key references public.schools (id) on delete cascade,
  pension_on           boolean not null default false,
  pension_employee_bps integer not null default 800 check (pension_employee_bps between 0 and 3000),
  pension_employer_bps integer not null default 1000 check (pension_employer_bps between 0 and 3000),
  payslip_note         text check (length(payslip_note) <= 300),
  expense_categories   text[] not null default array['Stationery', 'Repairs and maintenance', 'Fuel and transport', 'Utilities', 'Food and kitchen', 'Cleaning', 'Events', 'Other'],
  accountant_limit_kobo bigint check (accountant_limit_kobo is null or accountant_limit_kobo between 0 and 100000000000),
  admins_see_pay       boolean not null default false,
  updated_by           uuid references public.users (id) on delete set null,
  updated_at           timestamptz not null default now(),
  check (cardinality(expense_categories) between 1 and 30)
);

create table if not exists public.pay_components (
  id          uuid primary key default gen_random_uuid(),
  school_id   uuid not null references public.schools (id) on delete cascade,
  name        text not null check (length(trim(name)) between 2 and 40),
  kind        text not null check (kind in ('allowance', 'deduction')),
  calc        text not null check (calc in ('fixed', 'percent')),
  default_kobo bigint not null default 0 check (default_kobo between 0 and 10000000000),
  default_bps integer not null default 0 check (default_bps between 0 and 10000),
  sort        integer not null default 0,
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);
create unique index if not exists pay_components_name_uidx on public.pay_components (school_id, lower(name)) where active;
create index if not exists pay_components_school_idx on public.pay_components (school_id);

create table if not exists public.staff_pay (
  staff_id   uuid primary key references public.staff (id) on delete cascade,
  school_id  uuid not null references public.schools (id) on delete cascade,
  basic_kobo bigint not null default 0 check (basic_kobo between 0 and 10000000000),
  items      jsonb not null default '{}'::jsonb check (jsonb_typeof(items) = 'object'), -- component id -> kobo (fixed) or bps (percent)
  method     text not null default 'bank' check (method in ('bank', 'cash')),
  on_payroll boolean not null default true,
  updated_by uuid references public.users (id) on delete set null,
  updated_at timestamptz not null default now()
);
create index if not exists staff_pay_school_idx on public.staff_pay (school_id);

create table if not exists public.payroll_runs (
  id              uuid primary key default gen_random_uuid(),
  school_id       uuid not null references public.schools (id) on delete cascade,
  month           date not null check (extract(day from month) = 1),
  status          text not null default 'draft' check (status in ('draft', 'submitted', 'approved', 'paid', 'cancelled')),
  staff_count     integer not null default 0,
  gross_kobo      bigint not null default 0,
  deductions_kobo bigint not null default 0,
  net_kobo        bigint not null default 0,
  employer_kobo   bigint not null default 0,
  attendance_from date,
  attendance_to   date,
  prepared_by     uuid references public.users (id) on delete set null,
  submitted_by    uuid references public.users (id) on delete set null,
  submitted_at    timestamptz,
  approved_by     uuid references public.users (id) on delete set null,
  approved_at     timestamptz,
  returned_note   text check (length(returned_note) <= 500),
  paid_by         uuid references public.users (id) on delete set null,
  paid_at         timestamptz,
  payslips_sent_at timestamptz,
  created_at      timestamptz not null default now(),
  check ((status in ('approved', 'paid')) = (approved_at is not null)),
  check ((status = 'paid') = (paid_at is not null))
);
create unique index if not exists payroll_runs_month_uidx on public.payroll_runs (school_id, month) where status <> 'cancelled';
create index if not exists payroll_runs_school_idx on public.payroll_runs (school_id, month desc);

create table if not exists public.payroll_lines (
  id              uuid primary key default gen_random_uuid(),
  run_id          uuid not null references public.payroll_runs (id) on delete cascade,
  school_id       uuid not null references public.schools (id) on delete cascade,
  staff_id        uuid references public.staff (id) on delete set null, -- kept as history (with the name) if the staff member is removed
  staff_name      text not null,
  basic_kobo      bigint not null check (basic_kobo >= 0),
  items           jsonb not null default '[]'::jsonb check (jsonb_typeof(items) = 'array'),       -- [{name, kind, kobo}]
  adjustments     jsonb not null default '[]'::jsonb check (jsonb_typeof(adjustments) = 'array'), -- [{label, kind, kobo}]
  gross_kobo      bigint not null check (gross_kobo >= 0),
  deductions_kobo bigint not null check (deductions_kobo >= 0),
  net_kobo        bigint not null,
  employer_pension_kobo bigint not null default 0 check (employer_pension_kobo >= 0),
  attendance      jsonb not null default '{}'::jsonb,
  method          text not null check (method in ('bank', 'cash')),
  bank_name       text,
  account_last4   text check (account_last4 ~ '^[0-9]{4}$'),
  bank_account_id uuid references public.bank_accounts (id) on delete set null,
  created_at      timestamptz not null default now(),
  unique (run_id, staff_id),
  check (net_kobo = gross_kobo - deductions_kobo)
);
create index if not exists payroll_lines_run_idx on public.payroll_lines (run_id);
create index if not exists payroll_lines_staff_idx on public.payroll_lines (staff_id);
create index if not exists payroll_lines_school_idx on public.payroll_lines (school_id);
create index if not exists payroll_lines_bank_idx on public.payroll_lines (bank_account_id);

create table if not exists public.payslip_links (
  id         uuid primary key default gen_random_uuid(),
  line_id    uuid not null references public.payroll_lines (id) on delete cascade,
  school_id  uuid not null references public.schools (id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null,
  opened_at  timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists payslip_links_line_idx on public.payslip_links (line_id);
create index if not exists payslip_links_school_idx on public.payslip_links (school_id);

create table if not exists public.expenses (
  id            uuid primary key default gen_random_uuid(),
  school_id     uuid not null references public.schools (id) on delete cascade,
  requested_by  uuid references public.users (id) on delete set null,
  staff_id      uuid references public.staff (id) on delete set null,
  spent_on      date not null,
  category      text not null check (length(trim(category)) between 2 and 40),
  amount_kobo   bigint not null check (amount_kobo between 1 and 100000000000),
  description   text not null check (length(trim(description)) between 3 and 500),
  receipt_path  text check (receipt_path is null or receipt_path like school_id::text || '/%'),
  receipt_name  text check (length(receipt_name) <= 120),
  status        text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'paid', 'cancelled')),
  decided_by    uuid references public.users (id) on delete set null,
  decided_at    timestamptz,
  decision_note text check (length(decision_note) <= 300),
  paid_by       uuid references public.users (id) on delete set null,
  paid_at       timestamptz,
  paid_method   text check (paid_method in ('cash', 'transfer', 'other')),
  created_at    timestamptz not null default now(),
  check ((status in ('approved', 'rejected', 'paid')) = (decided_at is not null)),
  check ((status = 'paid') = (paid_at is not null and paid_method is not null))
);
create index if not exists expenses_school_idx on public.expenses (school_id, spent_on desc);
create index if not exists expenses_requested_idx on public.expenses (requested_by);
create index if not exists expenses_staff_idx on public.expenses (staff_id);
create index if not exists expenses_decided_idx on public.expenses (decided_by);
create index if not exists expenses_paid_by_idx on public.expenses (paid_by);
create index if not exists payroll_settings_by_idx on public.payroll_settings (updated_by);
create index if not exists staff_pay_by_idx on public.staff_pay (updated_by);
create index if not exists payroll_runs_people_idx on public.payroll_runs (prepared_by, submitted_by, approved_by, paid_by);

-- ---------------------------------------------------------------------------
-- Staff bank accounts, in the existing table
-- ---------------------------------------------------------------------------
alter table public.bank_accounts add column if not exists staff_id uuid references public.staff (id) on delete cascade;
alter table public.bank_accounts drop constraint if exists bank_accounts_owner_check;
alter table public.bank_accounts add constraint bank_accounts_owner_check check (owner in ('vendor', 'guardian', 'school', 'staff'));
alter table public.bank_accounts drop constraint if exists bank_accounts_staff_owner;
alter table public.bank_accounts add constraint bank_accounts_staff_owner check ((owner = 'staff') = (staff_id is not null));
create unique index if not exists bank_accounts_staff_active_uidx on public.bank_accounts (staff_id) where owner = 'staff' and status = 'active';
create index if not exists bank_accounts_staff_idx on public.bank_accounts (staff_id);

-- ---------------------------------------------------------------------------
-- Who may see pay
-- ---------------------------------------------------------------------------
create or replace function public.payroll_reader(p_school uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.users u
    where u.id = (select auth.uid()) and u.school_id = p_school
      and (u.role in ('director', 'accountant')
           or (u.role = 'school_admin' and coalesce((select s.admins_see_pay from public.payroll_settings s where s.school_id = p_school), false)))
  )
$$;
revoke execute on function public.payroll_reader(uuid) from public, anon;
grant execute on function public.payroll_reader(uuid) to authenticated, service_role;

-- A staff member's own approved payslip lines.
create or replace function public.own_payslip(p_run uuid, p_staff uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.users u where u.id = (select auth.uid()) and u.staff_id = p_staff)
     and exists (select 1 from public.payroll_runs r where r.id = p_run and r.status in ('approved', 'paid'))
$$;
revoke execute on function public.own_payslip(uuid, uuid) from public, anon;
grant execute on function public.own_payslip(uuid, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Integrity: no references across schools, locks, and who may approve
-- ---------------------------------------------------------------------------
create or replace function public.check_payroll_refs()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'staff_pay' then
    if not exists (select 1 from public.staff where id = new.staff_id and school_id = new.school_id) then raise exception 'cross_school'; end if;
  elsif tg_table_name = 'payroll_lines' then
    if (new.staff_id is not null and not exists (select 1 from public.staff where id = new.staff_id and school_id = new.school_id))
       or not exists (select 1 from public.payroll_runs where id = new.run_id and school_id = new.school_id) then raise exception 'cross_school'; end if;
    if new.bank_account_id is not null and not exists (select 1 from public.bank_accounts where id = new.bank_account_id and staff_id = new.staff_id) then
      raise exception 'cross_school';
    end if;
  elsif tg_table_name = 'expenses' then
    if new.staff_id is not null and not exists (select 1 from public.staff where id = new.staff_id and school_id = new.school_id) then raise exception 'cross_school'; end if;
  elsif tg_table_name = 'payslip_links' then
    if not exists (select 1 from public.payroll_lines where id = new.line_id and school_id = new.school_id) then raise exception 'cross_school'; end if;
  elsif tg_table_name = 'bank_accounts' then
    if new.staff_id is not null and not exists (select 1 from public.staff where id = new.staff_id and school_id = new.school_id) then raise exception 'cross_school'; end if;
  end if;
  return new;
end $$;

drop trigger if exists staff_pay_refs on public.staff_pay;
create trigger staff_pay_refs before insert or update on public.staff_pay for each row execute function public.check_payroll_refs();
drop trigger if exists payroll_lines_refs on public.payroll_lines;
create trigger payroll_lines_refs before insert or update on public.payroll_lines for each row execute function public.check_payroll_refs();
drop trigger if exists expenses_refs on public.expenses;
create trigger expenses_refs before insert or update on public.expenses for each row execute function public.check_payroll_refs();
drop trigger if exists payslip_links_refs on public.payslip_links;
create trigger payslip_links_refs before insert or update on public.payslip_links for each row execute function public.check_payroll_refs();
drop trigger if exists bank_accounts_staff_refs on public.bank_accounts;
create trigger bank_accounts_staff_refs before insert or update of staff_id, school_id on public.bank_accounts
  for each row when (new.staff_id is not null) execute function public.check_payroll_refs();

-- Lines change only while their run is a draft. Allowed anyway: the run or the whole school being deleted, and the
-- staff member or their bank account being removed (the line keeps its snapshot).
create or replace function public.payroll_lines_lock()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_status text; v public.payroll_lines;
begin
  select r.status into v_status from public.payroll_runs r
  where r.id = coalesce(new.run_id, old.run_id) and exists (select 1 from public.schools s where s.id = r.school_id);
  if not found or v_status = 'draft' then return coalesce(new, old); end if;
  if tg_op = 'UPDATE' then
    v := new;
    if v.staff_id is null then v.staff_id := old.staff_id; end if;
    if v.bank_account_id is null then v.bank_account_id := old.bank_account_id; end if;
    if row(v.*) is not distinct from row(old.*) then return new; end if;
  end if;
  raise exception 'run_locked';
end $$;
drop trigger if exists payroll_lines_lock on public.payroll_lines;
create trigger payroll_lines_lock before insert or update or delete on public.payroll_lines for each row execute function public.payroll_lines_lock();

-- The run's totals always come from its lines.
create or replace function public.payroll_run_totals()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_run uuid := coalesce(new.run_id, old.run_id);
begin
  update public.payroll_runs r set
    staff_count = t.n, gross_kobo = t.g, deductions_kobo = t.d, net_kobo = t.net, employer_kobo = t.e
  from (select count(*)::int n, coalesce(sum(gross_kobo), 0) g, coalesce(sum(deductions_kobo), 0) d, coalesce(sum(net_kobo), 0) net,
               coalesce(sum(employer_pension_kobo), 0) e
        from public.payroll_lines where run_id = v_run) t
  where r.id = v_run and exists (select 1 from public.schools s where s.id = r.school_id);
  return null;
end $$;
drop trigger if exists payroll_run_totals on public.payroll_lines;
create trigger payroll_run_totals after insert or update or delete on public.payroll_lines for each row execute function public.payroll_run_totals();

-- Runs move draft -> submitted -> approved (by the Director) -> paid; submitted can go back to draft; a draft can be cancelled.
create or replace function public.payroll_run_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.school_id <> old.school_id or new.month <> old.month then raise exception 'run_locked'; end if;
  if new.status is distinct from old.status then
    if not ((old.status = 'draft' and new.status in ('submitted', 'cancelled'))
         or (old.status = 'submitted' and new.status in ('draft', 'approved'))
         or (old.status = 'approved' and new.status = 'paid')) then
      raise exception 'bad_transition';
    end if;
    if new.status = 'submitted' and not exists (select 1 from public.payroll_lines where run_id = new.id) then raise exception 'empty_run'; end if;
    if new.status = 'approved' and not exists (
      select 1 from public.users u where u.id = new.approved_by and u.school_id = new.school_id and u.role = 'director'
      union all
      select 1 from public.school_members m where m.user_id = new.approved_by and m.school_id = new.school_id and m.role = 'director'
    ) then raise exception 'not_director'; end if;
  elsif old.status <> 'draft' and (new.staff_count, new.gross_kobo, new.deductions_kobo, new.net_kobo, new.employer_kobo)
        is distinct from (old.staff_count, old.gross_kobo, old.deductions_kobo, old.net_kobo, old.employer_kobo) then
    raise exception 'run_locked';
  end if;
  return new;
end $$;
drop trigger if exists payroll_run_guard on public.payroll_runs;
create trigger payroll_run_guard before update on public.payroll_runs for each row execute function public.payroll_run_guard();

-- Expenses: pending -> approved | rejected | cancelled; approved -> paid. The Director decides, or the Accountant up to the limit.
create or replace function public.expense_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_role text; v_limit bigint;
begin
  if tg_op = 'UPDATE' then
    if new.school_id <> old.school_id then raise exception 'cross_school'; end if;
    if old.status <> 'pending' and (new.amount_kobo, new.category, new.spent_on, new.description, new.receipt_path)
       is distinct from (old.amount_kobo, old.category, old.spent_on, old.description, old.receipt_path) then raise exception 'expense_locked'; end if;
    if new.status is distinct from old.status and not ((old.status = 'pending' and new.status in ('approved', 'rejected', 'cancelled'))
         or (old.status = 'approved' and new.status = 'paid')) then raise exception 'bad_transition'; end if;
  end if;
  if new.status in ('approved', 'rejected') and (tg_op = 'INSERT' or old.status = 'pending') then
    select u.role::text into v_role from public.users u where u.id = new.decided_by and u.school_id = new.school_id;
    if v_role is null then
      select m.role::text into v_role from public.school_members m where m.user_id = new.decided_by and m.school_id = new.school_id;
    end if;
    select accountant_limit_kobo into v_limit from public.payroll_settings where school_id = new.school_id;
    if not coalesce(v_role = 'director' or (v_role = 'accountant' and v_limit is not null and new.amount_kobo <= v_limit), false) then
      raise exception 'not_approver';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists expense_guard on public.expenses;
create trigger expense_guard before insert or update on public.expenses for each row execute function public.expense_guard();

-- Staff attendance for a period, for one school (the payroll run's snapshot). Same counting as staff_summary.
create or replace function public.payroll_attendance(p_school uuid, p_from date, p_to date)
returns table (staff_id uuid, school_days integer, present integer, late integer, absent integer)
language sql stable security definer set search_path = '' as $$
  with s as (
    select id, timezone, resumption_time, (now() at time zone timezone) as local_now from public.schools where id = p_school
  ),
  days as (
    select d::date as date
    from s, generate_series(p_from, least(p_to, s.local_now::date), interval '1 day') d
    where extract(isodow from d) < 6
      and not exists (select 1 from public.school_calendar c where c.school_id = s.id and c.date = d::date and c.is_holiday)
  ),
  rows as (
    select st.id as staff_id, days.date, a.sign_in_at, (a.sign_in_at at time zone s.timezone)::time as arrived, s.resumption_time
    from public.staff st cross join days cross join s
    left join public.attendance a on a.holder_type = 'staff' and a.holder_id = st.id and a.date = days.date
    where st.school_id = s.id and st.status = 'active' and days.date >= (st.created_at at time zone s.timezone)::date
  )
  select staff_id, count(*)::int, count(*) filter (where sign_in_at is not null)::int,
         count(*) filter (where date_trunc('minute', arrived) > resumption_time)::int, count(*) filter (where sign_in_at is null)::int
  from rows group by staff_id
$$;
revoke execute on function public.payroll_attendance(uuid, date, date) from public, anon, authenticated;
grant execute on function public.payroll_attendance(uuid, date, date) to service_role;

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------
do $$
declare
  t text;
  v_pay text := 'school_id in (select public.schools_with(variadic array[''payroll''])) or (select public.is_super_admin())';
  v_exp text := 'school_id in (select public.schools_with(variadic array[''expenses''])) or (select public.is_super_admin())';
  v_check text;
begin
  foreach t in array array['payroll_settings', 'pay_components', 'staff_pay', 'payroll_runs', 'payroll_lines', 'payslip_links', 'expenses'] loop
    v_check := case when t = 'expenses' then v_exp else v_pay end;
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke insert, update, delete, truncate on public.%I from authenticated', t);
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format('drop policy if exists mfa_required on public.%I', t);
    execute format('create policy mfa_required on public.%I as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok())', t);
    execute format('drop policy if exists module_on on public.%I', t);
    execute format('create policy module_on on public.%I as restrictive for all to authenticated using (%s) with check (%s)', t, v_check, v_check);
  end loop;
end $$;

-- Payslip links: the server only (no select policy at all).
revoke select on public.payslip_links from authenticated;

create policy payroll_settings_select on public.payroll_settings for select to authenticated using (public.payroll_reader(school_id));
create policy pay_components_select on public.pay_components for select to authenticated using (public.payroll_reader(school_id));
create policy staff_pay_select on public.staff_pay for select to authenticated using (public.payroll_reader(school_id));
create policy payroll_runs_select on public.payroll_runs for select to authenticated using (public.payroll_reader(school_id));
create policy payroll_lines_select on public.payroll_lines for select to authenticated
  using (public.payroll_reader(school_id) or public.own_payslip(run_id, staff_id));
create policy expenses_select on public.expenses for select to authenticated
  using (public.payroll_reader(school_id) or requested_by = (select auth.uid()));

-- Staff bank accounts: only for those who may see pay (vendor, parent and school accounts as before).
drop policy if exists bank_accounts_staff_private on public.bank_accounts;
create policy bank_accounts_staff_private on public.bank_accounts as restrictive for select to authenticated
  using (owner <> 'staff' or public.payroll_reader(school_id) or (select public.is_super_admin()));

-- ---------------------------------------------------------------------------
-- Receipts: a private bucket. Only the server reads and writes it.
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('expenses', 'expenses', false, 5242880, array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
on conflict (id) do nothing;
