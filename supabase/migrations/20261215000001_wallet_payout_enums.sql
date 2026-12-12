-- Wallet phase 4 messages (their own migration: a new enum value can't be used in the transaction that adds it).
alter type public.sms_type add value if not exists 'withdrawal';     -- "₦5,000 from Ada's wallet has been paid to your account ****1234"
alter type public.sms_type add value if not exists 'refund';         -- "Ada's ₦300 purchase at Tuck shop was refunded"
alter type public.sms_type add value if not exists 'wallet_notice';  -- end of term / child left: balance carries over or can be withdrawn
alter type public.sms_type add value if not exists 'vendor_paid';    -- to the vendor: "TapIn paid ₦12,000 to your account ****1234"
