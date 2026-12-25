-- Class documents: a timetable, scheme of work, exam timetable, school calendar or other document uploaded as a
-- PDF or a picture (JPG, PNG, WebP), for one class or the whole school.
--  * Uploaded by admins and the Director for any class, by teachers for the classes (and subjects) they teach.
--  * Seen by the school's staff, the students of that class, and those students' parents (whole-school documents:
--    everyone in the school). Every read and write goes through the server, which checks who is asking; the browser
--    has no access to the table. Files are in the private bucket school-documents, opened by short-lived links.
--  * Part of the teacher portal (Standard and up).
-- Nothing existing changes.

create table if not exists public.class_documents (
  id          uuid primary key default gen_random_uuid(),
  school_id   uuid not null references public.schools (id) on delete cascade,
  kind        text not null check (kind in ('timetable', 'scheme', 'exam_timetable', 'calendar', 'other')),
  class_id    uuid references public.classes (id) on delete cascade,        -- null: the whole school
  subject_id  uuid references public.subjects (id) on delete set null,      -- for a scheme of work
  term_id     uuid references public.academic_terms (id) on delete set null,
  title       text not null check (length(trim(title)) between 1 and 120),
  path        text not null check (length(path) <= 300),
  mime        text not null check (mime in ('application/pdf', 'image/jpeg', 'image/png', 'image/webp')),
  size_bytes  integer not null check (size_bytes between 1 and 20971520),
  created_by  uuid references public.users (id) on delete set null,
  created_at  timestamptz not null default now()
);
create index if not exists class_documents_school on public.class_documents (school_id, created_at desc);
create index if not exists class_documents_class on public.class_documents (class_id, created_at desc) where class_id is not null;

-- Every row points at things in its own school, and its file is in the school's own folder.
create or replace function public.check_class_document_refs() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.class_id is not null and not exists (select 1 from public.classes c where c.id = new.class_id and c.school_id = new.school_id) then
    raise exception 'document points at another school''s class';
  end if;
  if new.subject_id is not null and not exists (select 1 from public.subjects s where s.id = new.subject_id and s.school_id = new.school_id) then
    raise exception 'document points at another school''s subject';
  end if;
  if new.term_id is not null and not exists (select 1 from public.academic_terms t where t.id = new.term_id and t.school_id = new.school_id) then
    raise exception 'document points at another school''s term';
  end if;
  if split_part(new.path, '/', 1) <> new.school_id::text or position('..' in new.path) > 0 then
    raise exception 'file is in another school''s folder';
  end if;
  return new;
end;
$$;
revoke execute on function public.check_class_document_refs() from public, anon, authenticated;
drop trigger if exists class_documents_refs on public.class_documents;
create trigger class_documents_refs before insert or update on public.class_documents
  for each row execute function public.check_class_document_refs();

-- Only the server reads and writes. For signed-in people the database also refuses a school without the teacher portal.
alter table public.class_documents enable row level security;
revoke all on public.class_documents from anon, authenticated;
drop policy if exists mfa_required on public.class_documents;
create policy mfa_required on public.class_documents as restrictive for all to authenticated
  using (public.mfa_ok()) with check (public.mfa_ok());
drop policy if exists module_on on public.class_documents;
create policy module_on on public.class_documents as restrictive for all to authenticated
  using (school_id in (select public.schools_with(variadic array['teacher_portal'])) or (select public.is_super_admin()))
  with check (school_id in (select public.schools_with(variadic array['teacher_portal'])) or (select public.is_super_admin()));

-- Files: private, opened only through short-lived links the server makes.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('school-documents', 'school-documents', false, 20971520,
        array['application/pdf', 'image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;
