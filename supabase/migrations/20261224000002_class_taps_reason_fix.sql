-- class_taps_reason_check let a card tap "out" with no reason through: "null in (...)" is unknown, and a check
-- constraint only refuses false. Same rule, with the reason required where it must be set.
alter table public.class_taps drop constraint if exists class_taps_reason_check;
alter table public.class_taps add constraint class_taps_reason_check check (
  case
    when source = 'tap' and direction = 'in' then reason is null
    when source = 'tap' and direction = 'out' then coalesce(reason in ('toilet', 'sick_bay', 'library', 'office', 'other'), false)
    when source = 'teacher' and direction = 'in' then coalesce(reason = 'with_me', false)
    when source = 'teacher' and direction = 'out' then coalesce(reason in ('sick_bay', 'excused', 'absent'), false)
    else false
  end
);
