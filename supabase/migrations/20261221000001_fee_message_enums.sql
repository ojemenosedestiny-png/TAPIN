-- Fees 9b: the WhatsApp messages about school fees (their own migration: a new enum value can't be used in the
-- transaction that adds it).
alter type public.sms_type add value if not exists 'fee_bill';     -- "Ada's fees for First Term: ₦155,000. Pay here: ..."
alter type public.sms_type add value if not exists 'fee_reminder'; -- 7 days before the due date, on the day, then weekly
alter type public.sms_type add value if not exists 'fee_receipt';  -- "We received ₦50,000 for Ada's fees. Still owing: ..."
