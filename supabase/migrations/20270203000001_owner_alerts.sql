-- Owner alerts: problems with kiosks (and the message queue, and the nightly backup) sent to the owner's own
-- WhatsApp as they happen, then "fixed" when they clear, plus a short report every morning.
--
-- * owner_alert_settings: one row; the owner's personal number. Super admin only. Kept out of
--   platform_settings on purpose: school admins can read that table (it prints on their invoices).
-- * owner_incidents: one row per problem, from when it started to when it cleared, with what was sent.
-- * owner_offline_devices(): which kiosks are silent right now in their school or church hours. Read only:
--   the same rules as check_offline_devices(), which keeps telling the school's own dashboard as before.
-- The sweep itself runs in /api/cron/send (every 2 minutes), which also sends the WhatsApp messages.

create table if not exists public.owner_alert_settings (
  id             boolean primary key default true check (id),
  phone          text check (phone is null or phone ~ '^\+234[789][01][0-9]{8}$'),
  enabled        boolean not null default true,
  daily_report   boolean not null default true,
  last_report_on date,
  updated_at     timestamptz not null default now()
);
insert into public.owner_alert_settings (id) values (true) on conflict do nothing;

create table if not exists public.owner_incidents (
  id          bigint generated always as identity primary key,
  key         text not null unique,   -- e.g. device:<id>:<last_seen>, so one offline spell is one incident
  kind        text not null check (kind in ('device_offline', 'device_not_started', 'messages_failing', 'backup_missing')),
  school_id   uuid references public.schools (id) on delete cascade,
  device_id   uuid references public.devices (id) on delete cascade,
  summary     text not null,          -- what the owner was told; never a child's name
  opened_at   timestamptz not null default now(),
  resolved_at timestamptz,
  sent_at     timestamptz,            -- the "problem" message
  resolved_sent_at timestamptz,       -- the "fixed" message
  last_error  text
);
create index if not exists owner_incidents_open_idx on public.owner_incidents (opened_at desc) where resolved_at is null;
create index if not exists owner_incidents_recent_idx on public.owner_incidents (opened_at desc);

alter table public.owner_alert_settings enable row level security;
alter table public.owner_incidents enable row level security;
revoke all on public.owner_alert_settings, public.owner_incidents from anon;
-- Read by the super admin only. Every write goes through the server (service role).
create policy owner_alert_settings_select on public.owner_alert_settings for select to authenticated using (public.is_super_admin());
create policy owner_incidents_select on public.owner_incidents for select to authenticated using (public.is_super_admin());
create policy mfa_required on public.owner_alert_settings as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok());
create policy mfa_required on public.owner_incidents as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok());

-- Kiosks that are silent now, inside their hours:
--   schools: a school day, from an hour before resumption to an hour after closing;
--   churches: a tablet used in the last two weeks, while a service is open.
-- seen_today: false when the kiosk hasn't been on at all today (the sweep then waits until opening time
-- before calling it a problem, so a kiosk simply not switched on yet at 6:30 isn't news).
create or replace function public.owner_offline_devices(p_now timestamptz default now())
returns table (device_id uuid, device_name text, school_id uuid, school_name text, kind text,
               last_seen timestamptz, seen_today boolean, past_opening boolean)
language plpgsql stable security definer set search_path = '' as $$
declare
  d record;
  v_local timestamp;
begin
  for d in
    select dv.id, dv.name, dv.last_seen, sc.id as sid, sc.name as sname, sc.timezone, sc.resumption_time, sc.closing_time, sc.kind as skind
    from public.devices dv join public.schools sc on sc.id = dv.school_id
    where dv.revoked_at is null
      and dv.last_seen is not null
      and dv.last_seen < p_now - interval '10 minutes'
  loop
    v_local := p_now at time zone d.timezone;
    if d.skind = 'church' then
      continue when d.last_seen < p_now - interval '14 days'
        or not exists (select 1 from public.service_sessions s where s.school_id = d.sid and s.status = 'open' and p_now between s.opens_at + interval '10 minutes' and s.ends_at);
      device_id := d.id; device_name := d.name; school_id := d.sid; school_name := d.sname; kind := d.skind;
      last_seen := d.last_seen; seen_today := (d.last_seen at time zone d.timezone)::date = v_local::date; past_opening := true;
      return next;
    else
      continue when not public.is_school_day(d.sid, v_local::date);
      continue when v_local::time < d.resumption_time - interval '1 hour' or v_local::time > d.closing_time + interval '1 hour';
      device_id := d.id; device_name := d.name; school_id := d.sid; school_name := d.sname; kind := d.skind;
      last_seen := d.last_seen;
      seen_today := (d.last_seen at time zone d.timezone)::date = v_local::date;
      past_opening := v_local::time >= d.resumption_time + interval '15 minutes';
      return next;
    end if;
  end loop;
end;
$$;
revoke all on function public.owner_offline_devices(timestamptz) from public, anon, authenticated;
grant execute on function public.owner_offline_devices(timestamptz) to service_role;
