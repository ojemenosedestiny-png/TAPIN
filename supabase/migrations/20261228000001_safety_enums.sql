-- Child safety (own migration: enum values must be committed before use).
alter type public.sms_type add value if not exists 'safety_alert';       -- to safety leads / the principal: open the Safety page
alter type public.sms_type add value if not exists 'incident_affected';  -- to parents of a child affected by an incident (phase 4b)
alter type public.sms_type add value if not exists 'incident_involved';  -- to parents of a child involved in an incident (phase 4b)
