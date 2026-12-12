-- Wallet phase 4: vendor payouts, parent withdrawals, refunds and reconciliation.
--
-- Money only leaves the pooled OPay account as a payout. A payout is created with its money held (a pending
-- ledger transaction), a school admin approves it, and TapIn sends the bank transfer and marks it paid (which
-- completes the transaction) or failed/cancelled (which releases the money). Until OPay transfers are switched
-- on, TapIn sends them by hand from the OPay dashboard; later the same step becomes an API call.
--
-- Vendor settlement: the vendor's whole available balance, minus TapIn's fee and the school's commission.
-- Parent withdrawal: an amount up to the child's balance, minus the (optional) withdrawal fee.
-- Refund: a sale goes back from the vendor to the child's wallet, from the till within the school's window
-- or by a school admin at any time.

-- ---------------------------------------------------------------------------------------------------
-- Settings: TapIn's fees (set by TapIn), the refund window and settlement day (set by the school)
-- ---------------------------------------------------------------------------------------------------
alter table public.wallet_settings
  add column if not exists tapin_fee_bps integer not null default 250 check (tapin_fee_bps between 0 and 1000),                -- 2.5%
  add column if not exists withdrawal_fee_kobo bigint not null default 0 check (withdrawal_fee_kobo between 0 and 100000),     -- ₦0
  add column if not exists refund_window_minutes integer not null default 60 check (refund_window_minutes between 0 and 10080),
  add column if not exists settlement_weekday smallint not null default 5 check (settlement_weekday between 0 and 6);         -- Friday

-- ---------------------------------------------------------------------------------------------------
-- Bank accounts: a vendor's (added by the school) or a parent's (added in the parent portal).
-- The account number is stored encrypted by the server (key in an environment variable); the database and the
-- browser only ever see the last four digits. One active account per vendor or parent.
-- ---------------------------------------------------------------------------------------------------
create table if not exists public.bank_accounts (
  id                 uuid primary key default gen_random_uuid(),
  school_id          uuid not null references public.schools (id) on delete cascade,
  owner              text not null check (owner in ('vendor', 'guardian')),
  vendor_id          uuid references public.vendors (id) on delete cascade,
  guardian_id        uuid references public.guardians (id) on delete cascade,
  bank_code          text not null check (bank_code ~ '^[0-9A-Za-z]{3,10}$'),
  bank_name          text not null check (length(trim(bank_name)) between 2 and 80),
  account_name       text not null check (length(trim(account_name)) between 2 and 120),
  account_last4      text not null check (account_last4 ~ '^[0-9]{4}$'),
  account_number_enc text not null check (account_number_enc ~ '^v1:[A-Za-z0-9+/=]{40,200}$'),
  name_verified      boolean not null default false,  -- true once OPay's account lookup has confirmed the name
  status             text not null default 'active' check (status in ('active', 'removed')),
  added_by           uuid references public.users (id) on delete set null,
  created_at         timestamptz not null default now(),
  removed_at         timestamptz,
  check ((owner = 'vendor') = (vendor_id is not null)),
  check ((owner = 'guardian') = (guardian_id is not null)),
  check ((status = 'removed') = (removed_at is not null))
);
create unique index if not exists bank_accounts_vendor_active_uidx on public.bank_accounts (vendor_id) where status = 'active';
create unique index if not exists bank_accounts_guardian_active_uidx on public.bank_accounts (guardian_id) where status = 'active';
create index if not exists bank_accounts_school_idx on public.bank_accounts (school_id);

-- ---------------------------------------------------------------------------------------------------
-- Payouts
-- ---------------------------------------------------------------------------------------------------
create table if not exists public.payouts (
  id                    uuid primary key default gen_random_uuid(),
  school_id             uuid not null references public.schools (id) on delete cascade,
  kind                  text not null check (kind in ('vendor_settlement', 'withdrawal')),
  vendor_id             uuid references public.vendors (id),
  student_id            uuid references public.students (id),
  guardian_id           uuid references public.guardians (id) on delete set null,
  bank_account_id       uuid not null references public.bank_accounts (id),
  gross_kobo            bigint not null check (gross_kobo > 0),           -- taken from the wallet
  fee_kobo              bigint not null default 0 check (fee_kobo >= 0),  -- TapIn's fee
  commission_kobo       bigint not null default 0 check (commission_kobo >= 0), -- the school's commission (vendors)
  net_kobo              bigint not null check (net_kobo > 0),             -- sent to the bank account
  status                text not null default 'pending_approval'
                          check (status in ('pending_approval', 'approved', 'paid', 'failed', 'cancelled')),
  ledger_transaction_id uuid not null unique references public.ledger_transactions (id),
  provider              text not null default 'manual' check (provider in ('manual', 'opay')),
  provider_reference    text check (provider_reference is null or length(provider_reference) between 3 and 100),
  note                  text check (note is null or length(note) <= 300),
  approved_by           uuid references public.users (id) on delete set null,
  approved_at           timestamptz,
  decided_by            uuid references public.users (id) on delete set null, -- who marked it paid, failed or cancelled
  paid_at               timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  check (gross_kobo = net_kobo + fee_kobo + commission_kobo),
  check ((kind = 'vendor_settlement') = (vendor_id is not null)),
  check ((kind = 'withdrawal') = (student_id is not null)),
  check ((status = 'paid') = (paid_at is not null)),
  check (status <> 'paid' or provider_reference is not null)
);
-- One open payout at a time per vendor and per child.
create unique index if not exists payouts_vendor_open_uidx on public.payouts (vendor_id) where status in ('pending_approval', 'approved');
create unique index if not exists payouts_student_open_uidx on public.payouts (student_id) where status in ('pending_approval', 'approved');
create index if not exists payouts_school_idx on public.payouts (school_id, created_at desc);
create index if not exists payouts_status_idx on public.payouts (status) where status = 'approved';

-- ---------------------------------------------------------------------------------------------------
-- Refunds: a refunded sale keeps its record; its money comes back in its own ledger transaction.
-- A refunded sale no longer counts toward the child's daily limit (pos_sale counts approved sales only).
-- ---------------------------------------------------------------------------------------------------
alter table public.sales
  add column if not exists refunded_at timestamptz,
  add column if not exists refund_transaction_id uuid references public.ledger_transactions (id),
  add column if not exists refunded_by uuid references public.users (id) on delete set null;
alter table public.sales drop constraint if exists sales_status_check;
alter table public.sales drop constraint if exists sales_check;
alter table public.sales drop constraint if exists sales_check1;
alter table public.sales drop constraint if exists sales_paid_check;
alter table public.sales drop constraint if exists sales_reason_null_check;
alter table public.sales drop constraint if exists sales_refund_check;
alter table public.sales add constraint sales_status_check check (status in ('approved', 'declined', 'unpaid', 'refunded'));
alter table public.sales add constraint sales_paid_check check ((status in ('approved', 'refunded')) = (ledger_transaction_id is not null));
alter table public.sales add constraint sales_reason_null_check check ((status in ('approved', 'refunded')) = (reason is null));
alter table public.sales add constraint sales_refund_check
  check ((status = 'refunded') = (refunded_at is not null) and (status = 'refunded') = (refund_transaction_id is not null));

-- ---------------------------------------------------------------------------------------------------
-- Reconciliation: the ledger's pooled money against the OPay balance, checked by TapIn (platform only).
-- ---------------------------------------------------------------------------------------------------
create table if not exists public.reconciliations (
  id                uuid primary key default gen_random_uuid(),
  created_at        timestamptz not null default now(),
  source            text not null check (source in ('manual', 'cron')),
  ledger_pool_kobo  bigint not null,              -- what the ledger says should be in the OPay pool
  opay_balance_kobo bigint,                       -- what OPay says is there (typed in by TapIn, or fetched later)
  difference_kobo   bigint,                       -- opay - ledger
  audit             jsonb not null,               -- ledger_audit() at the time
  status            text not null check (status in ('ok', 'mismatch', 'no_balance', 'books_broken')),
  entered_by        uuid references public.users (id) on delete set null,
  note              text check (note is null or length(note) <= 300)
);
create index if not exists reconciliations_created_idx on public.reconciliations (created_at desc);

-- ---------------------------------------------------------------------------------------------------
-- Functions (service role only)
-- ---------------------------------------------------------------------------------------------------

-- What should be in the pooled account: every top-up in, minus every payout sent. In the ledger that is the
-- clearing wallets' total, with the sign flipped (a top-up debits clearing; a paid payout credits it).
create or replace function public.ledger_pool()
returns bigint language sql stable security definer set search_path = '' as $$
  select -coalesce(sum(balance_kobo), 0)::bigint from public.wallets where kind = 'clearing'
$$;

-- Settle a vendor: hold their whole available balance and record a payout for the school to approve.
create or replace function public.payout_settle_vendor(p_vendor uuid, p_actor uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v record; b record; s record; vw record; open_id uuid;
  vwid uuid; cw uuid; fw uuid; sw uuid; pid uuid := gen_random_uuid();
  avail bigint; fee bigint; comm bigint; net bigint; lines jsonb; posted jsonb;
begin
  select id, school_id, name, commission_percent into v from public.vendors where id = p_vendor;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  select id into b from public.bank_accounts where vendor_id = p_vendor and status = 'active';
  if not found then return jsonb_build_object('ok', false, 'reason', 'no_bank_account'); end if;
  select id into open_id from public.payouts where vendor_id = p_vendor and status in ('pending_approval', 'approved');
  if open_id is not null then return jsonb_build_object('ok', false, 'reason', 'already_open', 'payout_id', open_id); end if;

  vwid := public.ensure_wallet(v.school_id, 'vendor', null, p_vendor);
  cw := public.ensure_wallet(v.school_id, 'clearing', null, null);
  select id, balance_kobo, held_kobo into vw from public.wallets where id = vwid for update;
  avail := vw.balance_kobo - vw.held_kobo;
  if avail <= 0 then return jsonb_build_object('ok', false, 'reason', 'nothing_to_pay'); end if;

  select * into s from public.wallet_settings where school_id = v.school_id;
  fee := (avail * coalesce(s.tapin_fee_bps, 250)) / 10000;
  comm := (avail * round(coalesce(v.commission_percent, 0) * 100)::bigint) / 10000;
  net := avail - fee - comm;
  if net <= 0 then return jsonb_build_object('ok', false, 'reason', 'too_small'); end if;

  lines := jsonb_build_array(
    jsonb_build_object('wallet_id', vwid, 'direction', 'debit', 'amount_kobo', avail),
    jsonb_build_object('wallet_id', cw, 'direction', 'credit', 'amount_kobo', net));
  if fee > 0 then
    fw := public.ensure_wallet(v.school_id, 'tapin_fees', null, null);
    lines := lines || jsonb_build_object('wallet_id', fw, 'direction', 'credit', 'amount_kobo', fee);
  end if;
  if comm > 0 then
    sw := public.ensure_wallet(v.school_id, 'school_commission', null, null);
    lines := lines || jsonb_build_object('wallet_id', sw, 'direction', 'credit', 'amount_kobo', comm);
  end if;

  posted := public.ledger_post(v.school_id, 'payout:' || pid, 'payout', lines, 'pending',
    left(v.name || ': settlement', 300), jsonb_build_object('payout_id', pid), p_actor, 0);
  if not (posted->>'ok')::boolean then return jsonb_build_object('ok', false, 'reason', posted->>'reason'); end if;

  insert into public.payouts (id, school_id, kind, vendor_id, bank_account_id, gross_kobo, fee_kobo, commission_kobo, net_kobo, ledger_transaction_id)
  values (pid, v.school_id, 'vendor_settlement', p_vendor, b.id, avail, fee, comm, net, (posted->>'transaction_id')::uuid);
  return jsonb_build_object('ok', true, 'payout_id', pid, 'gross_kobo', avail, 'fee_kobo', fee, 'commission_kobo', comm, 'net_kobo', net);
end;
$$;

-- A parent asks to withdraw from their child's wallet to their own bank account (null amount = everything).
create or replace function public.payout_withdraw(p_student uuid, p_guardian uuid, p_amount bigint default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  st record; b record; s record; w record; open_id uuid;
  wid uuid; cw uuid; fw uuid; pid uuid := gen_random_uuid();
  gross bigint; fee bigint; net bigint; lines jsonb; posted jsonb;
begin
  if p_amount is not null and p_amount <= 0 then return jsonb_build_object('ok', false, 'reason', 'bad_amount'); end if;
  select sd.id, sd.school_id, sd.first_name, sd.last_name into st from public.students sd where sd.id = p_student;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if not exists (select 1 from public.student_guardians sg where sg.student_id = p_student and sg.guardian_id = p_guardian) then
    return jsonb_build_object('ok', false, 'reason', 'not_parent');
  end if;
  select id, bank_name, account_last4, account_name into b from public.bank_accounts where guardian_id = p_guardian and status = 'active';
  if not found then return jsonb_build_object('ok', false, 'reason', 'no_bank_account'); end if;
  select id into open_id from public.payouts where student_id = p_student and status in ('pending_approval', 'approved');
  if open_id is not null then return jsonb_build_object('ok', false, 'reason', 'already_open', 'payout_id', open_id); end if;

  wid := public.ensure_wallet(st.school_id, 'student', p_student, null);
  cw := public.ensure_wallet(st.school_id, 'clearing', null, null);
  select id, status, balance_kobo, held_kobo into w from public.wallets where id = wid for update;
  gross := coalesce(p_amount, w.balance_kobo - w.held_kobo);
  if gross <= 0 then return jsonb_build_object('ok', false, 'reason', 'nothing_to_pay'); end if;
  if gross > w.balance_kobo - w.held_kobo then
    return jsonb_build_object('ok', false, 'reason', 'insufficient_funds', 'available_kobo', w.balance_kobo - w.held_kobo);
  end if;
  select * into s from public.wallet_settings where school_id = st.school_id;
  fee := coalesce(s.withdrawal_fee_kobo, 0);
  net := gross - fee;
  if net <= 0 then return jsonb_build_object('ok', false, 'reason', 'too_small', 'fee_kobo', fee); end if;

  lines := jsonb_build_array(
    jsonb_build_object('wallet_id', wid, 'direction', 'debit', 'amount_kobo', gross),
    jsonb_build_object('wallet_id', cw, 'direction', 'credit', 'amount_kobo', net));
  if fee > 0 then
    fw := public.ensure_wallet(st.school_id, 'tapin_fees', null, null);
    lines := lines || jsonb_build_object('wallet_id', fw, 'direction', 'credit', 'amount_kobo', fee);
  end if;
  posted := public.ledger_post(st.school_id, 'withdraw:' || pid, 'payout', lines, 'pending',
    left(st.first_name || ' ' || st.last_name || ': withdrawal to parent', 300), jsonb_build_object('payout_id', pid), null, 0);
  if not (posted->>'ok')::boolean then return jsonb_build_object('ok', false, 'reason', posted->>'reason'); end if;

  insert into public.payouts (id, school_id, kind, student_id, guardian_id, bank_account_id, gross_kobo, fee_kobo, net_kobo, ledger_transaction_id)
  values (pid, st.school_id, 'withdrawal', p_student, p_guardian, b.id, gross, fee, net, (posted->>'transaction_id')::uuid);
  return jsonb_build_object('ok', true, 'payout_id', pid, 'gross_kobo', gross, 'fee_kobo', fee, 'net_kobo', net,
    'bank_name', b.bank_name, 'account_last4', b.account_last4, 'account_name', b.account_name);
end;
$$;

-- Move a payout along: approve (school), paid or failed (TapIn), cancel (either, before it's paid).
-- Paid completes the held ledger transaction; failed and cancelled release the money. Safe to call twice.
create or replace function public.payout_decide(p_payout uuid, p_action text, p_actor uuid default null, p_reference text default null, p_note text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare p record; target text; r jsonb;
begin
  target := case p_action when 'approve' then 'approved' when 'paid' then 'paid' when 'failed' then 'failed' when 'cancel' then 'cancelled' end;
  if target is null then raise exception 'unknown action'; end if;
  select * into p from public.payouts where id = p_payout for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if p.status = target then return jsonb_build_object('ok', true, 'status', p.status, 'duplicate', true); end if;

  if p_action = 'approve' then
    if p.status <> 'pending_approval' then return jsonb_build_object('ok', false, 'reason', 'not_pending', 'status', p.status); end if;
    update public.payouts set status = 'approved', approved_by = p_actor, approved_at = now(), updated_at = now() where id = p_payout;
  elsif p_action = 'paid' then
    if p.status <> 'approved' then return jsonb_build_object('ok', false, 'reason', 'not_approved', 'status', p.status); end if;
    if p_reference is null or length(trim(p_reference)) < 3 then return jsonb_build_object('ok', false, 'reason', 'reference_required'); end if;
    r := public.ledger_complete(p.ledger_transaction_id);
    if not (r->>'ok')::boolean then return jsonb_build_object('ok', false, 'reason', r->>'reason'); end if;
    update public.payouts set status = 'paid', paid_at = now(), decided_by = p_actor, provider_reference = left(trim(p_reference), 100),
      note = coalesce(left(p_note, 300), note), updated_at = now() where id = p_payout;
  else
    if p.status not in ('pending_approval', 'approved') then return jsonb_build_object('ok', false, 'reason', 'closed', 'status', p.status); end if;
    if p_action = 'failed' and p.status <> 'approved' then return jsonb_build_object('ok', false, 'reason', 'not_approved', 'status', p.status); end if;
    r := public.ledger_fail(p.ledger_transaction_id, coalesce(p_note, target));
    if not (r->>'ok')::boolean then return jsonb_build_object('ok', false, 'reason', r->>'reason'); end if;
    update public.payouts set status = target, decided_by = p_actor, note = coalesce(left(p_note, 300), note), updated_at = now() where id = p_payout;
  end if;
  return jsonb_build_object('ok', true, 'status', target, 'duplicate', false, 'kind', p.kind, 'school_id', p.school_id);
end;
$$;

-- Refund a sale to the child's wallet. From a till (p_device): only that shop's sales, within the school's
-- refund window. From the school (p_device null, p_actor set): any approved sale. Once only.
create or replace function public.pos_refund(p_sale uuid, p_device uuid default null, p_actor uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  sl record; d record; s record; v record; st record; posted jsonb; vwid uuid; bal bigint;
begin
  select * into sl from public.sales where id = p_sale for update;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  if sl.status = 'refunded' then
    select balance_kobo - held_kobo into bal from public.wallets where id = sl.wallet_id;
    return jsonb_build_object('ok', true, 'duplicate', true, 'sale_id', sl.id, 'total_kobo', sl.total_kobo, 'balance_kobo', bal);
  end if;
  if sl.status <> 'approved' then return jsonb_build_object('ok', false, 'reason', 'not_refundable'); end if;

  if p_device is not null then
    select id, vendor_id, revoked_at into d from public.devices where id = p_device;
    if not found or d.revoked_at is not null or d.vendor_id is distinct from sl.vendor_id then
      return jsonb_build_object('ok', false, 'reason', 'not_this_shop');
    end if;
    select * into s from public.wallet_settings where school_id = sl.school_id;
    if sl.sold_at < now() - make_interval(mins => coalesce(s.refund_window_minutes, 60)) then
      return jsonb_build_object('ok', false, 'reason', 'window_passed', 'window_minutes', coalesce(s.refund_window_minutes, 60));
    end if;
  elsif p_actor is null then
    raise exception 'a refund needs a till or a school admin';
  end if;

  select name into v from public.vendors where id = sl.vendor_id;
  select first_name, last_name into st from public.students where id = sl.student_id;
  vwid := public.ensure_wallet(sl.school_id, 'vendor', null, sl.vendor_id);
  posted := public.ledger_post(sl.school_id, 'refund:' || sl.id, 'refund',
    jsonb_build_array(
      jsonb_build_object('wallet_id', vwid, 'direction', 'debit', 'amount_kobo', sl.total_kobo),
      jsonb_build_object('wallet_id', sl.wallet_id, 'direction', 'credit', 'amount_kobo', sl.total_kobo)),
    'completed', left('Refund: ' || coalesce(v.name, 'shop') || ' to ' || coalesce(st.first_name || ' ' || st.last_name, 'student'), 300),
    jsonb_build_object('sale_id', sl.id), p_actor, 0);
  if not (posted->>'ok')::boolean then return jsonb_build_object('ok', false, 'reason', posted->>'reason'); end if;

  update public.sales set status = 'refunded', refunded_at = now(), refund_transaction_id = (posted->>'transaction_id')::uuid, refunded_by = p_actor
    where id = sl.id;
  select balance_kobo - held_kobo into bal from public.wallets where id = sl.wallet_id;
  return jsonb_build_object('ok', true, 'duplicate', false, 'sale_id', sl.id, 'total_kobo', sl.total_kobo, 'balance_kobo', bal,
    'student_id', sl.student_id, 'vendor', v.name);
end;
$$;

revoke execute on function
  public.ledger_pool(), public.payout_settle_vendor(uuid, uuid), public.payout_withdraw(uuid, uuid, bigint),
  public.payout_decide(uuid, text, uuid, text, text), public.pos_refund(uuid, uuid, uuid)
from public, anon, authenticated;
grant execute on function
  public.ledger_pool(), public.payout_settle_vendor(uuid, uuid), public.payout_withdraw(uuid, uuid, bigint),
  public.payout_decide(uuid, text, uuid, text, text), public.pos_refund(uuid, uuid, uuid)
to service_role;

-- ---------------------------------------------------------------------------------------------------
-- Access: school admins read their school's payouts and bank accounts (never the encrypted number);
-- only the server writes. Reconciliations are TapIn's alone.
-- ---------------------------------------------------------------------------------------------------
alter table public.bank_accounts enable row level security;
alter table public.payouts enable row level security;
alter table public.reconciliations enable row level security;
revoke all on public.bank_accounts, public.payouts, public.reconciliations from anon;
revoke all on public.reconciliations from authenticated;
revoke insert, update, delete, truncate on public.bank_accounts, public.payouts from authenticated;
revoke select on public.bank_accounts from authenticated;
grant select (id, school_id, owner, vendor_id, guardian_id, bank_code, bank_name, account_name, account_last4, name_verified, status, created_at, removed_at)
  on public.bank_accounts to authenticated;

drop policy if exists bank_accounts_read on public.bank_accounts;
create policy bank_accounts_read on public.bank_accounts for select to authenticated using (public.is_school_admin(school_id));
drop policy if exists payouts_read on public.payouts;
create policy payouts_read on public.payouts for select to authenticated
  using (public.is_school_admin(school_id) or (student_id is not null and public.is_parent_of(student_id)));

do $$
declare t text;
begin
  foreach t in array array['bank_accounts', 'payouts', 'reconciliations'] loop
    execute format('drop policy if exists mfa_required on public.%I', t);
    execute format('create policy mfa_required on public.%I as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok())', t);
  end loop;
end $$;

-- The WhatsApp assistant's WITHDRAW: which child, how much, then YES to confirm.
alter table public.whatsapp_pending drop constraint if exists whatsapp_pending_intent_check;
alter table public.whatsapp_pending add constraint whatsapp_pending_intent_check
  check (intent in ('code', 'absent', 'early', 'early_time', 'topup', 'topup_amount', 'lost', 'found',
                    'withdraw', 'withdraw_amount', 'withdraw_confirm'));

-- Daily at 07:30 Lagos: vendor settlements that are due, and the books check.
select cron.unschedule('tapin-wallet-daily') where exists (select 1 from cron.job where jobname = 'tapin-wallet-daily');
select cron.schedule('tapin-wallet-daily', '30 6 * * *', $job$
  select net.http_get(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'tapin_app_url') || '/api/cron/wallet',
    headers := jsonb_build_object('Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'tapin_cron_secret')),
    timeout_milliseconds := 30000
  );
$job$);
