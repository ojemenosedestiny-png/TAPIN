-- Fees 9b: parents pay school fees online through OPay, any amount up to what's owed.
--
-- Each bill has a pay link (/pay/<code>). The parent chooses how much to pay and goes to OPay's checkout. When OPay
-- confirms the payment (TapIn asks OPay itself, signed; it never trusts the callback alone), the ledger moves the
-- amount from the school's clearing wallet (the OPay pool) to the school's new "school_fees" wallet under the
-- reference "fee:<reference>", so a payment can only ever count once. The fee payment is marked paid, the bill
-- updates itself, and the receipt goes to the parent on WhatsApp. The money waits in the school_fees wallet until
-- it is paid out to the school's bank account (9c).
--
-- Changes to existing tables, approved by TapIn: wallets.kind gains 'school_fees', ledger_transactions.kind gains
-- 'fee_payment', ensure_wallet accepts 'school_fees'.

-- ---------------------------------------------------------------------------------------------- the ledger
alter table public.wallets drop constraint if exists wallets_kind_check;
alter table public.wallets add constraint wallets_kind_check
  check (kind in ('student', 'vendor', 'clearing', 'tapin_fees', 'school_commission', 'school_fees'));
-- Fee money can never be paid out twice: the school's fee wallet never goes below zero.
alter table public.wallets drop constraint if exists wallets_school_fees_floor;
alter table public.wallets add constraint wallets_school_fees_floor check (kind <> 'school_fees' or balance_kobo - held_kobo >= 0);

drop index if exists public.wallets_system_uidx;
create unique index if not exists wallets_system_uidx on public.wallets (school_id, kind)
  where kind in ('clearing', 'tapin_fees', 'school_commission', 'school_fees');

alter table public.ledger_transactions drop constraint if exists ledger_transactions_kind_check;
alter table public.ledger_transactions add constraint ledger_transactions_kind_check
  check (kind in ('topup', 'purchase', 'refund', 'payout', 'fee', 'commission', 'adjustment', 'reversal', 'fee_payment'));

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
  elsif p_kind in ('clearing', 'tapin_fees', 'school_commission', 'school_fees') then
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
revoke execute on function public.ensure_wallet(uuid, text, uuid, uuid) from public, anon, authenticated;
grant execute on function public.ensure_wallet(uuid, text, uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------------------------- fee payments
alter table public.fee_payments add column if not exists source text check (source is null or source in ('link', 'whatsapp'));
alter table public.fee_payments add column if not exists provider_order text check (provider_order is null or length(provider_order) <= 100);
alter table public.fee_payments add column if not exists provider_status jsonb; -- OPay's verified answer: no card or bank details
alter table public.fee_payments add column if not exists ledger_transaction_id uuid references public.ledger_transactions (id);
alter table public.fee_payments add column if not exists checked_at timestamptz;
alter table public.fee_payments drop constraint if exists fee_payments_opay_ref;
alter table public.fee_payments add constraint fee_payments_opay_ref check (method <> 'opay' or reference ~ '^TAPIN-FEE-[0-9A-F]{12}$');
-- An online payment counts only once the ledger has the money.
alter table public.fee_payments drop constraint if exists fee_payments_opay_ledger;
alter table public.fee_payments add constraint fee_payments_opay_ledger check (method <> 'opay' or (status = 'paid') = (ledger_transaction_id is not null));
create index if not exists fee_payments_pending on public.fee_payments (created_at) where status = 'pending';

-- When the bill was sent to the parents on WhatsApp.
alter table public.fee_bills add column if not exists sent_at timestamptz;

-- A dashboard notice when a parent pays a bill that was cancelled meanwhile (the school refunds or moves it).
alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('unknown_card', 'device_offline', 'late_arrival', 'sms_failed', 'allowance', 'attendance_watch',
                  'pickup_denied', 'emergency',
                  'handover_flag', 'early_pickup', 'code_lock', 'renewal_due',
                  'staff_late', 'staff_early', 'staff_pin', 'staff_no_checkout',
                  'no_card', 'wallet', 'absence_chase', 'missing_child', 'pattern', 'teacher_note', 'fees'));
