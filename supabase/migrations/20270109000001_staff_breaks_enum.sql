-- Office stepping out: a staff member's tap when they come back (a new enum value needs its own migration).
alter type public.tap_result add value if not exists 'staff_back';
