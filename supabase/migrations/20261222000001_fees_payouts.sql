-- Fees 9c: fee money goes from the school's fee wallet to the school's own bank account.
--
-- The school admin saves the school's bank account (encrypted like a vendor's) and presses "Request payout". That
-- request is the school's approval: the payout is created approved, with the whole available fee balance held in
-- the ledger. TapIn sends the transfer from the OPay pool and marks it paid (completing the transaction) or failed
-- (releasing the money back to the fee wallet), through the existing payout_decide.
-- TapIn's fee on fees is a rate per school, 0% unless TapIn sets one.
--
-- Changes to existing tables, approved by TapIn: bank_accounts.owner gains 'school'; payouts.kind gains
-- 'school_fees'; wallet_settings gains fees_tapin_bps.

-- ---------------------------------------------------------------------------------------------- bank accounts
alter table public.bank_accounts drop constraint if exists bank_accounts_owner_check;
alter table public.bank_accounts add constraint bank_accounts_owner_check check (owner in ('vendor', 'guardian', 'school'));
alter table public.bank_accounts drop constraint if exists bank_accounts_school_owner;
alter table public.bank_accounts add constraint bank_accounts_school_owner
  check (owner <> 'school' or (vendor_id is null and guardian_id is null));
create unique index if not exists bank_accounts_school_active_uidx on public.bank_accounts (school_id) where owner = 'school' and status = 'active';

-- ---------------------------------------------------------------------------------------------- payouts
alter table public.payouts drop constraint if exists payouts_kind_check;
alter table public.payouts add constraint payouts_kind_check check (kind in ('vendor_settlement', 'withdrawal', 'school_fees'));
-- One open fee payout per school at a time.
create unique index if not exists payouts_school_fees_open_uidx on public.payouts (school_id)
  where kind = 'school_fees' and status in ('pending_approval', 'approved');

-- TapIn's fee on school fees paid out, in basis points (100 = 1%). 0 unless TapIn sets one.
alter table public.wallet_settings add column if not exists fees_tapin_bps integer not null default 0 check (fees_tapin_bps between 0 and 1000);

-- The school asks for its fee money: the whole available balance, less TapIn's fee, to its active bank account.
create or replace function public.payout_settle_fees(p_school uuid, p_actor uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b record; fw record; open_id uuid; fwid uuid; cw uuid; tw uuid; pid uuid := gen_random_uuid();
  bps integer; avail bigint; fee bigint; net bigint; lines jsonb; posted jsonb;
begin
  select id, bank_name, account_last4 into b from public.bank_accounts where school_id = p_school and owner = 'school' and status = 'active';
  if not found then return jsonb_build_object('ok', false, 'reason', 'no_bank_account'); end if;
  select id into open_id from public.payouts where school_id = p_school and kind = 'school_fees' and status in ('pending_approval', 'approved');
  if open_id is not null then return jsonb_build_object('ok', false, 'reason', 'already_open', 'payout_id', open_id); end if;

  fwid := public.ensure_wallet(p_school, 'school_fees', null, null);
  cw := public.ensure_wallet(p_school, 'clearing', null, null);
  select id, balance_kobo, held_kobo into fw from public.wallets where id = fwid for update;
  avail := fw.balance_kobo - fw.held_kobo;
  if avail <= 0 then return jsonb_build_object('ok', false, 'reason', 'nothing_to_pay'); end if;

  select coalesce((select fees_tapin_bps from public.wallet_settings where school_id = p_school), 0) into bps;
  fee := (avail * bps) / 10000;
  net := avail - fee;
  if net <= 0 then return jsonb_build_object('ok', false, 'reason', 'too_small'); end if;

  lines := jsonb_build_array(
    jsonb_build_object('wallet_id', fwid, 'direction', 'debit', 'amount_kobo', avail),
    jsonb_build_object('wallet_id', cw, 'direction', 'credit', 'amount_kobo', net));
  if fee > 0 then
    tw := public.ensure_wallet(p_school, 'tapin_fees', null, null);
    lines := lines || jsonb_build_object('wallet_id', tw, 'direction', 'credit', 'amount_kobo', fee);
  end if;

  posted := public.ledger_post(p_school, 'feepayout:' || pid, 'payout', lines, 'pending',
    'School fees: payout to the school', jsonb_build_object('payout_id', pid), p_actor, 0);
  if not (posted->>'ok')::boolean then return jsonb_build_object('ok', false, 'reason', posted->>'reason'); end if;

  insert into public.payouts (id, school_id, kind, bank_account_id, gross_kobo, fee_kobo, net_kobo, ledger_transaction_id, status, approved_by, approved_at)
  values (pid, p_school, 'school_fees', b.id, avail, fee, net, (posted->>'transaction_id')::uuid, 'approved', p_actor, now());
  return jsonb_build_object('ok', true, 'payout_id', pid, 'gross_kobo', avail, 'fee_kobo', fee, 'net_kobo', net,
    'bank_name', b.bank_name, 'account_last4', b.account_last4);
end;
$$;
revoke execute on function public.payout_settle_fees(uuid, uuid) from public, anon, authenticated;
grant execute on function public.payout_settle_fees(uuid, uuid) to service_role;
