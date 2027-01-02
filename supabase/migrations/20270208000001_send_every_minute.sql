-- The message sender runs every minute instead of every 2 minutes.
--
-- Why: about 4 in 10 calls to /api/cron/send failed within milliseconds with "Error in the HTTP2 framing layer",
-- never two in a row, each about 2 minutes after a success. pg_net reuses its connection to Vercel, and after ~2
-- idle minutes Vercel has closed it: the call fails before it reaches the app, and the next one (on a fresh
-- connection) works. So about every other run was lost and messages waited up to 4 minutes. Every minute keeps the
-- connection in use; and even if a call still fails, the next one is a minute later, as often as before.
--
-- Safe to run more often: claim_sms hands each message to one run only, and the sweeps are once-only by design.
-- setup_sms_sender() is updated too, so setting the sender up again keeps the new schedule.

create or replace function public.setup_sms_sender(p_url text, p_secret text)
returns text language plpgsql security definer set search_path = '' as $$
begin
  if p_url !~ '^https://[a-z0-9.-]+(:[0-9]+)?/?$' then raise exception 'App URL must be https://host'; end if;
  if length(p_secret) < 16 then raise exception 'CRON_SECRET must be at least 16 characters'; end if;

  delete from vault.secrets where name in ('tapin_app_url', 'tapin_cron_secret');
  perform vault.create_secret(rtrim(p_url, '/'), 'tapin_app_url');
  perform vault.create_secret(p_secret, 'tapin_cron_secret');

  perform public.schedule_sms_sender();
  return 'SMS sender scheduled every minute for ' || rtrim(p_url, '/');
end;
$$;

create or replace function public.schedule_sms_sender()
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform cron.unschedule(jobid) from cron.job where jobname in ('tapin-send-2min', 'tapin-send-1min');
  perform cron.schedule('tapin-send-1min', '* * * * *', $job$
    select net.http_get(
      url := (select decrypted_secret from vault.decrypted_secrets where name = 'tapin_app_url') || '/api/cron/send',
      headers := jsonb_build_object('Authorization', 'Bearer ' || (select decrypted_secret from vault.decrypted_secrets where name = 'tapin_cron_secret')),
      timeout_milliseconds := 55000
    );
  $job$);
end;
$$;

revoke execute on function public.setup_sms_sender(text, text) from public, anon, authenticated;
grant execute on function public.setup_sms_sender(text, text) to service_role;
revoke execute on function public.schedule_sms_sender() from public, anon, authenticated;
grant execute on function public.schedule_sms_sender() to service_role;

-- Switch the running job now (only if the sender was set up: the URL and secret are in the vault).
do $$
begin
  if exists (select 1 from vault.secrets where name = 'tapin_app_url') then
    perform public.schedule_sms_sender();
  end if;
end;
$$;
