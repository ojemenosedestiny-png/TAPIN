-- Backup sign-in codes: for people with two-step sign-in by WhatsApp (the Director, the accountant), so a WhatsApp
-- outage (an unpaid Meta bill, for example) can't lock them out. Ten one-time codes, shown once; making a new set
-- removes the old one.
--
-- Codes are stored only as a slow salted hash (scrypt, lib/auth/backup-codes.ts). The server creates and uses them;
-- a person can read only their own rows (to count how many are left). Nobody else, the super admin included.

create table if not exists public.sign_in_backup_codes (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references public.users (id) on delete cascade,
  salt       text not null,
  code_hash  text not null,
  created_at timestamptz not null default now(),
  used_at    timestamptz
);
create index if not exists sign_in_backup_codes_user_idx on public.sign_in_backup_codes (user_id) where used_at is null;

alter table public.sign_in_backup_codes enable row level security;
revoke all on public.sign_in_backup_codes from anon;
create policy sign_in_backup_codes_own on public.sign_in_backup_codes for select to authenticated using (user_id = auth.uid());
create policy mfa_required on public.sign_in_backup_codes as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok());
