-- Wallet phase 1: wallets and a double-entry ledger.
--
-- Every movement of money is one ledger transaction with two or more entries; debits always equal
-- credits, so the whole ledger sums to zero. Amounts are whole kobo (bigint), never decimals.
--
-- Wallets:
--   student            a child's spending money (never below zero)
--   vendor             a tuck shop / canteen's takings (never below zero)
--   clearing           mirrors money held at the payment provider (OPay) for this school; goes negative
--                      as parents top up, back towards zero as vendors are paid out
--   tapin_fees         TapIn's fee income from this school
--   school_commission  the school's share of sales
--
-- The balance on each wallet is kept up to date by the posting functions, under a row lock, so a
-- point-of-sale decision is one indexed read. ledger_audit() recomputes everything from the entries.
--
-- Nothing here can be written from the browser. The server (service role) moves money only through
-- ledger_post / ledger_complete / ledger_fail / ledger_reverse, which lock the wallets involved, so two
-- taps at the same moment can never spend more than the balance. A reference can only be used once,
-- so the same payment webhook delivered twice credits once.

create table if not exists public.wallets (
  id               uuid primary key default gen_random_uuid(),
  school_id        uuid not null references public.schools (id) on delete cascade,
  kind             text not null check (kind in ('student', 'vendor', 'clearing', 'tapin_fees', 'school_commission')),
  student_id       uuid references public.students (id),
  vendor_id        uuid, -- linked to the vendors table when point of sale arrives (phase 3)
  status           text not null default 'active' check (status in ('active', 'frozen', 'closed')),
  balance_kobo     bigint not null default 0,
  held_kobo        bigint not null default 0 check (held_kobo >= 0), -- pending debits (e.g. a payout in flight)
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  check ((kind = 'student') = (student_id is not null)),
  check ((kind = 'vendor') = (vendor_id is not null)),
  check (kind not in ('student', 'vendor') or balance_kobo - held_kobo >= 0)
);
create unique index if not exists wallets_student_uidx on public.wallets (student_id) where kind = 'student';
create unique index if not exists wallets_vendor_uidx on public.wallets (vendor_id) where kind = 'vendor';
create unique index if not exists wallets_system_uidx on public.wallets (school_id, kind)
  where kind in ('clearing', 'tapin_fees', 'school_commission');
create index if not exists wallets_school_idx on public.wallets (school_id, kind);

create table if not exists public.ledger_transactions (
  id            uuid primary key default gen_random_uuid(),
  school_id     uuid not null references public.schools (id) on delete cascade,
  reference     text not null unique check (length(reference) between 1 and 200),
  kind          text not null check (kind in ('topup', 'purchase', 'refund', 'payout', 'fee', 'commission', 'adjustment', 'reversal')),
  status        text not null check (status in ('pending', 'completed', 'failed', 'reversed')),
  amount_kobo   bigint not null check (amount_kobo > 0), -- total of the debits (= total of the credits)
  description   text check (description is null or length(description) <= 300),
  meta          jsonb not null default '{}'::jsonb,
  reverses_id   uuid, -- the transaction this one undoes (set only by ledger_reverse)
  actor_user_id uuid references public.users (id) on delete set null,
  failure       text check (failure is null or length(failure) <= 300),
  created_at    timestamptz not null default now(),
  completed_at  timestamptz
);
create index if not exists ledger_transactions_school_idx on public.ledger_transactions (school_id, created_at desc);
create index if not exists ledger_transactions_reverses_idx on public.ledger_transactions (reverses_id) where reverses_id is not null;
create index if not exists ledger_transactions_pending_idx on public.ledger_transactions (school_id, created_at) where status = 'pending';

create table if not exists public.ledger_entries (
  id             bigint generated always as identity primary key,
  transaction_id uuid not null references public.ledger_transactions (id) on delete cascade,
  school_id      uuid not null references public.schools (id) on delete cascade,
  wallet_id      uuid not null references public.wallets (id) on delete cascade,
  direction      text not null check (direction in ('debit', 'credit')),
  amount_kobo    bigint not null check (amount_kobo > 0),
  created_at     timestamptz not null default now()
);
create index if not exists ledger_entries_txn_idx on public.ledger_entries (transaction_id);
create index if not exists ledger_entries_wallet_idx on public.ledger_entries (wallet_id, created_at desc);
create index if not exists ledger_entries_school_idx on public.ledger_entries (school_id);

-- Entries are history: never edited.
create or replace function public.ledger_entries_immutable()
returns trigger language plpgsql set search_path = '' as $$
begin
  raise exception 'ledger entries cannot be changed; post a reversal instead';
end;
$$;
drop trigger if exists ledger_entries_no_update on public.ledger_entries;
create trigger ledger_entries_no_update before update on public.ledger_entries
  for each row execute function public.ledger_entries_immutable();

-- At commit, every transaction's debits must equal its credits.
create or replace function public.ledger_entries_balanced()
returns trigger language plpgsql security definer set search_path = '' as $$
declare net bigint;
begin
  -- A backup restore loads entries in batches; it checks the whole ledger with ledger_audit afterwards.
  if current_setting('tapin.restoring_ledger', true) = 'on' then return null; end if;
  select coalesce(sum(case when direction = 'debit' then amount_kobo else -amount_kobo end), 0)
    into net from public.ledger_entries where transaction_id = new.transaction_id;
  if net <> 0 then
    raise exception 'ledger transaction % does not balance (off by % kobo)', new.transaction_id, net;
  end if;
  return null;
end;
$$;
drop trigger if exists ledger_entries_balanced on public.ledger_entries;
create constraint trigger ledger_entries_balanced after insert on public.ledger_entries
  deferrable initially deferred for each row execute function public.ledger_entries_balanced();

-- ---------------------------------------------------------------------------
-- Functions (server only)
-- ---------------------------------------------------------------------------

-- The wallet for a child, a vendor, or one of the school's system wallets; created on first use.
create or replace function public.ensure_wallet(p_school uuid, p_kind text, p_student uuid default null, p_vendor uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare wid uuid;
begin
  if p_kind = 'student' then
    if p_student is null or not exists (select 1 from public.students where id = p_student and school_id = p_school) then
      raise exception 'student is not in this school';
    end if;
    select id into wid from public.wallets where kind = 'student' and student_id = p_student;
  elsif p_kind = 'vendor' then
    if p_vendor is null then raise exception 'vendor is required'; end if;
    select id into wid from public.wallets where kind = 'vendor' and vendor_id = p_vendor;
  elsif p_kind in ('clearing', 'tapin_fees', 'school_commission') then
    select id into wid from public.wallets where school_id = p_school and kind = p_kind;
  else
    raise exception 'unknown wallet kind %', p_kind;
  end if;

  if wid is not null then
    if not exists (select 1 from public.wallets where id = wid and school_id = p_school) then
      raise exception 'wallet is not in this school';
    end if;
    return wid;
  end if;

  begin
    insert into public.wallets (school_id, kind, student_id, vendor_id)
    values (p_school, p_kind, case when p_kind = 'student' then p_student end, case when p_kind = 'vendor' then p_vendor end)
    returning id into wid;
  exception when unique_violation then
    -- Created by someone else a moment ago.
    select id into wid from public.wallets
    where school_id = p_school and kind = p_kind
      and (p_kind <> 'student' or student_id = p_student)
      and (p_kind <> 'vendor' or vendor_id = p_vendor);
  end;
  return wid;
end;
$$;

-- Post one transaction.
--   p_lines: [{"wallet_id": uuid, "direction": "debit"|"credit", "amount_kobo": int}, ...]
--   p_status: 'completed' (money moves now) or 'pending' (debits are held until ledger_complete/ledger_fail)
-- Returns {"ok": true, "transaction_id", "status", "duplicate"} or {"ok": false, "reason"}.
--   duplicate = true when this reference was already posted (nothing new happens).
--   reasons: insufficient_funds, wallet_frozen, wallet_closed, wallet_not_found
-- Bad input (unbalanced lines, wrong school, non-positive amounts) raises an error.
create or replace function public.ledger_post(
  p_school uuid, p_reference text, p_kind text, p_lines jsonb,
  p_status text default 'completed', p_description text default null,
  p_meta jsonb default '{}'::jsonb, p_actor uuid default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  existing record;
  total_debit bigint := 0;
  total_credit bigint := 0;
  line jsonb;
  amt bigint;
  w record;
  tid uuid;
begin
  if p_status not in ('completed', 'pending') then raise exception 'status must be completed or pending'; end if;
  if p_reference is null or length(trim(p_reference)) = 0 then raise exception 'reference is required'; end if;
  if jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) < 2 then
    raise exception 'a transaction needs at least two lines';
  end if;

  for line in select * from jsonb_array_elements(p_lines) loop
    if line->>'direction' not in ('debit', 'credit') then raise exception 'direction must be debit or credit'; end if;
    if jsonb_typeof(line->'amount_kobo') <> 'number' or (line->>'amount_kobo') !~ '^[0-9]+$' then
      raise exception 'amount_kobo must be a whole number of kobo';
    end if;
    amt := (line->>'amount_kobo')::bigint;
    if amt <= 0 then raise exception 'amount_kobo must be positive'; end if;
    if line->>'direction' = 'debit' then total_debit := total_debit + amt; else total_credit := total_credit + amt; end if;
  end loop;
  if total_debit <> total_credit then
    raise exception 'debits (%) and credits (%) must be equal', total_debit, total_credit;
  end if;

  -- Same reference already posted: report it, change nothing.
  select id, status into existing from public.ledger_transactions where reference = p_reference;
  if found then
    return jsonb_build_object('ok', true, 'transaction_id', existing.id, 'status', existing.status, 'duplicate', true);
  end if;

  -- Lock every wallet involved, always in the same order so two posts can't deadlock.
  perform 1 from public.wallets
    where id in (select (x->>'wallet_id')::uuid from jsonb_array_elements(p_lines) x)
    order by id for update;

  -- The net per wallet (debits minus credits) decides whether it can afford this.
  for w in
    with l as (
      select (x->>'wallet_id')::uuid as wallet_id,
             sum(case when x->>'direction' = 'debit' then (x->>'amount_kobo')::bigint else 0 end) as debit,
             sum(case when x->>'direction' = 'credit' then (x->>'amount_kobo')::bigint else 0 end) as credit
      from jsonb_array_elements(p_lines) x group by 1
    )
    select l.wallet_id, l.debit, l.credit, wl.id as found_id, wl.school_id, wl.kind, wl.status, wl.balance_kobo, wl.held_kobo
    from l left join public.wallets wl on wl.id = l.wallet_id
    order by l.wallet_id
  loop
    if w.found_id is null then return jsonb_build_object('ok', false, 'reason', 'wallet_not_found'); end if;
    if w.school_id <> p_school then raise exception 'wallet is not in this school'; end if;
    if w.status = 'closed' then return jsonb_build_object('ok', false, 'reason', 'wallet_closed'); end if;
    if w.debit > 0 and w.status = 'frozen' then return jsonb_build_object('ok', false, 'reason', 'wallet_frozen'); end if;
    if w.kind in ('student', 'vendor') and w.debit > 0
       and w.balance_kobo - w.held_kobo - w.debit + (case when p_status = 'completed' then w.credit else 0 end) < 0 then
      return jsonb_build_object('ok', false, 'reason', 'insufficient_funds',
                                'available_kobo', w.balance_kobo - w.held_kobo);
    end if;
  end loop;

  insert into public.ledger_transactions (school_id, reference, kind, status, amount_kobo, description, meta, actor_user_id, completed_at)
  values (p_school, p_reference, p_kind, p_status, total_debit, p_description, coalesce(p_meta, '{}'::jsonb), p_actor,
          case when p_status = 'completed' then now() end)
  on conflict (reference) do nothing
  returning id into tid;
  if tid is null then
    select id, status into existing from public.ledger_transactions where reference = p_reference;
    return jsonb_build_object('ok', true, 'transaction_id', existing.id, 'status', existing.status, 'duplicate', true);
  end if;

  insert into public.ledger_entries (transaction_id, school_id, wallet_id, direction, amount_kobo)
  select tid, p_school, (x->>'wallet_id')::uuid, x->>'direction', (x->>'amount_kobo')::bigint
  from jsonb_array_elements(p_lines) x;

  if p_status = 'completed' then
    update public.wallets wl set balance_kobo = wl.balance_kobo + n.net, updated_at = now()
    from (
      select (x->>'wallet_id')::uuid as wallet_id,
             sum(case when x->>'direction' = 'credit' then (x->>'amount_kobo')::bigint else -(x->>'amount_kobo')::bigint end) as net
      from jsonb_array_elements(p_lines) x group by 1
    ) n where wl.id = n.wallet_id;
  else
    update public.wallets wl set held_kobo = wl.held_kobo + n.debit, updated_at = now()
    from (
      select (x->>'wallet_id')::uuid as wallet_id, sum((x->>'amount_kobo')::bigint) as debit
      from jsonb_array_elements(p_lines) x where x->>'direction' = 'debit' group by 1
    ) n where wl.id = n.wallet_id;
  end if;

  return jsonb_build_object('ok', true, 'transaction_id', tid, 'status', p_status, 'duplicate', false);
end;
$$;

-- A pending transaction went through: move the held money for real. Safe to call twice.
create or replace function public.ledger_complete(p_transaction uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare t record;
begin
  select id, status into t from public.ledger_transactions where id = p_transaction for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if t.status = 'completed' then return jsonb_build_object('ok', true, 'status', 'completed', 'duplicate', true); end if;
  if t.status <> 'pending' then return jsonb_build_object('ok', false, 'reason', 'not_pending', 'status', t.status); end if;

  perform 1 from public.wallets where id in (select wallet_id from public.ledger_entries where transaction_id = p_transaction)
    order by id for update;

  update public.wallets wl set
    balance_kobo = wl.balance_kobo + n.credit - n.debit,
    held_kobo = wl.held_kobo - n.debit,
    updated_at = now()
  from (
    select wallet_id,
           sum(case when direction = 'credit' then amount_kobo else 0 end) as credit,
           sum(case when direction = 'debit' then amount_kobo else 0 end) as debit
    from public.ledger_entries where transaction_id = p_transaction group by 1
  ) n where wl.id = n.wallet_id;

  update public.ledger_transactions set status = 'completed', completed_at = now() where id = p_transaction;
  return jsonb_build_object('ok', true, 'status', 'completed', 'duplicate', false);
end;
$$;

-- A pending transaction did not go through: release the held money. Safe to call twice.
create or replace function public.ledger_fail(p_transaction uuid, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare t record;
begin
  select id, status into t from public.ledger_transactions where id = p_transaction for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if t.status = 'failed' then return jsonb_build_object('ok', true, 'status', 'failed', 'duplicate', true); end if;
  if t.status <> 'pending' then return jsonb_build_object('ok', false, 'reason', 'not_pending', 'status', t.status); end if;

  perform 1 from public.wallets where id in (select wallet_id from public.ledger_entries where transaction_id = p_transaction)
    order by id for update;

  update public.wallets wl set held_kobo = wl.held_kobo - n.debit, updated_at = now()
  from (
    select wallet_id, sum(amount_kobo) as debit
    from public.ledger_entries where transaction_id = p_transaction and direction = 'debit' group by 1
  ) n where wl.id = n.wallet_id;

  update public.ledger_transactions set status = 'failed', failure = left(p_reason, 300) where id = p_transaction;
  return jsonb_build_object('ok', true, 'status', 'failed', 'duplicate', false);
end;
$$;

-- Undo a completed transaction by posting its mirror image (the original is never edited).
-- The mirror is checked like any other post, so a top-up that has already been spent can't be
-- reversed into a negative balance. Calling again with the same reference changes nothing.
create or replace function public.ledger_reverse(
  p_transaction uuid, p_reference text, p_description text default null, p_actor uuid default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  t record;
  lines jsonb;
  res jsonb;
begin
  select id, school_id, status into t from public.ledger_transactions where id = p_transaction for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;

  if exists (select 1 from public.ledger_transactions where reference = p_reference) then
    return jsonb_build_object('ok', true, 'transaction_id',
      (select id from public.ledger_transactions where reference = p_reference), 'status', 'completed', 'duplicate', true);
  end if;
  if t.status = 'reversed' then return jsonb_build_object('ok', false, 'reason', 'already_reversed'); end if;
  if t.status <> 'completed' then return jsonb_build_object('ok', false, 'reason', 'not_completed', 'status', t.status); end if;

  select jsonb_agg(jsonb_build_object(
           'wallet_id', wallet_id,
           'direction', case when direction = 'debit' then 'credit' else 'debit' end,
           'amount_kobo', amount_kobo))
    into lines from public.ledger_entries where transaction_id = p_transaction;

  res := public.ledger_post(t.school_id, p_reference, 'reversal', lines, 'completed', p_description,
                            jsonb_build_object('reverses', p_transaction), p_actor);
  if (res->>'ok')::boolean and not (res->>'duplicate')::boolean then
    update public.ledger_transactions set reverses_id = p_transaction where id = (res->>'transaction_id')::uuid;
    update public.ledger_transactions set status = 'reversed' where id = p_transaction;
  end if;
  return res;
end;
$$;

-- What a wallet can spend right now.
create or replace function public.wallet_available(p_wallet uuid)
returns bigint language sql stable security definer set search_path = '' as $$
  select balance_kobo - held_kobo from public.wallets where id = p_wallet
$$;

-- Check the books for one school (or all schools when p_school is null):
--   ledger_sum_kobo      completed credits minus completed debits across every wallet; must be 0
--   unbalanced           transactions whose debits don't equal their credits; must be 0
--   wallet_mismatches    wallets whose stored balance/held disagree with their entries; must be 0
create or replace function public.ledger_audit(p_school uuid default null)
returns jsonb language sql stable security definer set search_path = '' as $$
  with e as (
    select e.*, t.status from public.ledger_entries e join public.ledger_transactions t on t.id = e.transaction_id
    where p_school is null or e.school_id = p_school
  ),
  per_wallet as (
    select w.id, w.balance_kobo, w.held_kobo,
      coalesce(sum(case when e.status in ('completed', 'reversed') then case when e.direction = 'credit' then e.amount_kobo else -e.amount_kobo end end), 0) as calc_balance,
      coalesce(sum(case when e.status = 'pending' and e.direction = 'debit' then e.amount_kobo end), 0) as calc_held
    from public.wallets w left join e on e.wallet_id = w.id
    where p_school is null or w.school_id = p_school
    group by w.id
  )
  select jsonb_build_object(
    'ledger_sum_kobo', coalesce((select sum(case when direction = 'credit' then amount_kobo else -amount_kobo end)
                                 from e where status in ('completed', 'reversed')), 0),
    'unbalanced', (select count(*) from (
                     select transaction_id from e group by 1
                     having sum(case when direction = 'debit' then amount_kobo else -amount_kobo end) <> 0) u),
    'wallet_mismatches', (select count(*) from per_wallet where balance_kobo <> calc_balance or held_kobo <> calc_held),
    'wallets', (select count(*) from per_wallet)
  )
$$;

revoke execute on function
  public.ensure_wallet(uuid, text, uuid, uuid),
  public.ledger_post(uuid, text, text, jsonb, text, text, jsonb, uuid),
  public.ledger_complete(uuid),
  public.ledger_fail(uuid, text),
  public.ledger_reverse(uuid, text, text, uuid),
  public.wallet_available(uuid),
  public.ledger_audit(uuid),
  public.ledger_entries_balanced(),
  public.ledger_entries_immutable()
from public, anon, authenticated;
grant execute on function
  public.ensure_wallet(uuid, text, uuid, uuid),
  public.ledger_post(uuid, text, text, jsonb, text, text, jsonb, uuid),
  public.ledger_complete(uuid),
  public.ledger_fail(uuid, text),
  public.ledger_reverse(uuid, text, text, uuid),
  public.wallet_available(uuid),
  public.ledger_audit(uuid)
to service_role;

-- ---------------------------------------------------------------------------
-- Access: read-only for people; writes only through the functions above.
-- ---------------------------------------------------------------------------
alter table public.wallets enable row level security;
alter table public.ledger_transactions enable row level security;
alter table public.ledger_entries enable row level security;
revoke all on public.wallets, public.ledger_transactions, public.ledger_entries from anon;
revoke insert, update, delete, truncate on public.wallets, public.ledger_transactions, public.ledger_entries
  from authenticated, service_role;

-- School admins see their school's books; a parent sees their own children's wallets and entries.
create policy wallets_read on public.wallets for select to authenticated
  using (public.is_school_admin(school_id) or (kind = 'student' and public.is_parent_of(student_id)));
create policy ledger_transactions_read on public.ledger_transactions for select to authenticated
  using (public.is_school_admin(school_id));
create policy ledger_entries_read on public.ledger_entries for select to authenticated
  using (public.is_school_admin(school_id) or exists (
    select 1 from public.wallets w where w.id = wallet_id and w.kind = 'student' and public.is_parent_of(w.student_id)));

do $$
declare t text;
begin
  foreach t in array array['wallets', 'ledger_transactions', 'ledger_entries'] loop
    execute format('drop policy if exists mfa_required on public.%I', t);
    execute format('create policy mfa_required on public.%I as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok())', t);
  end loop;
end $$;

-- Backup restore: the server can't write these tables directly, so a restore loads them through
-- this function (service role only, into a project that has no ledger yet). Rows keep their ids.
-- Run ledger_audit() afterwards: it must report zeros.
create or replace function public.restore_ledger_rows(p_table text, p_rows jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare v_n integer;
begin
  if p_table not in ('wallets', 'ledger_transactions', 'ledger_entries') then
    raise exception 'Not a ledger table: %', p_table;
  end if;
  perform set_config('tapin.restoring_ledger', 'on', true);
  if p_table = 'ledger_entries' then
    insert into public.ledger_entries overriding system value
      select * from jsonb_populate_recordset(null::public.ledger_entries, p_rows);
    get diagnostics v_n = row_count;
    perform setval(pg_get_serial_sequence('public.ledger_entries', 'id'),
                   greatest((select coalesce(max(id), 0) from public.ledger_entries), 1));
  else
    execute format('insert into public.%1$I select * from jsonb_populate_recordset(null::public.%1$I, $1)', p_table) using p_rows;
    get diagnostics v_n = row_count;
  end if;
  return v_n;
end;
$$;
revoke execute on function public.restore_ledger_rows(text, jsonb) from public, anon, authenticated;
grant execute on function public.restore_ledger_rows(text, jsonb) to service_role;
