-- App errors (owner alerts, part 3a): server errors TapIn catches itself, one row per distinct error with a count,
-- so the owner hears about a new error on WhatsApp and, later, can ask the Claude agent to fix it.
--
-- Written by the server only (service role) through record_app_error(), which merges repeats atomically.
-- Messages are cleaned before they get here (lib/app-errors.ts): no emails, phone numbers or values from the
-- database's "Key (...)=(...)" details. No children's names are ever written on purpose.

create table if not exists public.app_errors (
  id           bigint generated always as identity primary key,
  fingerprint  text not null unique,          -- where + the message with numbers and ids taken out
  ref          text not null unique,          -- short code the owner sees, e.g. E7K2Q
  source       text not null check (source in ('render', 'route', 'action', 'proxy', 'background')),
  route        text not null,                 -- e.g. /app/(dashboard)/wallet/page or the background job's name
  method       text,
  message      text not null,
  stack        text,                          -- the top frames, file paths only (for the agent, later)
  count        integer not null default 1,
  first_seen   timestamptz not null default now(),
  last_seen    timestamptz not null default now(),
  alerted_at   timestamptz,                   -- last WhatsApp to the owner about it
  alerted_count integer not null default 0,   -- count when the owner was last told
  status       text not null default 'open' check (status in ('open', 'ignored', 'fixed'))
);
create index if not exists app_errors_recent_idx on public.app_errors (last_seen desc);

alter table public.app_errors enable row level security;
revoke all on public.app_errors from anon;
create policy app_errors_select on public.app_errors for select to authenticated using (public.is_super_admin());
create policy mfa_required on public.app_errors as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok());

-- Records one occurrence: a new error gets a row (and a short ref), a repeat adds one to its count.
-- An error marked fixed that happens again is opened again.
create or replace function public.record_app_error(p_fingerprint text, p_source text, p_route text, p_method text, p_message text, p_stack text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_ref text;
begin
  v_ref := 'E' || upper(substr(md5(p_fingerprint), 1, 5));
  insert into public.app_errors (fingerprint, ref, source, route, method, message, stack)
  values (p_fingerprint, v_ref, p_source, left(p_route, 200), left(p_method, 10), left(p_message, 500), left(p_stack, 2000))
  on conflict (fingerprint) do update
    set count = public.app_errors.count + 1,
        last_seen = now(),
        status = case when public.app_errors.status = 'fixed' then 'open' else public.app_errors.status end;
exception when unique_violation then
  -- Two different errors with the same 5-character ref (rare): give this one a longer ref.
  insert into public.app_errors (fingerprint, ref, source, route, method, message, stack)
  values (p_fingerprint, 'E' || upper(substr(md5(p_fingerprint), 1, 8)), p_source, left(p_route, 200), left(p_method, 10), left(p_message, 500), left(p_stack, 2000))
  on conflict (fingerprint) do update set count = public.app_errors.count + 1, last_seen = now();
end;
$$;
revoke all on function public.record_app_error(text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.record_app_error(text, text, text, text, text, text) to service_role;

-- Errors are kept 90 days after they last happened.
select cron.schedule('tapin-app-errors-cleanup', '53 3 * * *', $$delete from public.app_errors where last_seen < now() - interval '90 days'$$);
