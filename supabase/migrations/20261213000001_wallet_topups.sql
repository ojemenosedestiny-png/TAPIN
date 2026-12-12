-- Wallet phase 2: parents top up a child's wallet through OPay.
--
-- A parent asks on WhatsApp ("9 Top up wallet"), picks the child and the amount, and gets an OPay checkout link.
-- When OPay says the payment succeeded (TapIn asks OPay itself, signed; it never trusts the callback alone), the
-- ledger moves the amount from the school's clearing wallet (the OPay pool) to the child's wallet under the
-- reference "topup:<reference>", so the same payment can never credit twice. Then the receipt goes on WhatsApp.

create table if not exists public.wallet_settings (
  school_id       uuid primary key references public.schools (id) on delete cascade,
  min_topup_kobo  bigint not null default 50000 check (min_topup_kobo between 10000 and 10000000),     -- ₦500
  max_topup_kobo  bigint not null default 5000000 check (max_topup_kobo between 10000 and 100000000),  -- ₦50,000
  updated_by      uuid references public.users (id) on delete set null,
  updated_at      timestamptz not null default now(),
  check (max_topup_kobo >= min_topup_kobo)
);

create table if not exists public.topups (
  id                    uuid primary key default gen_random_uuid(),
  school_id             uuid not null references public.schools (id) on delete cascade,
  student_id            uuid not null references public.students (id),
  guardian_id           uuid references public.guardians (id) on delete set null,
  reference             text not null unique check (reference ~ '^TAPIN-TOP-[0-9A-F]{12}$'),
  amount_kobo           bigint not null check (amount_kobo > 0),
  -- pending: waiting for the parent to pay. paid: credited. failed / cancelled / expired: no money moved.
  -- unapplied: OPay took the money but the wallet couldn't take it (closed): the school refunds the parent.
  status                text not null default 'pending'
                          check (status in ('pending', 'paid', 'failed', 'cancelled', 'expired', 'unapplied')),
  source                text not null default 'whatsapp' check (source in ('whatsapp', 'portal')),
  provider_order        text check (provider_order is null or length(provider_order) <= 100),
  provider_status       jsonb,   -- OPay's verified answer (status, amount, currency, order): no card or bank details
  ledger_transaction_id uuid references public.ledger_transactions (id),
  created_at            timestamptz not null default now(),
  checked_at            timestamptz,
  paid_at               timestamptz,
  check ((status = 'paid') = (ledger_transaction_id is not null and paid_at is not null))
);
create index if not exists topups_school_idx on public.topups (school_id, created_at desc);
create index if not exists topups_student_idx on public.topups (student_id, created_at desc);
create index if not exists topups_pending_idx on public.topups (created_at) where status = 'pending';

create or replace function public.check_topup_refs() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.students s where s.id = new.student_id and s.school_id = new.school_id) then
    raise exception 'student belongs to another school';
  end if;
  return new;
end;
$$;
drop trigger if exists topups_refs on public.topups;
create trigger topups_refs before insert or update of school_id, student_id on public.topups
  for each row execute function public.check_topup_refs();

-- Access: the school's admins and the child's parents may read; only the server writes.
alter table public.wallet_settings enable row level security;
alter table public.topups enable row level security;
revoke all on public.wallet_settings, public.topups from anon;
revoke insert, update, delete, truncate on public.wallet_settings, public.topups from authenticated;

drop policy if exists wallet_settings_read on public.wallet_settings;
create policy wallet_settings_read on public.wallet_settings for select to authenticated
  using (public.is_school_member(school_id));
drop policy if exists topups_read on public.topups;
create policy topups_read on public.topups for select to authenticated
  using (public.is_school_admin(school_id) or public.is_parent_of(student_id));

drop policy if exists mfa_required on public.wallet_settings;
create policy mfa_required on public.wallet_settings as restrictive for all to authenticated
  using (public.mfa_ok()) with check (public.mfa_ok());
drop policy if exists mfa_required on public.topups;
create policy mfa_required on public.topups as restrictive for all to authenticated
  using (public.mfa_ok()) with check (public.mfa_ok());

-- A dashboard notice when a paid top-up couldn't be credited (the school refunds the parent).
alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('unknown_card', 'device_offline', 'late_arrival', 'sms_failed', 'allowance', 'attendance_watch',
                  'pickup_denied', 'emergency',
                  'handover_flag', 'early_pickup', 'code_lock', 'renewal_due',
                  'staff_late', 'staff_early', 'staff_pin', 'staff_no_checkout',
                  'no_card', 'wallet'));

-- The WhatsApp assistant's follow-up questions: "Which child?" and "How much?" for a top-up.
alter table public.whatsapp_pending drop constraint if exists whatsapp_pending_intent_check;
alter table public.whatsapp_pending add constraint whatsapp_pending_intent_check
  check (intent in ('code', 'absent', 'early', 'early_time', 'topup', 'topup_amount'));
