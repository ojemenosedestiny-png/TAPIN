-- Photo at every tap (feature "photo_snap").
--
-- The kiosk snaps the child at each tap in and out (only children whose parents gave photo consent), and the
-- adult who taps at pickup. The photo is kept privately with the tap (tap_events.photo_path, the column staff
-- check-in photos already use) in the private "photos" bucket at <school>/tap-photos/<date>/<tap id>.jpg,
-- and the parent's WhatsApp alert carries it. Photos are deleted after the school's retention period.
-- No public links: WhatsApp gets the photo by upload, and staff see it through short-lived signed links.

create table if not exists public.photo_snap_settings (
  school_id      uuid primary key references public.schools (id) on delete cascade,
  retention_days integer not null default 30 check (retention_days between 1 and 365),
  snap_adults    boolean not null default true,  -- also snap the adult who taps at pickup / drop-off
  updated_by     uuid references public.users (id) on delete set null,
  updated_at     timestamptz not null default now()
);

alter table public.photo_snap_settings enable row level security;
revoke all on public.photo_snap_settings from anon;
revoke insert, update, delete, truncate on public.photo_snap_settings from authenticated;
drop policy if exists photo_snap_settings_read on public.photo_snap_settings;
create policy photo_snap_settings_read on public.photo_snap_settings for select to authenticated
  using (public.is_school_member(school_id));
drop policy if exists mfa_required on public.photo_snap_settings;
create policy mfa_required on public.photo_snap_settings as restrictive for all to authenticated
  using (public.mfa_ok()) with check (public.mfa_ok());

-- Finding the alerts waiting for a tap's photo, and a school's tap photos for the gate timeline.
create index if not exists sms_logs_photo_tap_idx on public.sms_logs ((vars ->> 'photo_tap')) where status = 'queued' and vars ? 'photo_tap';
create index if not exists tap_events_photo_idx on public.tap_events (school_id, tapped_at desc) where photo_path is not null;

update public.features set status = 'live', updated_at = now() where key = 'photo_snap';
