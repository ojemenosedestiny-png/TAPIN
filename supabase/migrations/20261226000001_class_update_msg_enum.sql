-- Class updates, phase 2b (own migration: enum values must be committed before use).
alter type public.sms_type add value if not exists 'class_update'; -- to parents who chose lesson updates
