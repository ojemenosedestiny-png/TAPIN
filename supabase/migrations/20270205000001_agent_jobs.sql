-- Agent jobs (owner alerts, part 3b): the owner replies "FIX E7K2Q" on WhatsApp, TapIn starts the Claude fix
-- workflow on GitHub, and the workflow reports back here. One row per fix attempt.
--
-- Written by the server only (service role). The super admin can read it on System health.
-- Nothing here holds personal data: the error ref, the pull request and Claude's short summary of the change.

create table if not exists public.agent_jobs (
  id             bigint generated always as identity primary key,
  error_ref      text not null,
  status         text not null default 'requested'
                 check (status in ('requested', 'running', 'ready', 'failed', 'shipped', 'undone', 'expired')),
  branch         text,
  pr_number      integer,
  pr_url         text,
  summary        text,                    -- Claude's one or two sentences about the change
  files_changed  integer,
  tests_passed   boolean,
  touches_money  boolean,                 -- wallet, payments, payouts, fees, till: never shipped from WhatsApp
  failure        text,                    -- why it didn't work, in plain words
  ship_code_hash text,                    -- part 3c: the code the owner replies with, stored only as a hash
  requested_at   timestamptz not null default now(),
  started_at     timestamptz,
  ready_at       timestamptz,
  shipped_at     timestamptz,
  expires_at     timestamptz not null default now() + interval '24 hours'
);
create index if not exists agent_jobs_recent_idx on public.agent_jobs (requested_at desc);
-- Only one fix runs at a time.
create unique index if not exists agent_jobs_one_active on public.agent_jobs ((true)) where status in ('requested', 'running');

alter table public.agent_jobs enable row level security;
revoke all on public.agent_jobs from anon;
create policy agent_jobs_select on public.agent_jobs for select to authenticated using (public.is_super_admin());
create policy mfa_required on public.agent_jobs as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok());
