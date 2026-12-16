-- TapIn for Churches: the message with a first-timer's pass (a new enum value needs its own migration).
alter type public.sms_type add value if not exists 'church_pass'; -- to a first-time parent: the link to their pass for the day
