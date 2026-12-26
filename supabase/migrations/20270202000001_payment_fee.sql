-- The parent pays Flutterwave's fee. TapIn adds just enough to each online payment that, after Flutterwave takes its
-- cut, the full amount reaches the wallet or bill, and the pooled balance matches the books.
-- The rate and cap are set by the super admin on Platform → Billing (0 = no fee added, as before).
-- Each payment keeps the fee it was charged, so it is checked against what Flutterwave says was paid.
-- New columns only, with defaults: existing rows have a fee of 0 and settle exactly as before.

alter table public.platform_settings
  add column if not exists flw_fee_bps integer not null default 150 check (flw_fee_bps between 0 and 1000),
  add column if not exists flw_fee_cap_kobo bigint not null default 200000 check (flw_fee_cap_kobo >= 0);

alter table public.topups             add column if not exists fee_kobo bigint not null default 0 check (fee_kobo >= 0);
alter table public.fee_payments       add column if not exists fee_kobo bigint not null default 0 check (fee_kobo >= 0);
alter table public.admission_payments add column if not exists fee_kobo bigint not null default 0 check (fee_kobo >= 0);
alter table public.invoice_payments   add column if not exists fee numeric(12, 2) not null default 0 check (fee >= 0);
