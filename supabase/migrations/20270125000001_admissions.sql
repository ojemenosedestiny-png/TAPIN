-- School OS step 8, part F: admissions (module admissions; feature "admissions").
--  * admission_settings: open or closed, the form fee, which classes take applications, the documents asked for, and
--    the admission number pattern (a prefix and a running number).
--  * admission_applications: a family's application, from the public form on the school's TapIn address
--    (<school>.tapinsafe.app/apply). Unpaid until the form fee is paid (or waived, or the form is free); then the
--    office sees it, may schedule an entrance test or interview, and accepts or declines.
--  * admission_documents: files the family uploads (birth certificate, last report...), in the private "admissions"
--    storage bucket. Only the server reads and writes them.
--  * admission_payments: the form fee through OPay. When OPay confirms (asked directly, signed), the ledger moves the
--    money from the school's clearing wallet to its school_fees wallet under "adm:<reference>", so it counts once, and
--    it is paid out with the school's fees.
-- On acceptance, one database function does everything at once: the student record (with the next admission number),
-- the parent (matched by phone, or new) and their link to the child, and the first bill for the chosen term.
-- Read by the Director and school admins. The public form and the status page go through the server. Nobody writes
-- from the browser.
--
-- Changes to existing tables and flows, approved:
--  * ledger_transactions.kind gains 'admission_fee'.
--  * fee_issue_bills gains an optional p_student: with it, only that child is billed. Without it, it works as before.
--  * notifications gains the kind 'admission' (a paid application arrived).
--  * sms_type gains admission_received, admission_test, admission_decision.

alter type public.sms_type add value if not exists 'admission_received';
alter type public.sms_type add value if not exists 'admission_test';
alter type public.sms_type add value if not exists 'admission_decision';

-- ---------------------------------------------------------------------------
-- The feature, in its module
-- ---------------------------------------------------------------------------
update public.modules set built = true where key = 'admissions';
insert into public.features (key, name, description, package, status, sort, kinds, module) values
  ('admissions', 'Admissions', 'Online applications on the school''s TapIn address, documents, the form fee, entrance tests and offers.',
   'premium', 'live', 160, '{school}', 'admissions')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------
create table if not exists public.admission_settings (
  school_id     uuid primary key references public.schools (id) on delete cascade,
  open          boolean not null default false,
  form_fee_kobo bigint not null default 0 check (form_fee_kobo between 0 and 10000000),   -- up to ₦100,000
  intro         text check (intro is null or length(trim(intro)) between 1 and 600),
  class_ids     uuid[] not null default '{}',     -- the classes taking applications (empty: none chosen yet)
  documents     text[] not null default array['Birth certificate', 'Last school report'],
  number_prefix text not null default '' check (length(number_prefix) <= 20 and number_prefix !~ '[[:cntrl:]]'),
  next_number   integer not null default 1 check (next_number between 1 and 999999),
  updated_by    uuid references public.users (id) on delete set null,
  updated_at    timestamptz not null default now(),
  check (cardinality(documents) <= 8),
  check (cardinality(class_ids) <= 100)
);
create index if not exists admission_settings_updated_by on public.admission_settings (updated_by);

create table if not exists public.admission_applications (
  id              uuid primary key default gen_random_uuid(),
  school_id       uuid not null references public.schools (id) on delete cascade,
  code            text not null unique check (code ~ '^[0-9a-f]{16}$'),   -- the family's private status link
  status          text not null default 'unpaid' check (status in ('unpaid', 'new', 'test', 'accepted', 'declined')),
  class_id        uuid references public.classes (id) on delete set null,  -- the class applied for
  class_name      text not null check (length(trim(class_name)) between 1 and 80),  -- kept if the class is removed
  child_first     text not null check (length(trim(child_first)) between 1 and 60),
  child_last      text not null check (length(trim(child_last)) between 1 and 60),
  child_other     text check (child_other is null or length(trim(child_other)) between 1 and 60),
  date_of_birth   date check (date_of_birth is null or date_of_birth >= date '1990-01-01'),
  gender          text check (gender in ('female', 'male')),
  previous_school text check (previous_school is null or length(trim(previous_school)) between 1 and 120),
  health_note     text check (health_note is null or length(trim(health_note)) between 1 and 500),
  parent_name     text not null check (length(trim(parent_name)) between 2 and 120),
  parent_phone    text not null check (parent_phone ~ '^\+234[0-9]{10}$'),
  parent_email    text check (parent_email is null or (length(parent_email) <= 254 and parent_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$')),
  relationship    text check (relationship is null or length(trim(relationship)) between 1 and 40),
  address         text check (address is null or length(trim(address)) between 1 and 300),
  fee_kobo        bigint not null default 0 check (fee_kobo >= 0),   -- the form fee when they applied
  paid_at         timestamptz,                                         -- paid, waived or free
  waived_by       uuid references public.users (id) on delete set null,
  test_kind       text check (test_kind in ('test', 'interview')),
  test_at         timestamptz,
  test_place      text check (test_place is null or length(trim(test_place)) between 1 and 120),
  test_note       text check (test_note is null or length(trim(test_note)) between 1 and 300),
  decided_at      timestamptz,
  decided_by      uuid references public.users (id) on delete set null,
  decision_note   text check (decision_note is null or length(trim(decision_note)) between 1 and 300),
  student_id      uuid references public.students (id) on delete set null,
  bill_id         uuid references public.fee_bills (id) on delete set null,
  admission_no    text,
  documents_removed_at timestamptz,                                    -- the retention job removed the files
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  check ((status = 'unpaid') = (paid_at is null)),
  check (status not in ('accepted', 'declined') or decided_at is not null),
  check ((test_kind is null) = (test_at is null))
);
create index if not exists admission_applications_school on public.admission_applications (school_id, status, created_at desc);
create index if not exists admission_applications_class on public.admission_applications (class_id);
create index if not exists admission_applications_student on public.admission_applications (student_id);
create index if not exists admission_applications_bill on public.admission_applications (bill_id);
create index if not exists admission_applications_waived_by on public.admission_applications (waived_by);
create index if not exists admission_applications_decided_by on public.admission_applications (decided_by);

create table if not exists public.admission_documents (
  id             uuid primary key default gen_random_uuid(),
  school_id      uuid not null references public.schools (id) on delete cascade,
  application_id uuid not null references public.admission_applications (id) on delete cascade,
  label          text not null check (length(trim(label)) between 1 and 60),
  path           text not null unique check (length(path) between 10 and 200),
  name           text not null check (length(name) between 1 and 120),
  mime           text not null check (mime in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf')),
  size_bytes     integer not null check (size_bytes between 1 and 4194304),
  created_at     timestamptz not null default now()
);
create index if not exists admission_documents_application on public.admission_documents (application_id);
create index if not exists admission_documents_school on public.admission_documents (school_id);

create table if not exists public.admission_payments (
  id                    uuid primary key default gen_random_uuid(),
  school_id             uuid not null references public.schools (id) on delete cascade,
  application_id        uuid not null references public.admission_applications (id) on delete cascade,
  reference             text not null unique check (reference ~ '^TAPIN-ADM-[0-9A-F]{12}$'),
  amount_kobo           bigint not null check (amount_kobo between 1 and 10000000),
  status                text not null default 'pending' check (status in ('pending', 'paid', 'failed', 'cancelled', 'expired')),
  paid_at               timestamptz,
  checked_at            timestamptz,
  provider_order        text check (provider_order is null or length(provider_order) <= 100),
  provider_status       jsonb,
  ledger_transaction_id uuid references public.ledger_transactions (id),
  created_at            timestamptz not null default now(),
  check ((status = 'paid') = (paid_at is not null)),
  check ((status = 'paid') = (ledger_transaction_id is not null))
);
create index if not exists admission_payments_application on public.admission_payments (application_id, status);
create index if not exists admission_payments_school on public.admission_payments (school_id, status);
create index if not exists admission_payments_ledger on public.admission_payments (ledger_transaction_id);
create index if not exists admission_payments_pending on public.admission_payments (checked_at nulls first) where status = 'pending';

-- ---------------------------------------------------------------------------
-- Everything stays inside one school
-- ---------------------------------------------------------------------------
create or replace function public.check_admission_refs()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- Only links that are new or changed are checked (a removed class, student or bill just clears its link).
  if tg_table_name = 'admission_applications' then
    if new.class_id is not null and (tg_op = 'INSERT' or new.class_id is distinct from old.class_id or new.school_id is distinct from old.school_id)
       and not exists (select 1 from public.classes c where c.id = new.class_id and c.school_id = new.school_id) then
      raise exception 'cross_school';
    end if;
    if new.student_id is not null and (tg_op = 'INSERT' or new.student_id is distinct from old.student_id or new.school_id is distinct from old.school_id)
       and not exists (select 1 from public.students s where s.id = new.student_id and s.school_id = new.school_id) then
      raise exception 'cross_school';
    end if;
    if new.bill_id is not null and (tg_op = 'INSERT' or new.bill_id is distinct from old.bill_id or new.school_id is distinct from old.school_id)
       and not exists (select 1 from public.fee_bills b where b.id = new.bill_id and b.school_id = new.school_id) then
      raise exception 'cross_school';
    end if;
    new.updated_at := now();
  else
    if not exists (select 1 from public.admission_applications a where a.id = new.application_id and a.school_id = new.school_id) then
      raise exception 'cross_school';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists admission_applications_refs on public.admission_applications;
create trigger admission_applications_refs before insert or update on public.admission_applications for each row execute function public.check_admission_refs();
drop trigger if exists admission_documents_refs on public.admission_documents;
create trigger admission_documents_refs before insert or update on public.admission_documents for each row execute function public.check_admission_refs();
drop trigger if exists admission_payments_refs on public.admission_payments;
create trigger admission_payments_refs before insert or update on public.admission_payments for each row execute function public.check_admission_refs();

-- ---------------------------------------------------------------------------
-- The ledger: the form fee is its own kind of entry
-- ---------------------------------------------------------------------------
alter table public.ledger_transactions drop constraint if exists ledger_transactions_kind_check;
alter table public.ledger_transactions add constraint ledger_transactions_kind_check
  check (kind in ('topup', 'purchase', 'refund', 'payout', 'fee', 'commission', 'adjustment', 'reversal', 'fee_payment', 'admission_fee'));

-- ---------------------------------------------------------------------------
-- Bills: optionally for one child only (a new pupil's first bill). Without p_student: exactly as before.
-- ---------------------------------------------------------------------------
drop function if exists public.fee_issue_bills(uuid, uuid);
create or replace function public.fee_issue_bills(p_term uuid, p_actor uuid default null, p_student uuid default null)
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
      and (p_student is null or s.id = p_student)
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
revoke execute on function public.fee_issue_bills(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.fee_issue_bills(uuid, uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------
-- Accepting an application: everything at once, or nothing
-- ---------------------------------------------------------------------------
-- p_admission_no null: the next number from the school's pattern. p_term null: no bill now.
-- Returns {student_id, guardian_id, admission_no, bill_id} or raises: not_found, not_open (already decided or unpaid),
-- class_missing, number_taken, term_missing.
create or replace function public.admissions_accept(p_application uuid, p_actor uuid, p_class uuid, p_admission_no text default null,
                                                    p_term uuid default null, p_note text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  a record; s record; v_no text; v_student uuid; v_guardian uuid; v_bill uuid; v_n integer;
begin
  select * into a from public.admission_applications where id = p_application for update;
  if not found then raise exception 'not_found'; end if;
  if a.status not in ('new', 'test') then raise exception 'not_open'; end if;
  if not exists (select 1 from public.classes c where c.id = p_class and c.school_id = a.school_id) then raise exception 'class_missing'; end if;
  if p_term is not null and not exists (select 1 from public.fee_terms t where t.id = p_term and t.school_id = a.school_id) then
    raise exception 'term_missing';
  end if;

  -- The admission number: as typed, or the next free one from the pattern.
  select * into s from public.admission_settings where school_id = a.school_id for update;
  if p_admission_no is not null and length(trim(p_admission_no)) > 0 then
    v_no := upper(trim(p_admission_no));
    if length(v_no) > 40 then raise exception 'number_taken'; end if;
    if exists (select 1 from public.students x where x.school_id = a.school_id and x.admission_no = v_no) then raise exception 'number_taken'; end if;
  else
    v_n := coalesce(s.next_number, 1);
    loop
      v_no := upper(coalesce(s.number_prefix, '') || lpad(v_n::text, 4, '0'));
      exit when not exists (select 1 from public.students x where x.school_id = a.school_id and x.admission_no = v_no);
      v_n := v_n + 1;
      if v_n > 999999 then raise exception 'number_taken'; end if;
    end loop;
    insert into public.admission_settings (school_id, next_number) values (a.school_id, v_n + 1)
    on conflict (school_id) do update set next_number = excluded.next_number;
  end if;

  insert into public.students (school_id, class_id, admission_no, first_name, last_name, date_of_birth, medical_note)
  values (a.school_id, p_class, v_no, trim(a.child_first), trim(a.child_last), a.date_of_birth, a.health_note)
  returning id into v_student;

  -- The parent: the same phone at this school is the same person (one parent, several children).
  insert into public.guardians (school_id, name, phone, relationship, channel)
  values (a.school_id, trim(a.parent_name), a.parent_phone, a.relationship, 'whatsapp')
  on conflict (school_id, phone) do update set relationship = coalesce(public.guardians.relationship, excluded.relationship)
  returning id into v_guardian;
  insert into public.student_guardians (school_id, student_id, guardian_id) values (a.school_id, v_student, v_guardian)
  on conflict do nothing;

  if p_term is not null then
    perform public.fee_issue_bills(p_term, p_actor, v_student);
    select b.id into v_bill from public.fee_bills b where b.term_id = p_term and b.student_id = v_student;
  end if;

  update public.admission_applications
  set status = 'accepted', decided_at = now(), decided_by = p_actor, decision_note = nullif(trim(coalesce(p_note, '')), ''),
      student_id = v_student, bill_id = v_bill, admission_no = v_no, class_id = p_class,
      class_name = coalesce((select c.name from public.classes c where c.id = p_class), a.class_name)
  where id = a.id;

  return jsonb_build_object('student_id', v_student, 'guardian_id', v_guardian, 'admission_no', v_no, 'bill_id', v_bill);
end;
$$;
revoke execute on function public.admissions_accept(uuid, uuid, uuid, text, uuid, text) from public, anon, authenticated;
grant execute on function public.admissions_accept(uuid, uuid, uuid, text, uuid, text) to service_role;

-- ---------------------------------------------------------------------------
-- Who reads admissions: the Director and school admins
-- ---------------------------------------------------------------------------
create or replace function public.admissions_reader(p_school uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.has_role(p_school, 'director', 'school_admin')
$$;
revoke execute on function public.admissions_reader(uuid) from public, anon;
grant execute on function public.admissions_reader(uuid) to authenticated, service_role;

do $$
declare
  t text;
  v_check text := 'school_id in (select public.schools_with(variadic array[''admissions''])) or (select public.is_super_admin())';
begin
  foreach t in array array['admission_settings', 'admission_applications', 'admission_documents', 'admission_payments'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke insert, update, delete, truncate on public.%I from authenticated', t);
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.admissions_reader(school_id))', t || '_select', t);
    execute format('drop policy if exists mfa_required on public.%I', t);
    execute format('create policy mfa_required on public.%I as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok())', t);
    execute format('drop policy if exists module_on on public.%I', t);
    execute format('create policy module_on on public.%I as restrictive for all to authenticated using (%s) with check (%s)', t, v_check, v_check);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Documents: a private bucket. Only the server reads and writes it (4 MB: the most one upload can carry).
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('admissions', 'admissions', false, 4194304, array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
on conflict (id) do nothing;

-- ---------------------------------------------------------------------------
-- Dashboard notice: a paid application arrived
-- ---------------------------------------------------------------------------
alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('unknown_card', 'device_offline', 'late_arrival', 'sms_failed', 'allowance', 'attendance_watch',
                  'pickup_denied', 'emergency',
                  'handover_flag', 'early_pickup', 'code_lock', 'renewal_due',
                  'staff_late', 'staff_early', 'staff_pin', 'staff_no_checkout',
                  'no_card', 'wallet', 'absence_chase', 'missing_child', 'pattern', 'teacher_note', 'fees',
                  'out_of_class', 'church_code', 'church_waiting', 'staff_break', 'bus_still_on', 'admission'));
