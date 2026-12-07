-- Supabase security advisor: "function search path mutable". The function uses no tables, so an empty
-- search_path changes nothing it does and stops anyone from swapping in look-alike objects.
alter function public.subscription_status(date, boolean, date) set search_path = '';

-- Left as it is on purpose: the pg_net extension sits in the public schema. Supabase can't move it in place;
-- it would have to be dropped and re-created, which would break the scheduled sending (pg_cron → pg_net).
