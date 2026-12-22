-- School OS step 2, part 4: sign-in security.
--  1. Five wrong passwords on one account lock it for 15 minutes, from wherever they come (staff, parents, students).
--     Accounts are known here only by a fingerprint (a hash made on the server): never an email or a phone number.
--  2. Two-step sign-in by WhatsApp code, offered to the Director and the accountant. Codes are stored as fingerprints,
--     last 10 minutes and allow 5 tries. No session exists until the code is right.
-- Only the server (service role) can use either table.

-- ---------------------------------------------------------------------------
-- Wrong-password locks
-- ---------------------------------------------------------------------------
create table if not exists public.sign_in_locks (
  key          text primary key check (length(key) = 64),
  fails        integer not null default 0,
  last_fail_at timestamptz not null default now(),
  locked_until timestamptz
);
alter table public.sign_in_locks enable row level security;
revoke all on public.sign_in_locks from anon, authenticated;

-- Locked until when (null: not locked).
create or replace function public.sign_in_locked(p_key text)
returns timestamptz language sql stable security definer set search_path = '' as $$
  select l.locked_until from public.sign_in_locks l where l.key = p_key and l.locked_until > now();
$$;

-- A wrong password. Fails older than the lock time don't count. Returns the lock's end once the limit is reached.
create or replace function public.sign_in_failed(p_key text, p_max integer default 5, p_lock_seconds integer default 900)
returns timestamptz language plpgsql security definer set search_path = '' as $$
declare
  v public.sign_in_locks;
begin
  if p_key is null or length(p_key) <> 64 or p_max < 1 or p_lock_seconds < 1 then raise exception 'bad sign-in key'; end if;
  insert into public.sign_in_locks as l (key, fails, last_fail_at) values (p_key, 1, now())
  on conflict (key) do update set
    fails = case
      when l.locked_until > now() then l.fails
      when l.last_fail_at < now() - make_interval(secs => p_lock_seconds) or l.locked_until is not null then 1
      else l.fails + 1 end,
    locked_until = case when l.locked_until > now() then l.locked_until else null end,
    last_fail_at = now()
  returning * into v;
  if v.locked_until is null and v.fails >= p_max then
    update public.sign_in_locks set locked_until = now() + make_interval(secs => p_lock_seconds), fails = 0
     where key = p_key returning * into v;
  end if;
  return v.locked_until;
end $$;

-- A right password: the count starts again.
create or replace function public.sign_in_succeeded(p_key text)
returns void language sql security definer set search_path = '' as $$
  delete from public.sign_in_locks where key = p_key and (locked_until is null or locked_until <= now());
$$;

revoke all on function public.sign_in_locked(text) from public, anon, authenticated;
revoke all on function public.sign_in_failed(text, integer, integer) from public, anon, authenticated;
revoke all on function public.sign_in_succeeded(text) from public, anon, authenticated;
grant execute on function public.sign_in_locked(text) to service_role;
grant execute on function public.sign_in_failed(text, integer, integer) to service_role;
grant execute on function public.sign_in_succeeded(text) to service_role;

-- ---------------------------------------------------------------------------
-- Two-step sign-in by WhatsApp code
-- ---------------------------------------------------------------------------
-- Off until the person turns it on (Account page). Only the server changes it: there is no update rule for staff.
alter table public.users add column if not exists whatsapp_two_step boolean not null default false;

-- One code waiting per person: to finish a sign-in, or to turn the setting on.
create table if not exists public.sign_in_codes (
  user_id      uuid primary key references auth.users (id) on delete cascade,
  purpose      text not null check (purpose in ('sign_in', 'enable')),
  code_hash    text not null check (length(code_hash) = 64),
  pending_hash text check (pending_hash is null or length(pending_hash) = 64), -- the browser that typed the password
  landing      text,                                                           -- the role of the page they used
  phone_tail   text,
  attempts     integer not null default 0,
  sends        integer not null default 1,
  expires_at   timestamptz not null,
  created_at   timestamptz not null default now()
);
alter table public.sign_in_codes enable row level security;
revoke all on public.sign_in_codes from anon, authenticated;
