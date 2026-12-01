-- The dashboard reads and clears the kiosk's pickup-code lock (Today → Needs action, Devices → Unlock).
-- Those columns were added after the devices column grants (foundation), so school admins got
-- "permission denied" (403) and the lock never showed. Row access is still limited by the devices policies
-- (own school; update only for school admins).
grant select (code_failures, code_locked_until) on public.devices to authenticated;
grant update (code_failures, code_locked_until) on public.devices to authenticated;
