-- Morning briefing: its own migration, because a new enum value can't be used in the transaction that adds it.
alter type public.sms_type add value if not exists 'briefing'; -- the proprietor's morning summary on WhatsApp
