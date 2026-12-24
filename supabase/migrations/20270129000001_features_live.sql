-- These features are built and in use; the catalogue still labelled them "coming soon" on the pricing page and
-- the platform school page. The label switches nothing on or off; school_has_feature does not read it.
update public.features set status = 'live', updated_at = now()
where status = 'coming_soon' and key in (
  'absence_chase', 'briefing', 'call_parent', 'child_safety', 'church_checkin', 'church_reports', 'class_mode',
  'class_updates', 'fees', 'first_timer_followup', 'hall_screen', 'missing_child', 'moments', 'pattern_alerts',
  'staff_breaks', 'teacher_notes', 'wallet', 'wrapup', 'wristband_print'
);
