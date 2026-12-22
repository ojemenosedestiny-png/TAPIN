-- School OS step 8, part A: the parent portal's announcements and messages (feature parent_portal).
--  * announcements: the office posts to the whole school or to one class; parents see the ones for their children.
--  * parent_threads / parent_messages: a parent writes about one of their children to the class teacher or the
--    office, and the school replies. Read marks are kept on the thread, one for each side.
-- Parents never read these tables: the server checks the child is theirs, then shows them their own. Admins read
-- everything of their school; a class teacher reads the threads sent to the class teacher of their own class.
-- Nobody writes from the browser. No existing table or function changes.

-- ---------------------------------------------------------------------------
-- Announcements
-- ---------------------------------------------------------------------------
create table if not exists public.announcements (
  id         uuid primary key default gen_random_uuid(),
  school_id  uuid not null references public.schools (id) on delete cascade,
  audience   text not null check (audience in ('school', 'class')),
  class_id   uuid references public.classes (id) on delete cascade,
  title      text not null check (length(trim(title)) between 2 and 120),
  body       text not null check (length(trim(body)) between 2 and 2000),
  posted_by  uuid references public.users (id) on delete set null,
  posted_at  timestamptz not null default now(),
  removed_at timestamptz,
  constraint announcements_class check ((audience = 'class') = (class_id is not null))
);
create index if not exists announcements_school on public.announcements (school_id, posted_at desc);
create index if not exists announcements_class on public.announcements (class_id, posted_at desc) where class_id is not null;

-- ---------------------------------------------------------------------------
-- Messages between a parent and the school, one thread per subject
-- ---------------------------------------------------------------------------
create table if not exists public.parent_threads (
  id              uuid primary key default gen_random_uuid(),
  school_id       uuid not null references public.schools (id) on delete cascade,
  student_id      uuid not null references public.students (id) on delete cascade,
  guardian_id     uuid not null references public.guardians (id) on delete cascade,
  recipient       text not null check (recipient in ('class_teacher', 'office')),
  class_id        uuid references public.classes (id) on delete set null, -- the child's class when the thread began
  subject         text not null check (length(trim(subject)) between 2 and 120),
  status          text not null default 'open' check (status in ('open', 'closed')),
  created_at      timestamptz not null default now(),
  last_message_at timestamptz not null default now(),
  last_sender     text not null default 'parent' check (last_sender in ('parent', 'staff')),
  parent_read_at  timestamptz,
  staff_read_at   timestamptz
);
create index if not exists parent_threads_school on public.parent_threads (school_id, last_message_at desc);
create index if not exists parent_threads_guardian on public.parent_threads (guardian_id, last_message_at desc);
create index if not exists parent_threads_student on public.parent_threads (student_id);
create index if not exists parent_threads_class on public.parent_threads (class_id) where class_id is not null;

create table if not exists public.parent_messages (
  id            uuid primary key default gen_random_uuid(),
  thread_id     uuid not null references public.parent_threads (id) on delete cascade,
  school_id     uuid not null references public.schools (id) on delete cascade,
  sender        text not null check (sender in ('parent', 'staff')),
  staff_user_id uuid references public.users (id) on delete set null,
  body          text not null check (length(trim(body)) between 1 and 2000),
  sent_at       timestamptz not null default now(),
  constraint parent_messages_staff check (sender = 'staff' or staff_user_id is null)
);
create index if not exists parent_messages_thread on public.parent_messages (thread_id, sent_at);
create index if not exists parent_messages_school on public.parent_messages (school_id, sent_at desc);

-- Every reference stays inside one school, and a thread's parent is linked to its child.
create or replace function public.check_parent_portal_refs() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'announcements' then
    if new.class_id is not null and not exists (select 1 from public.classes c where c.id = new.class_id and c.school_id = new.school_id) then
      raise exception 'announcement points at another school';
    end if;
  elsif tg_table_name = 'parent_threads' then
    if not exists (select 1 from public.students s where s.id = new.student_id and s.school_id = new.school_id) then
      raise exception 'thread points at another school';
    end if;
    if not exists (select 1 from public.student_guardians sg where sg.student_id = new.student_id and sg.guardian_id = new.guardian_id) then
      raise exception 'thread parent is not linked to the child';
    end if;
    if new.class_id is not null and not exists (select 1 from public.classes c where c.id = new.class_id and c.school_id = new.school_id) then
      raise exception 'thread points at another school';
    end if;
  elsif not exists (select 1 from public.parent_threads t where t.id = new.thread_id and t.school_id = new.school_id) then
    raise exception 'message points at another school';
  end if;
  return new;
end;
$$;
revoke execute on function public.check_parent_portal_refs() from public, anon, authenticated;
drop trigger if exists announcements_refs on public.announcements;
create trigger announcements_refs before insert or update of school_id, class_id on public.announcements
  for each row execute function public.check_parent_portal_refs();
drop trigger if exists parent_threads_refs on public.parent_threads;
create trigger parent_threads_refs before insert or update of school_id, student_id, guardian_id, class_id on public.parent_threads
  for each row execute function public.check_parent_portal_refs();
drop trigger if exists parent_messages_refs on public.parent_messages;
create trigger parent_messages_refs before insert or update of school_id, thread_id on public.parent_messages
  for each row execute function public.check_parent_portal_refs();

-- ---------------------------------------------------------------------------
-- Who reads. Nobody writes from the browser.
-- ---------------------------------------------------------------------------
create or replace function public.can_read_parent_thread(p_school uuid, p_recipient text, p_class uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.is_school_admin(p_school) or (p_recipient = 'class_teacher' and exists (
    select 1 from public.users u join public.classes c on c.id = p_class and c.school_id = p_school and c.class_teacher_id = u.id
    where u.id = auth.uid() and u.school_id = p_school and u.role = 'teacher'))
$$;
revoke execute on function public.can_read_parent_thread(uuid, text, uuid) from public, anon;
grant execute on function public.can_read_parent_thread(uuid, text, uuid) to authenticated, service_role;

do $$
declare
  t text;
  v_check text := 'school_id in (select public.schools_with(variadic array[''parent_portal''])) or (select public.is_super_admin())';
begin
  foreach t in array array['announcements', 'parent_threads', 'parent_messages'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke insert, update, delete, truncate on public.%I from authenticated', t);
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format('drop policy if exists mfa_required on public.%I', t);
    execute format('create policy mfa_required on public.%I as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok())', t);
    execute format('drop policy if exists module_on on public.%I', t);
    execute format('create policy module_on on public.%I as restrictive for all to authenticated using (%s) with check (%s)', t, v_check, v_check);
  end loop;
end $$;

create policy announcements_select on public.announcements for select to authenticated using (public.can_read_schemes(school_id));
create policy parent_threads_select on public.parent_threads for select to authenticated
  using (public.can_read_parent_thread(school_id, recipient, class_id));
create policy parent_messages_select on public.parent_messages for select to authenticated
  using (exists (select 1 from public.parent_threads t where t.id = thread_id and public.can_read_parent_thread(t.school_id, t.recipient, t.class_id)));
