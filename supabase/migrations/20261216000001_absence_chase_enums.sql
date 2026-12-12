-- New message types for the absence chase and the daily wrap-up (own migration: enum values must be committed
-- before they are used).
alter type public.sms_type add value if not exists 'absence_chase'; -- "Is Ada coming to school today? Reply 1 Sick ..."
alter type public.sms_type add value if not exists 'wrapup';        -- end-of-day (or Friday) wrap-up per child
