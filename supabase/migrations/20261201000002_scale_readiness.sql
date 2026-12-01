-- Ready for ~100 schools of 1,000–2,000 students (≈150,000 students, ~300,000 taps and messages a school day).

-- 1. Old raw logs are cleared nightly; attendance itself is kept (the leaver retention job still applies).
--    Taps: 13 months (a full school year plus a term to look back on). Message logs: 6 months.
--    Lessons and drop-off/pickup records keep their history: their link to a cleared tap is set to null.
alter table public.lessons drop constraint if exists lessons_start_tap_id_fkey,
  add constraint lessons_start_tap_id_fkey foreign key (start_tap_id) references public.tap_events (id) on delete set null;
alter table public.handovers drop constraint if exists handovers_child_tap_id_fkey,
  add constraint handovers_child_tap_id_fkey foreign key (child_tap_id) references public.tap_events (id) on delete set null;
alter table public.handovers drop constraint if exists handovers_person_tap_id_fkey,
  add constraint handovers_person_tap_id_fkey foreign key (person_tap_id) references public.tap_events (id) on delete set null;

-- The clean-up finds old rows by time alone.
create index if not exists tap_events_tapped_at_idx on public.tap_events (tapped_at);
create index if not exists sms_logs_created_at_idx on public.sms_logs (created_at);

-- In batches, so a large first clean-up never locks the tables for long. Up to 2 million rows a night each.
create or replace function public.prune_old_logs() returns jsonb
language plpgsql security definer set search_path = public, pg_catalog as $$
declare
  taps bigint := 0;
  msgs bigint := 0;
  n bigint;
begin
  for i in 1..100 loop
    delete from public.tap_events where id in (select id from public.tap_events where tapped_at < now() - interval '13 months' limit 20000);
    get diagnostics n = row_count;
    taps := taps + n;
    exit when n < 20000;
  end loop;
  for i in 1..100 loop
    delete from public.sms_logs where id in (
      select id from public.sms_logs where created_at < now() - interval '6 months' and status in ('sent', 'failed', 'skipped') limit 20000);
    get diagnostics n = row_count;
    msgs := msgs + n;
    exit when n < 20000;
  end loop;
  return jsonb_build_object('taps', taps, 'messages', msgs);
end;
$$;
revoke all on function public.prune_old_logs() from public, anon, authenticated;

select cron.unschedule('tapin-logs-retention') where exists (select 1 from cron.job where jobname = 'tapin-logs-retention');
select cron.schedule('tapin-logs-retention', '47 2 * * *', $$select public.prune_old_logs();$$);

-- 2. Security rules: auth.uid() once per query instead of once per row (Supabase advisor "auth_rls_initplan").
alter policy users_select on public.users
  using ((id = (select auth.uid())) or (school_id = public.current_school_id()) or public.is_super_admin());
alter policy mfa_required on public.users
  using (public.mfa_ok() or (id = (select auth.uid()))) with check (public.mfa_ok());
alter policy excusals_insert on public.excusals
  with check (public.is_school_member(school_id) and public.can_view_student(student_id) and (created_by = (select auth.uid())));
alter policy early_releases_insert on public.early_releases
  with check ((approved_by = (select auth.uid()))
    and (public.is_school_admin(school_id) or ((holder_type = 'student'::public.holder_type) and public.can_view_student(holder_id))));

-- 3. Numbers for the Platform → System health page (server only, read with the service key).
create or replace function public.platform_health() returns jsonb
language sql security definer set search_path = public, pg_catalog as $$
  select jsonb_build_object(
    'db_bytes', pg_database_size(current_database()),
    'max_connections', current_setting('max_connections')::int,
    'connections', (select count(*) from pg_stat_activity),
    'active_connections', (select count(*) from pg_stat_activity where state = 'active'),
    'schools', (select count(*) from public.schools),
    'students', (select count(*) from public.students where status = 'active'),
    'taps_last_hour', (select count(*) from public.tap_events where tapped_at > now() - interval '1 hour'),
    'taps_last_24h', (select count(*) from public.tap_events where tapped_at > now() - interval '24 hours'),
    'peak_taps_per_minute', (select coalesce(max(c), 0) from (
      select count(*) as c from public.tap_events where tapped_at > now() - interval '24 hours' group by date_trunc('minute', tapped_at)) m),
    'messages_queued', (select count(*) from public.sms_logs where status = 'queued'),
    'messages_failed_24h', (select count(*) from public.sms_logs where status = 'failed' and created_at > now() - interval '24 hours'),
    'tables', (select coalesce(jsonb_agg(jsonb_build_object('name', relname, 'rows', n_live_tup, 'bytes', pg_total_relation_size(relid))
      order by pg_total_relation_size(relid) desc), '[]'::jsonb) from (
        select relname, relid, n_live_tup from pg_stat_user_tables where schemaname = 'public'
        order by pg_total_relation_size(relid) desc limit 12) t)
  );
$$;
revoke all on function public.platform_health() from public, anon, authenticated;
grant execute on function public.platform_health() to service_role;
