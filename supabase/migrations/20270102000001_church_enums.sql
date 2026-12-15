-- TapIn for Churches: message types (new enum values need their own migration before they can be used).
alter type public.sms_type add value if not exists 'church_checkin';    -- to a family's parents: checked in, with the pickup code
alter type public.sms_type add value if not exists 'church_call';       -- to parents: please come, your child needs you (phase 4)
alter type public.sms_type add value if not exists 'church_pickup';     -- to parents: collected by (phase 3)
alter type public.sms_type add value if not exists 'church_uncollected'; -- still waiting after the service (phase 5)
alter type public.sms_type add value if not exists 'church_welcome';    -- thank you for worshipping with us (phase 6)
