-- Teacher notes (wallet and automations build, phase 8, feature "teacher_notes").
-- A teacher sends a voice note (or a text starting "Note") to the TapIn WhatsApp number. It is transcribed, Claude drafts
-- a short polite message to the parents of each child it is about, and the drafts wait here until a school admin sends
-- (possibly after editing) or declines them. Nothing reaches a parent without an admin's approval. The audio is not kept.

create table if not exists public.teacher_notes (
  id             uuid primary key default gen_random_uuid(),
  school_id      uuid not null references public.schools (id) on delete cascade,
  batch_id       uuid not null,                                   -- one WhatsApp note can be about several children
  staff_id       uuid references public.staff (id) on delete set null,
  teacher_name   text not null check (length(teacher_name) between 1 and 120),
  student_id     uuid not null references public.students (id) on delete cascade,
  class_id       uuid references public.classes (id) on delete set null,
  source         text not null check (source in ('voice', 'text')),
  transcript     text not null check (length(transcript) between 1 and 4000), -- what the teacher said, for the approver
  draft          text not null check (length(draft) between 1 and 600),       -- what TapIn suggested
  message        text check (message is null or length(message) between 1 and 600), -- what was sent (after edits)
  status         text not null default 'pending' check (status in ('pending', 'sent', 'declined')),
  decline_reason text check (decline_reason is null or length(decline_reason) <= 200),
  decided_by     uuid references public.users (id) on delete set null,
  decided_at     timestamptz,
  created_at     timestamptz not null default now(),
  check ((status = 'pending') = (decided_at is null)),
  check ((status = 'sent') = (message is not null))
);
create index if not exists teacher_notes_school on public.teacher_notes (school_id, status, created_at desc);
create index if not exists teacher_notes_student on public.teacher_notes (student_id, created_at desc);
alter table public.teacher_notes enable row level security;
revoke all on public.teacher_notes from anon;
revoke insert, update, delete on public.teacher_notes from authenticated; -- the server writes
drop policy if exists teacher_notes_select on public.teacher_notes;
create policy teacher_notes_select on public.teacher_notes for select to authenticated
  using (public.is_school_member(school_id) and public.can_view_student(student_id));
drop policy if exists mfa_required on public.teacher_notes;
create policy mfa_required on public.teacher_notes as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok());

-- "Which child is this about?": the teacher's next WhatsApp message finishes the note.
alter table public.whatsapp_pending drop constraint if exists whatsapp_pending_intent_check;
alter table public.whatsapp_pending add constraint whatsapp_pending_intent_check
  check (intent in ('code', 'absent', 'early', 'early_time', 'topup', 'topup_amount', 'lost', 'found',
                    'withdraw', 'withdraw_amount', 'withdraw_confirm', 'chase_note', 'teacher_note'));

alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('unknown_card', 'device_offline', 'late_arrival', 'sms_failed', 'allowance', 'attendance_watch',
                  'pickup_denied', 'emergency',
                  'handover_flag', 'early_pickup', 'code_lock', 'renewal_due',
                  'staff_late', 'staff_early', 'staff_pin', 'staff_no_checkout',
                  'no_card', 'wallet', 'absence_chase', 'missing_child', 'pattern', 'teacher_note'));
