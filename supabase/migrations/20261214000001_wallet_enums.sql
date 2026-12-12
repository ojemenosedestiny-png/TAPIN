-- Wallet messages (their own migration: a new enum value can't be used in the transaction that adds it).
alter type public.sms_type add value if not exists 'topup';        -- receipt: money added to the wallet
alter type public.sms_type add value if not exists 'purchase';     -- "Ada bought a meat pie and juice (₦800)"
alter type public.sms_type add value if not exists 'low_balance';  -- balance dropped below the parent's alert amount
alter type public.sms_type add value if not exists 'card_frozen';  -- confirmation after the parent replies LOST
