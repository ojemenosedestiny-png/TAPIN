-- Message type for pattern alerts (own migration: enum values must be committed before use).
alter type public.sms_type add value if not exists 'pattern'; -- "We noticed that Ada has been late the last 3 Mondays."
