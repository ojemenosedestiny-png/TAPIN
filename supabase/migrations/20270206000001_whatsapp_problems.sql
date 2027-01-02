-- WhatsApp problems (System health): what Meta says when it won't deliver a message, grouped by Meta's error code,
-- so the owner can see what happened and what to do (for example an unpaid Meta bill, #131042).
--
-- One row per error code, plus one row with code '_delivered' whose last_seen is the last time WhatsApp delivered
-- a message: a problem last seen before that has cleared.
-- Written by the server only (service role) through record_whatsapp_status(). No phone numbers or message text.

create table if not exists public.whatsapp_problems (
  code        text primary key check (code ~ '^(_delivered|unknown|[0-9]{1,8})$'),
  title       text not null,
  details     text,                          -- Meta's explanation, cleaned (no long numbers)
  link        text check (link is null or link ~ '^https://([a-z]+\.)?facebook\.com/'),
  count       integer not null default 1,    -- messages affected since the problem (re)started
  first_seen  timestamptz not null default now(),
  last_seen   timestamptz not null default now(),
  alerted_at  timestamptz                    -- last WhatsApp to the owner about it
);

alter table public.whatsapp_problems enable row level security;
revoke all on public.whatsapp_problems from anon;
create policy whatsapp_problems_select on public.whatsapp_problems for select to authenticated using (public.is_super_admin());
create policy mfa_required on public.whatsapp_problems as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok());

-- One delivery report. p_code null = a message was delivered (or read). A problem that had cleared starts its count again.
create or replace function public.record_whatsapp_status(p_code text, p_title text, p_details text, p_link text)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_delivered timestamptz;
begin
  if p_code is null then
    insert into public.whatsapp_problems (code, title, count) values ('_delivered', 'Delivered', 1)
    on conflict (code) do update set last_seen = now(), count = public.whatsapp_problems.count + 1;
    return;
  end if;
  select last_seen into v_delivered from public.whatsapp_problems where code = '_delivered';
  insert into public.whatsapp_problems (code, title, details, link)
  values (p_code, left(p_title, 200), left(p_details, 500), p_link)
  on conflict (code) do update set
    title = excluded.title,
    details = excluded.details,
    link = coalesce(excluded.link, public.whatsapp_problems.link),
    count = case when v_delivered is not null and public.whatsapp_problems.last_seen < v_delivered then 1 else public.whatsapp_problems.count + 1 end,
    first_seen = case when v_delivered is not null and public.whatsapp_problems.last_seen < v_delivered then now() else public.whatsapp_problems.first_seen end,
    last_seen = now();
end;
$$;
revoke all on function public.record_whatsapp_status(text, text, text, text) from public, anon, authenticated;
grant execute on function public.record_whatsapp_status(text, text, text, text) to service_role;
