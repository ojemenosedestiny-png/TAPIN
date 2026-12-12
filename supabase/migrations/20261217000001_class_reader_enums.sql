-- Message types for missing-child alerts (own migration: enum values must be committed before use).
alter type public.sms_type add value if not exists 'missing_child';  -- to the director: in at the gate, not in class
alter type public.sms_type add value if not exists 'missing_parent'; -- to parents, if nobody clears it in time
alter type public.sms_type add value if not exists 'missing_clear';  -- to parents who were told: all clear
