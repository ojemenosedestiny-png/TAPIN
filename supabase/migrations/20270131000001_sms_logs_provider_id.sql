-- Meta's delivery receipts find a message by the id Meta gave it. Only church calls had an index for that;
-- every WhatsApp message now needs one, so a "failed" receipt doesn't read the whole message log.
create index if not exists sms_logs_provider_message on public.sms_logs (provider_message_id)
  where provider_message_id is not null;
