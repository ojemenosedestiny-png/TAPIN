-- Class updates, phase 2 (own migration: enum values must be committed before use).
alter type public.user_role add value if not exists 'nurse';          -- sees the sick bay list only
alter type public.sms_type add value if not exists 'sick_bay';        -- to parents: "Ada went to the sick bay at 10:40…"
alter type public.sms_type add value if not exists 'out_of_class';    -- to the director: a child out of class too long
