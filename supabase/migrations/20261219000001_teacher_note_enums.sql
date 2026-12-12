-- Message type for teacher notes (own migration: enum values must be committed before use).
alter type public.sms_type add value if not exists 'teacher_note'; -- an approved note from a teacher to a child's parents
