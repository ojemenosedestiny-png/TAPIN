-- Fees phase 9a (feature "fees"): terms, class fees and extras, discounts, bills and payments recorded by the office.
-- Online payment through OPay (9b) and payouts to the school (9c) build on these tables.
--
-- A school sets up a term (name and due date), the fees for each class (tuition) and any extras (bus, PTA levy...) for
-- every class or one class, and per-child discounts (siblings, staff children). "Create bills" makes one bill per
-- active child with its lines. Totals are kept by fee_bill_refresh(), from the lines and the paid payments, so they
-- can never drift. Parents may pay any amount; a bill is paid when nothing is outstanding.
-- Only school admins can see fees. Everything is written by the server.

create table if not exists public.fee_terms (
  id          uuid primary key default gen_random_uuid(),
  school_id   uuid not null references public.schools (id) on delete cascade,
  name        text not null check (length(trim(name)) between 2 and 80),
  due_on      date not null,
  reminders   boolean not null default true,
  issued_at   timestamptz,             -- when bills were first created
  created_by  uuid references public.users (id) on delete set null,
  created_at  timestamptz not null default now(),
  unique (school_id, name)
);
create index if not exists fee_terms_school on public.fee_terms (school_id, due_on desc);

create table if not exists public.fee_items (
  id          uuid primary key default gen_random_uuid(),
  school_id   uuid not null references public.schools (id) on delete cascade,
  term_id     uuid not null references public.fee_terms (id) on delete cascade,
  class_id    uuid references public.classes (id) on delete cascade,   -- null: every class
  kind        text not null check (kind in ('tuition', 'extra')),       -- discounts apply to tuition only
  label       text not null check (length(trim(label)) between 2 and 80),
  amount_kobo bigint not null check (amount_kobo between 1 and 100000000000),
  created_at  timestamptz not null default now()
);
create index if not exists fee_items_term on public.fee_items (term_id);

-- A standing discount for a child, used each time bills are created: a percentage or a fixed amount off tuition.
create table if not exists public.fee_discounts (
  id          uuid primary key default gen_random_uuid(),
  school_id   uuid not null references public.schools (id) on delete cascade,
  student_id  uuid not null unique references public.students (id) on delete cascade,
  percent     integer check (percent between 1 and 100),
  amount_kobo bigint check (amount_kobo between 1 and 100000000000),
  reason      text not null check (length(trim(reason)) between 2 and 80),
  created_at  timestamptz not null default now(),
  check ((percent is null) <> (amount_kobo is null))
);

create table if not exists public.fee_bills (
  id          uuid primary key default gen_random_uuid(),
  school_id   uuid not null references public.schools (id) on delete cascade,
  term_id     uuid not null references public.fee_terms (id) on delete cascade,
  student_id  uuid not null references public.students (id) on delete cascade,
  class_id    uuid references public.classes (id) on delete set null,   -- the class when billed
  code        text not null unique check (code ~ '^[0-9a-f]{16}$'),  -- the parent's pay link (9b)
  total_kobo  bigint not null default 0 check (total_kobo >= 0),
  paid_kobo   bigint not null default 0 check (paid_kobo >= 0),
  status      text not null default 'open' check (status in ('open', 'paid', 'cancelled')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (term_id, student_id)
);
create index if not exists fee_bills_school on public.fee_bills (school_id, term_id, status);
create index if not exists fee_bills_student on public.fee_bills (student_id);

-- Charges are positive; discounts negative. A bill's total is the sum of its lines (never below zero).
create table if not exists public.fee_bill_lines (
  id          bigint generated always as identity primary key,
  bill_id     uuid not null references public.fee_bills (id) on delete cascade,
  school_id   uuid not null references public.schools (id) on delete cascade,
  kind        text not null check (kind in ('tuition', 'extra', 'discount', 'adjustment')),
  label       text not null check (length(trim(label)) between 2 and 80),
  amount_kobo bigint not null check (amount_kobo <> 0 and abs(amount_kobo) <= 100000000000),
  created_by  uuid references public.users (id) on delete set null,
  created_at  timestamptz not null default now(),
  check (kind <> 'discount' or amount_kobo < 0),
  check (kind not in ('tuition', 'extra') or amount_kobo > 0)
);
create index if not exists fee_bill_lines_bill on public.fee_bill_lines (bill_id);

-- Payments: by the office (cash, bank transfer, POS) now; online through OPay in 9b.
create table if not exists public.fee_payments (
  id             uuid primary key default gen_random_uuid(),
  school_id      uuid not null references public.schools (id) on delete cascade,
  bill_id        uuid not null references public.fee_bills (id) on delete cascade,
  student_id     uuid not null references public.students (id) on delete cascade,
  guardian_id    uuid references public.guardians (id) on delete set null,
  method         text not null check (method in ('opay', 'cash', 'bank', 'pos')),
  reference      text not null unique check (length(reference) between 6 and 100),
  amount_kobo    bigint not null check (amount_kobo between 1 and 100000000000),
  status         text not null check (status in ('pending', 'paid', 'failed', 'cancelled', 'expired', 'void')),
  paid_at        timestamptz,
  note           text check (note is null or length(note) <= 200),
  recorded_by    uuid references public.users (id) on delete set null,
  voided_by      uuid references public.users (id) on delete set null,
  voided_at      timestamptz,
  created_at     timestamptz not null default now(),
  check ((status = 'paid') = (paid_at is not null) or status = 'void'),
  check ((status = 'void') = (voided_at is not null)),
  check (method = 'opay' or status in ('paid', 'void'))
);
create index if not exists fee_payments_bill on public.fee_payments (bill_id, status);
create index if not exists fee_payments_school on public.fee_payments (school_id, created_at desc);

-- Child records must belong to the same school as the bill (the server checks too).
create or replace function public.check_fee_refs() returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_table_name = 'fee_items' then
    if not exists (select 1 from public.fee_terms where id = new.term_id and school_id = new.school_id)
       or (new.class_id is not null and not exists (select 1 from public.classes where id = new.class_id and school_id = new.school_id)) then
      raise exception 'fee item belongs to another school';
    end if;
  elsif tg_table_name = 'fee_discounts' then
    if not exists (select 1 from public.students where id = new.student_id and school_id = new.school_id) then raise exception 'student belongs to another school'; end if;
  elsif tg_table_name = 'fee_bill_lines' then
    if not exists (select 1 from public.fee_bills where id = new.bill_id and school_id = new.school_id) then raise exception 'bill belongs to another school'; end if;
  elsif tg_table_name = 'fee_payments' then
    if not exists (select 1 from public.fee_bills where id = new.bill_id and school_id = new.school_id and student_id = new.student_id) then
      raise exception 'bill belongs to another school';
    end if;
  end if;
  return new;
end;
$$;
drop trigger if exists fee_items_refs on public.fee_items;
create trigger fee_items_refs before insert or update on public.fee_items for each row execute function public.check_fee_refs();
drop trigger if exists fee_discounts_refs on public.fee_discounts;
create trigger fee_discounts_refs before insert or update on public.fee_discounts for each row execute function public.check_fee_refs();
drop trigger if exists fee_bill_lines_refs on public.fee_bill_lines;
create trigger fee_bill_lines_refs before insert or update on public.fee_bill_lines for each row execute function public.check_fee_refs();
drop trigger if exists fee_payments_refs on public.fee_payments;
create trigger fee_payments_refs before insert or update on public.fee_payments for each row execute function public.check_fee_refs();

-- Recomputes a bill's total and paid amount from its lines and payments, and its status. Locks the bill.
create or replace function public.fee_bill_refresh(p_bill uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_total bigint; v_paid bigint; v_status text;
begin
  select status into v_status from public.fee_bills where id = p_bill for update;
  if not found then return; end if;
  select greatest(coalesce(sum(amount_kobo), 0), 0) into v_total from public.fee_bill_lines where bill_id = p_bill;
  select coalesce(sum(amount_kobo), 0) into v_paid from public.fee_payments where bill_id = p_bill and status = 'paid';
  update public.fee_bills set total_kobo = v_total, paid_kobo = v_paid, updated_at = now(),
    status = case when v_status = 'cancelled' then 'cancelled' when v_paid >= v_total then 'paid' else 'open' end
  where id = p_bill;
end;
$$;

create or replace function public.fee_refresh_trigger() returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform public.fee_bill_refresh(coalesce(new.bill_id, old.bill_id));
  if tg_op = 'UPDATE' and new.bill_id <> old.bill_id then perform public.fee_bill_refresh(old.bill_id); end if;
  return null;
end;
$$;
drop trigger if exists fee_bill_lines_refresh on public.fee_bill_lines;
create trigger fee_bill_lines_refresh after insert or update or delete on public.fee_bill_lines for each row execute function public.fee_refresh_trigger();
drop trigger if exists fee_payments_refresh on public.fee_payments;
create trigger fee_payments_refresh after insert or update or delete on public.fee_payments for each row execute function public.fee_refresh_trigger();

-- Creates a bill for every active child in the term's school who doesn't have one yet: their class's tuition and
-- extras, less their discount (off tuition, never below zero). Returns how many bills were made.
create or replace function public.fee_issue_bills(p_term uuid, p_actor uuid default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  t record; st record; v_bill uuid; v_tuition bigint; v_off bigint; v_count integer := 0;
begin
  select * into t from public.fee_terms where id = p_term for update;
  if not found then raise exception 'term not found'; end if;
  for st in
    select s.id, s.class_id, d.percent, d.amount_kobo as off_kobo, d.reason
    from public.students s left join public.fee_discounts d on d.student_id = s.id
    where s.school_id = t.school_id and s.status = 'active'
      and not exists (select 1 from public.fee_bills b where b.term_id = t.id and b.student_id = s.id)
      and exists (select 1 from public.fee_items i where i.term_id = t.id and (i.class_id is null or i.class_id = s.class_id))
  loop
    insert into public.fee_bills (school_id, term_id, student_id, class_id, code)
    values (t.school_id, t.id, st.id, st.class_id,
            substr(replace(gen_random_uuid()::text, '-', ''), 1, 12) || substr(replace(gen_random_uuid()::text, '-', ''), 1, 4))
    on conflict (term_id, student_id) do nothing
    returning id into v_bill;
    continue when v_bill is null;
    insert into public.fee_bill_lines (bill_id, school_id, kind, label, amount_kobo, created_by)
    select v_bill, t.school_id, i.kind, i.label, i.amount_kobo, p_actor
    from public.fee_items i where i.term_id = t.id and (i.class_id is null or i.class_id = st.class_id)
    order by i.kind desc, i.created_at;
    select coalesce(sum(i.amount_kobo), 0) into v_tuition
    from public.fee_items i where i.term_id = t.id and i.kind = 'tuition' and (i.class_id is null or i.class_id = st.class_id);
    v_off := least(v_tuition, coalesce(st.off_kobo, (v_tuition * coalesce(st.percent, 0)) / 100));
    if v_off > 0 then
      insert into public.fee_bill_lines (bill_id, school_id, kind, label, amount_kobo, created_by)
      values (v_bill, t.school_id, 'discount', left('Discount: ' || st.reason, 80), -v_off, p_actor);
    end if;
    v_count := v_count + 1;
  end loop;
  update public.fee_terms set issued_at = coalesce(issued_at, now()) where id = t.id and v_count > 0;
  return v_count;
end;
$$;

revoke execute on function public.fee_bill_refresh(uuid), public.fee_issue_bills(uuid, uuid) from public, anon, authenticated;
grant execute on function public.fee_bill_refresh(uuid), public.fee_issue_bills(uuid, uuid) to service_role;

-- Access: school admins read; only the server writes.
do $$
declare t text;
begin
  foreach t in array array['fee_terms', 'fee_items', 'fee_discounts', 'fee_bills', 'fee_bill_lines', 'fee_payments'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke insert, update, delete on public.%I from authenticated', t);
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_school_admin(school_id))', t || '_select', t);
    execute format('drop policy if exists mfa_required on public.%I', t);
    execute format('create policy mfa_required on public.%I as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok())', t);
  end loop;
end $$;
