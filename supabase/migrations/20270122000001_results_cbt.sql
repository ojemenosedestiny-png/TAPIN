-- School OS step 8, part C: results and CBT (module results_cbt; features "results" and "cbt").
--  * result_settings: each school's score parts (CA 1, CA 2, Exam... adding up to 100), grade scale and report-card options.
--  * result_classes: one per term and class: open, ready (the class teacher is done) or published (parents and students see it).
--  * result_sheets: one per term, class and subject; the subject teacher fills it, then submits it (locked).
--  * result_scores: one row per student per sheet: a score for each part (checked against the part's maximum) and the total.
--  * result_reports: one per term and student: the class teacher's and head's comments, ratings and attendance.
--  * cbt_tests, cbt_questions: a timed test for one class and subject, with its own questions.
--  * cbt_sittings, cbt_answers: one sitting per student (a re-sit voids the old one, kept for the record), each in their own
--    shuffled order; answers save as they go; the database marks the sitting at the end or when time runs out.
-- Admins read everything of their school; teachers read the classes and subjects they teach; a parent or student reads
-- their own published results (unless the school holds results back for unpaid fees). Nobody writes from the browser.
-- Published results and submitted sheets can't change. No existing table or function changes (one new message type).

-- "Results are ready" to parents (only queued when an admin presses the button). Not used below, so it can be added here.
alter type public.sms_type add value if not exists 'results_ready';

-- ---------------------------------------------------------------------------
-- The features, in their module
-- ---------------------------------------------------------------------------
update public.modules set built = true where key = 'results_cbt';
insert into public.features (key, name, description, package, status, sort, kinds, module) values
  ('results', 'Results and report cards', 'Score entry by subject teachers, class teacher and head comments, printable report cards.',
   'premium', 'live', 130, '{school}', 'results_cbt'),
  ('cbt', 'Computer-based tests', 'Timed tests on a computer or phone, marked automatically, that can feed into results.',
   'premium', 'live', 131, '{school}', 'results_cbt')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- Shapes of the settings, checked by the database
-- ---------------------------------------------------------------------------
-- Score parts: 1 to 6 of {key, name, max}; keys unique; whole-number maximums that add up to 100.
create or replace function public.valid_result_parts(p jsonb) returns boolean
language plpgsql immutable set search_path = '' as $$
declare e jsonb; v_sum integer := 0; v_keys text[] := '{}';
begin
  if p is null or jsonb_typeof(p) <> 'array' or jsonb_array_length(p) not between 1 and 6 then return false; end if;
  for e in select * from jsonb_array_elements(p) loop
    if jsonb_typeof(e) <> 'object' or jsonb_typeof(e->'key') <> 'string' or jsonb_typeof(e->'name') <> 'string' or jsonb_typeof(e->'max') <> 'number' then return false; end if;
    if (e->>'key') !~ '^[a-z0-9_]{1,12}$' or (e->>'key') = any(v_keys) then return false; end if;
    if length(trim(e->>'name')) not between 1 and 20 then return false; end if;
    if (e->>'max')::numeric <> trunc((e->>'max')::numeric) or (e->>'max')::numeric not between 1 and 100 then return false; end if;
    v_keys := v_keys || (e->>'key');
    v_sum := v_sum + (e->>'max')::integer;
  end loop;
  return v_sum = 100;
end;
$$;

-- Grade scale: 2 to 12 of {min, grade, remark}, highest first, the last starting at 0.
create or replace function public.valid_result_grades(p jsonb) returns boolean
language plpgsql immutable set search_path = '' as $$
declare e jsonb; v_prev numeric := 101; v_last numeric;
begin
  if p is null or jsonb_typeof(p) <> 'array' or jsonb_array_length(p) not between 2 and 12 then return false; end if;
  for e in select * from jsonb_array_elements(p) loop
    if jsonb_typeof(e) <> 'object' or jsonb_typeof(e->'min') <> 'number' or jsonb_typeof(e->'grade') <> 'string' or jsonb_typeof(e->'remark') <> 'string' then return false; end if;
    if (e->>'min')::numeric <> trunc((e->>'min')::numeric) or (e->>'min')::numeric not between 0 and 100 or (e->>'min')::numeric >= v_prev then return false; end if;
    if length(trim(e->>'grade')) not between 1 and 3 or length(e->>'remark') > 30 then return false; end if;
    v_prev := (e->>'min')::numeric;
    v_last := v_prev;
  end loop;
  return v_last = 0;
end;
$$;

-- Ratings list: up to 12 distinct names, 2 to 30 characters.
create or replace function public.valid_result_traits(p jsonb) returns boolean
language plpgsql immutable set search_path = '' as $$
declare e jsonb; v_seen text[] := '{}';
begin
  if p is null or jsonb_typeof(p) <> 'array' or jsonb_array_length(p) > 12 then return false; end if;
  for e in select * from jsonb_array_elements(p) loop
    if jsonb_typeof(e) <> 'string' or length(trim(e #>> '{}')) not between 2 and 30 or lower(e #>> '{}') = any(v_seen) then return false; end if;
    v_seen := v_seen || lower(e #>> '{}');
  end loop;
  return true;
end;
$$;

-- ---------------------------------------------------------------------------
-- Results
-- ---------------------------------------------------------------------------
create table if not exists public.result_settings (
  school_id     uuid primary key references public.schools (id) on delete cascade,
  parts         jsonb not null default '[{"key":"ca1","name":"CA 1","max":20},{"key":"ca2","name":"CA 2","max":20},{"key":"exam","name":"Exam","max":60}]'
                check (public.valid_result_parts(parts)),
  grades        jsonb not null default '[{"min":70,"grade":"A","remark":"Excellent"},{"min":60,"grade":"B","remark":"Very good"},{"min":50,"grade":"C","remark":"Good"},{"min":45,"grade":"D","remark":"Fair"},{"min":40,"grade":"E","remark":"Pass"},{"min":0,"grade":"F","remark":"Fail"}]'
                check (public.valid_result_grades(grades)),
  show_position boolean not null default false,
  head_title    text not null default 'Principal' check (length(trim(head_title)) between 2 and 30),
  hold_for_fees boolean not null default false,
  traits_on     boolean not null default false,
  traits        jsonb not null default '["Punctuality","Neatness","Politeness","Attentiveness","Relationship with others","Handwriting","Sports","Creativity"]'
                check (public.valid_result_traits(traits)),
  updated_by    uuid references public.users (id) on delete set null,
  updated_at    timestamptz not null default now()
);

create table if not exists public.result_classes (
  id             uuid primary key default gen_random_uuid(),
  school_id      uuid not null references public.schools (id) on delete cascade,
  term_id        uuid not null references public.academic_terms (id) on delete cascade,
  class_id       uuid not null references public.classes (id) on delete cascade,
  status         text not null default 'open' check (status in ('open', 'ready', 'published')),
  head_comment   text check (head_comment is null or length(head_comment) <= 400),  -- for every card without its own
  next_term_on   date,
  ready_by       uuid references public.users (id) on delete set null,
  ready_at       timestamptz,
  published_by   uuid references public.users (id) on delete set null,
  published_at   timestamptz,
  grades         jsonb check (grades is null or public.valid_result_grades(grades)),  -- the scale, frozen at publishing
  show_position  boolean,
  head_title     text,
  updated_at     timestamptz not null default now(),
  unique (term_id, class_id),
  constraint result_classes_published check (status <> 'published' or (published_at is not null and grades is not null and show_position is not null and head_title is not null))
);
create index if not exists result_classes_school on public.result_classes (school_id, term_id);
create index if not exists result_classes_class on public.result_classes (class_id);

create table if not exists public.result_sheets (
  id            uuid primary key default gen_random_uuid(),
  school_id     uuid not null references public.schools (id) on delete cascade,
  term_id       uuid not null references public.academic_terms (id) on delete cascade,
  class_id      uuid not null references public.classes (id) on delete cascade,
  subject_id    uuid not null references public.subjects (id) on delete cascade,
  staff_id      uuid references public.staff (id) on delete set null,
  parts         jsonb not null check (public.valid_result_parts(parts)),  -- the school's parts when the sheet was started
  status        text not null default 'draft' check (status in ('draft', 'submitted')),
  submitted_by  uuid references public.users (id) on delete set null,
  submitted_at  timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (term_id, class_id, subject_id),
  constraint result_sheets_submitted check (status = 'draft' or submitted_at is not null)
);
create index if not exists result_sheets_school on public.result_sheets (school_id, term_id);
create index if not exists result_sheets_class on public.result_sheets (class_id, term_id);
create index if not exists result_sheets_subject on public.result_sheets (subject_id);
create index if not exists result_sheets_staff on public.result_sheets (staff_id) where staff_id is not null;

create table if not exists public.result_scores (
  id          uuid primary key default gen_random_uuid(),
  school_id   uuid not null references public.schools (id) on delete cascade,
  sheet_id    uuid not null references public.result_sheets (id) on delete cascade,
  student_id  uuid not null references public.students (id) on delete cascade,
  scores      jsonb not null default '{}' check (jsonb_typeof(scores) = 'object'),
  total       numeric(6, 2),                                   -- set by the database from the parts given
  updated_by  uuid references public.users (id) on delete set null,
  updated_at  timestamptz not null default now(),
  unique (sheet_id, student_id)
);
create index if not exists result_scores_student on public.result_scores (student_id);
create index if not exists result_scores_school on public.result_scores (school_id);

create table if not exists public.result_reports (
  id               uuid primary key default gen_random_uuid(),
  school_id        uuid not null references public.schools (id) on delete cascade,
  term_id          uuid not null references public.academic_terms (id) on delete cascade,
  class_id         uuid not null references public.classes (id) on delete cascade,
  student_id       uuid not null references public.students (id) on delete cascade,
  teacher_comment  text check (teacher_comment is null or length(teacher_comment) <= 400),
  head_comment     text check (head_comment is null or length(head_comment) <= 400),
  traits           jsonb not null default '{}' check (jsonb_typeof(traits) = 'object'),
  days_present     integer check (days_present is null or days_present >= 0),
  days_open        integer check (days_open is null or days_open >= 0),
  updated_by       uuid references public.users (id) on delete set null,
  updated_at       timestamptz not null default now(),
  unique (term_id, student_id)
);
create index if not exists result_reports_class on public.result_reports (class_id, term_id);
create index if not exists result_reports_student on public.result_reports (student_id);
create index if not exists result_reports_school on public.result_reports (school_id);

-- ---------------------------------------------------------------------------
-- CBT
-- ---------------------------------------------------------------------------
create table if not exists public.cbt_tests (
  id              uuid primary key default gen_random_uuid(),
  school_id       uuid not null references public.schools (id) on delete cascade,
  class_id        uuid not null references public.classes (id) on delete cascade,
  subject_id      uuid not null references public.subjects (id) on delete cascade,
  staff_id        uuid references public.staff (id) on delete set null,
  created_by      uuid references public.users (id) on delete set null,
  title           text not null check (length(trim(title)) between 2 and 120),
  instructions    text check (instructions is null or length(instructions) <= 2000),
  minutes         integer not null check (minutes between 5 and 240),
  opens_at        timestamptz not null,
  closes_at       timestamptz not null,
  question_count  integer check (question_count is null or question_count between 1 and 200), -- null: every question
  show_answers    boolean not null default false,       -- students see the right answers after it closes
  term_id         uuid references public.academic_terms (id) on delete set null,
  counts_toward   text check (counts_toward is null or counts_toward ~ '^[a-z0-9_]{1,12}$'), -- a score part's key
  status          text not null default 'draft' check (status in ('draft', 'published')),
  created_at      timestamptz not null default now(),
  removed_at      timestamptz,
  check (closes_at > opens_at and closes_at - opens_at <= interval '60 days'),
  check (counts_toward is null or term_id is not null)
);
create index if not exists cbt_tests_class on public.cbt_tests (class_id, opens_at desc);
create index if not exists cbt_tests_school on public.cbt_tests (school_id, opens_at desc);
create index if not exists cbt_tests_subject on public.cbt_tests (subject_id);
create index if not exists cbt_tests_staff on public.cbt_tests (staff_id) where staff_id is not null;
create index if not exists cbt_tests_term on public.cbt_tests (term_id) where term_id is not null;

create table if not exists public.cbt_questions (
  id          uuid primary key default gen_random_uuid(),
  school_id   uuid not null references public.schools (id) on delete cascade,
  test_id     uuid not null references public.cbt_tests (id) on delete cascade,
  kind        text not null check (kind in ('mc', 'tf')),
  body        text not null check (length(trim(body)) between 3 and 1000),
  options     text[] not null check (cardinality(options) between 2 and 6),
  answer      smallint not null check (answer >= 0),
  image_path  text check (image_path is null or split_part(image_path, '/', 1) = school_id::text),
  sort        integer not null default 0,
  created_at  timestamptz not null default now(),
  check (answer < cardinality(options)),
  check (kind <> 'tf' or cardinality(options) = 2)
);
create index if not exists cbt_questions_test on public.cbt_questions (test_id, sort);
create index if not exists cbt_questions_school on public.cbt_questions (school_id);

create table if not exists public.cbt_sittings (
  id            uuid primary key default gen_random_uuid(),
  school_id     uuid not null references public.schools (id) on delete cascade,
  test_id       uuid not null references public.cbt_tests (id) on delete cascade,
  student_id    uuid not null references public.students (id) on delete cascade,
  layout        jsonb not null,                       -- [{q, o: [bank positions in the order shown]}]
  started_at    timestamptz not null default now(),
  deadline      timestamptz not null,
  submitted_at  timestamptz,
  score         integer check (score is null or score >= 0),
  total         integer check (total is null or total > 0),
  left_count    integer not null default 0 check (left_count >= 0),
  voided_at     timestamptz,                          -- a re-sit was allowed; kept for the record
  voided_by     uuid references public.users (id) on delete set null,
  check (deadline > started_at),
  check ((submitted_at is null) = (score is null) and (score is null) = (total is null)),
  check (score is null or score <= total)
);
create unique index if not exists cbt_sittings_one on public.cbt_sittings (test_id, student_id) where voided_at is null;
create index if not exists cbt_sittings_student on public.cbt_sittings (student_id, started_at desc);
create index if not exists cbt_sittings_school on public.cbt_sittings (school_id);
create index if not exists cbt_sittings_open on public.cbt_sittings (test_id, deadline) where submitted_at is null and voided_at is null;

create table if not exists public.cbt_answers (
  sitting_id   uuid not null references public.cbt_sittings (id) on delete cascade,
  question_id  uuid not null references public.cbt_questions (id) on delete cascade,
  school_id    uuid not null references public.schools (id) on delete cascade,
  chosen       smallint,                              -- the option's position in the bank (null: cleared)
  correct      boolean,                               -- set when the sitting is marked
  answered_at  timestamptz not null default now(),
  primary key (sitting_id, question_id)
);
create index if not exists cbt_answers_question on public.cbt_answers (question_id);
create index if not exists cbt_answers_school on public.cbt_answers (school_id);

-- ---------------------------------------------------------------------------
-- Every reference stays inside one school
-- ---------------------------------------------------------------------------
create or replace function public.check_results_refs() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name in ('result_classes', 'result_sheets', 'result_reports') then
    if not exists (select 1 from public.academic_terms t where t.id = new.term_id and t.school_id = new.school_id)
       or not exists (select 1 from public.classes c where c.id = new.class_id and c.school_id = new.school_id) then
      raise exception 'result points at another school';
    end if;
    if tg_table_name = 'result_sheets' then
      if not exists (select 1 from public.subjects s where s.id = new.subject_id and s.school_id = new.school_id)
         or (new.staff_id is not null and not exists (select 1 from public.staff st where st.id = new.staff_id and st.school_id = new.school_id)) then
        raise exception 'result points at another school';
      end if;
    elsif tg_table_name = 'result_reports' then
      if not exists (select 1 from public.students s where s.id = new.student_id and s.school_id = new.school_id) then
        raise exception 'result points at another school';
      end if;
    end if;
  elsif tg_table_name = 'result_scores' then
    if not exists (select 1 from public.result_sheets sh where sh.id = new.sheet_id and sh.school_id = new.school_id)
       or not exists (select 1 from public.students s where s.id = new.student_id and s.school_id = new.school_id) then
      raise exception 'result points at another school';
    end if;
    -- A new row is for a student of the sheet's class (a student who moves class later keeps their scores).
    if tg_op = 'INSERT' and not exists (
      select 1 from public.result_sheets sh join public.students s on s.id = new.student_id
      where sh.id = new.sheet_id and s.class_id = sh.class_id) then
      raise exception 'score is not for a student of this class';
    end if;
  elsif tg_table_name = 'cbt_tests' then
    if not exists (select 1 from public.classes c where c.id = new.class_id and c.school_id = new.school_id)
       or not exists (select 1 from public.subjects s where s.id = new.subject_id and s.school_id = new.school_id)
       or (new.staff_id is not null and not exists (select 1 from public.staff st where st.id = new.staff_id and st.school_id = new.school_id))
       or (new.term_id is not null and not exists (select 1 from public.academic_terms t where t.id = new.term_id and t.school_id = new.school_id)) then
      raise exception 'test points at another school';
    end if;
  elsif tg_table_name = 'cbt_questions' then
    if not exists (select 1 from public.cbt_tests t where t.id = new.test_id and t.school_id = new.school_id) then
      raise exception 'question points at another school';
    end if;
    -- Questions can't change once anyone has started the test.
    if exists (select 1 from public.cbt_sittings s where s.test_id = new.test_id) then
      raise exception 'test_started';
    end if;
  elsif tg_table_name = 'cbt_sittings' then
    if not exists (
      select 1 from public.cbt_tests t join public.students s on s.id = new.student_id
      where t.id = new.test_id and t.school_id = new.school_id and s.school_id = new.school_id and (tg_op = 'UPDATE' or s.class_id = t.class_id)) then
      raise exception 'sitting is not for a student of this class';
    end if;
  elsif tg_table_name = 'cbt_answers' then
    if not exists (
      select 1 from public.cbt_sittings s join public.cbt_questions q on q.test_id = s.test_id
      where s.id = new.sitting_id and q.id = new.question_id and s.school_id = new.school_id) then
      raise exception 'answer points at another test';
    end if;
  end if;
  return new;
end;
$$;
revoke execute on function public.check_results_refs() from public, anon, authenticated;

drop trigger if exists result_classes_refs on public.result_classes;
create trigger result_classes_refs before insert or update of school_id, term_id, class_id on public.result_classes
  for each row execute function public.check_results_refs();
drop trigger if exists result_sheets_refs on public.result_sheets;
create trigger result_sheets_refs before insert or update of school_id, term_id, class_id, subject_id, staff_id on public.result_sheets
  for each row execute function public.check_results_refs();
drop trigger if exists result_scores_refs on public.result_scores;
create trigger result_scores_refs before insert or update of school_id, sheet_id, student_id on public.result_scores
  for each row execute function public.check_results_refs();
drop trigger if exists result_reports_refs on public.result_reports;
create trigger result_reports_refs before insert or update of school_id, term_id, class_id, student_id on public.result_reports
  for each row execute function public.check_results_refs();
drop trigger if exists cbt_tests_refs on public.cbt_tests;
create trigger cbt_tests_refs before insert or update of school_id, class_id, subject_id, staff_id, term_id on public.cbt_tests
  for each row execute function public.check_results_refs();
drop trigger if exists cbt_questions_refs on public.cbt_questions;
create trigger cbt_questions_refs before insert or update on public.cbt_questions
  for each row execute function public.check_results_refs();
drop trigger if exists cbt_sittings_refs on public.cbt_sittings;
create trigger cbt_sittings_refs before insert or update of school_id, test_id, student_id on public.cbt_sittings
  for each row execute function public.check_results_refs();
drop trigger if exists cbt_answers_refs on public.cbt_answers;
create trigger cbt_answers_refs before insert or update of school_id, sitting_id, question_id on public.cbt_answers
  for each row execute function public.check_results_refs();

-- ---------------------------------------------------------------------------
-- Scores: checked against the sheet's parts, totalled, and locked once submitted or published
-- ---------------------------------------------------------------------------
create or replace function public.results_class_published(p_term uuid, p_class uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.result_classes rc where rc.term_id = p_term and rc.class_id = p_class and rc.status = 'published')
$$;
revoke execute on function public.results_class_published(uuid, uuid) from public, anon;
grant execute on function public.results_class_published(uuid, uuid) to authenticated, service_role;

create or replace function public.result_score_check() returns trigger
language plpgsql security definer set search_path = '' as $$
declare sh record; k text; v jsonb; v_part jsonb; v_total numeric := 0;
begin
  select * into sh from public.result_sheets where id = new.sheet_id;
  if sh.status <> 'draft' then raise exception 'sheet_submitted'; end if;
  if public.results_class_published(sh.term_id, sh.class_id) then raise exception 'results_published'; end if;
  for k, v in select * from jsonb_each(new.scores) loop
    select e into v_part from jsonb_array_elements(sh.parts) e where e->>'key' = k;
    if v_part is null then raise exception 'unknown score part %', k; end if;
    if jsonb_typeof(v) = 'null' then continue; end if;
    if jsonb_typeof(v) <> 'number' or (v #>> '{}')::numeric < 0 or (v #>> '{}')::numeric > (v_part->>'max')::numeric
       or round((v #>> '{}')::numeric, 1) <> (v #>> '{}')::numeric then
      raise exception 'score out of range for %', k;
    end if;
    v_total := v_total + (v #>> '{}')::numeric;
  end loop;
  new.scores := jsonb_strip_nulls(new.scores);
  new.total := case when new.scores = '{}'::jsonb then null else v_total end;
  new.updated_at := now();
  return new;
end;
$$;
revoke execute on function public.result_score_check() from public, anon, authenticated;
drop trigger if exists result_scores_check on public.result_scores;
create trigger result_scores_check before insert or update on public.result_scores
  for each row execute function public.result_score_check();

-- Sheets and reports of a published class don't change (the server unpublishes first, and that is logged).
create or replace function public.results_lock() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if public.results_class_published(new.term_id, new.class_id) then raise exception 'results_published'; end if;
  new.updated_at := now();
  return new;
end;
$$;
revoke execute on function public.results_lock() from public, anon, authenticated;
drop trigger if exists result_sheets_lock on public.result_sheets;
create trigger result_sheets_lock before insert or update on public.result_sheets
  for each row execute function public.results_lock();
drop trigger if exists result_reports_lock on public.result_reports;
create trigger result_reports_lock before insert or update on public.result_reports
  for each row execute function public.results_lock();

-- ---------------------------------------------------------------------------
-- Who reads. Nobody writes from the browser.
-- ---------------------------------------------------------------------------
-- A parent or the student themselves, once the class's results are published, unless the school holds results back
-- and the child has a bill not fully paid.
create or replace function public.results_reader(p_student uuid, p_term uuid, p_class uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.results_class_published(p_term, p_class)
     and (public.is_parent_of(p_student) or exists (select 1 from public.students s where s.id = p_student and s.login_id = auth.uid()))
     and not exists (
       select 1 from public.students s
       join public.result_settings rs on rs.school_id = s.school_id and rs.hold_for_fees
       join public.fee_bills b on b.student_id = s.id and b.status = 'open' and b.paid_kobo < b.total_kobo
       where s.id = p_student)
$$;
revoke execute on function public.results_reader(uuid, uuid, uuid) from public, anon;
grant execute on function public.results_reader(uuid, uuid, uuid) to authenticated, service_role;

-- A student login's own school, if it has the feature (schools_with covers staff and parents, not students).
create or replace function public.student_school_with(p_feature text) returns setof uuid
language sql stable security definer set search_path = '' as $$
  select s.school_id from public.students s
  where s.login_id = auth.uid() and s.status = 'active' and public.school_has_feature(s.school_id, p_feature)
$$;
revoke execute on function public.student_school_with(text) from public, anon;
grant execute on function public.student_school_with(text) to authenticated, service_role;

-- A score row: the sheet's teachers and admins, or its own reader once published (the sheet is looked up past its own policy).
create or replace function public.can_read_result_score(p_sheet uuid, p_student uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.result_sheets sh where sh.id = p_sheet
                 and (public.teaches_subject(sh.school_id, sh.class_id, sh.subject_id) or public.results_reader(p_student, sh.term_id, sh.class_id)))
$$;
revoke execute on function public.can_read_result_score(uuid, uuid) from public, anon;
grant execute on function public.can_read_result_score(uuid, uuid) to authenticated, service_role;

do $$
declare
  t text;
  v_results text := 'school_id in (select public.schools_with(variadic array[''results''])) or school_id in (select public.student_school_with(''results'')) or (select public.is_super_admin())';
  v_cbt text := 'school_id in (select public.schools_with(variadic array[''cbt''])) or (select public.is_super_admin())';
  v_check text;
begin
  foreach t in array array['result_settings', 'result_classes', 'result_sheets', 'result_scores', 'result_reports',
                           'cbt_tests', 'cbt_questions', 'cbt_sittings', 'cbt_answers'] loop
    v_check := case when t like 'cbt%' then v_cbt else v_results end;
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

create policy result_settings_select on public.result_settings for select to authenticated
  using (public.is_school_admin(school_id) or exists (select 1 from public.users u where u.id = auth.uid() and u.school_id = result_settings.school_id and u.role = 'teacher'));
create policy result_classes_select on public.result_classes for select to authenticated
  using (public.is_school_admin(school_id) or exists (select 1 from public.classes c where c.id = class_id and c.class_teacher_id = auth.uid()));
create policy result_sheets_select on public.result_sheets for select to authenticated
  using (public.teaches_subject(school_id, class_id, subject_id));
create policy result_scores_select on public.result_scores for select to authenticated
  using (public.can_read_result_score(sheet_id, student_id));
create policy result_reports_select on public.result_reports for select to authenticated
  using (public.is_school_admin(school_id) or exists (select 1 from public.classes c where c.id = class_id and c.class_teacher_id = auth.uid())
         or public.results_reader(student_id, term_id, class_id));
create policy cbt_tests_select on public.cbt_tests for select to authenticated
  using (public.teaches_subject(school_id, class_id, subject_id));
create policy cbt_questions_select on public.cbt_questions for select to authenticated
  using (exists (select 1 from public.cbt_tests t where t.id = test_id and public.teaches_subject(t.school_id, t.class_id, t.subject_id)));
create policy cbt_sittings_select on public.cbt_sittings for select to authenticated
  using (exists (select 1 from public.cbt_tests t where t.id = test_id and public.teaches_subject(t.school_id, t.class_id, t.subject_id)));
create policy cbt_answers_select on public.cbt_answers for select to authenticated
  using (exists (select 1 from public.cbt_sittings s join public.cbt_tests t on t.id = s.test_id
                 where s.id = sitting_id and public.teaches_subject(t.school_id, t.class_id, t.subject_id)));

-- ---------------------------------------------------------------------------
-- Sitting a test (the server calls these; the browser never sees the answers)
-- ---------------------------------------------------------------------------
-- A random pick of the test's questions, each with its options shuffled (true/false keeps its order).
create or replace function public.cbt_layout(p_test uuid, p_count integer) returns jsonb
language sql volatile security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('q', q.id,
           'o', (select jsonb_agg(i order by case when q.kind = 'tf' then i::double precision else random() end)
                 from generate_series(0, cardinality(q.options) - 1) i))), '[]'::jsonb)
  from (select id, kind, options from public.cbt_questions where test_id = p_test order by random() limit greatest(p_count, 1)) q
$$;

-- Marks a sitting (once): each saved answer against the bank; time stops at the deadline.
create or replace function public.cbt_mark(p_sitting uuid, p_now timestamptz) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s record; v_score integer;
begin
  select * into s from public.cbt_sittings where id = p_sitting for update;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  if s.submitted_at is not null then return jsonb_build_object('status', 'done', 'score', s.score, 'total', s.total); end if;
  update public.cbt_answers a set correct = (a.chosen is not null and a.chosen = q.answer)
  from public.cbt_questions q where q.id = a.question_id and a.sitting_id = p_sitting;
  select count(*) into v_score from public.cbt_answers where sitting_id = p_sitting and correct;
  update public.cbt_sittings set submitted_at = least(p_now, deadline), score = v_score, total = greatest(jsonb_array_length(layout), 1)
  where id = p_sitting;
  return jsonb_build_object('status', 'marked', 'score', v_score, 'total', greatest(jsonb_array_length(s.layout), 1));
end;
$$;

create or replace function public.start_cbt(p_test uuid, p_student uuid, p_now timestamptz default now()) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare t record; s record; v_layout jsonb; v_id uuid; v_deadline timestamptz;
begin
  select * into t from public.cbt_tests where id = p_test and removed_at is null and status = 'published';
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  if not exists (select 1 from public.students st where st.id = p_student and st.school_id = t.school_id and st.class_id = t.class_id and st.status = 'active') then
    return jsonb_build_object('status', 'not_yours');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_test::text || p_student::text, 0));
  select * into s from public.cbt_sittings where test_id = p_test and student_id = p_student and voided_at is null;
  if found then
    if s.submitted_at is null and p_now > s.deadline + interval '10 seconds' then
      perform public.cbt_mark(s.id, p_now);
      return jsonb_build_object('status', 'done', 'sitting', s.id);
    end if;
    return jsonb_build_object('status', case when s.submitted_at is null then 'started' else 'done' end, 'sitting', s.id, 'deadline', s.deadline);
  end if;
  if p_now < t.opens_at then return jsonb_build_object('status', 'not_open'); end if;
  if p_now >= t.closes_at then return jsonb_build_object('status', 'closed'); end if;
  v_layout := public.cbt_layout(p_test, coalesce(t.question_count, 200));
  if jsonb_array_length(v_layout) = 0 then return jsonb_build_object('status', 'no_questions'); end if;
  v_deadline := least(p_now + make_interval(mins => t.minutes), t.closes_at);
  insert into public.cbt_sittings (school_id, test_id, student_id, layout, started_at, deadline)
  values (t.school_id, p_test, p_student, v_layout, p_now, v_deadline) returning id into v_id;
  return jsonb_build_object('status', 'started', 'sitting', v_id, 'deadline', v_deadline);
end;
$$;

-- p_shown: the position the student picked, as shown to them (null clears the answer).
create or replace function public.save_cbt_answer(p_sitting uuid, p_student uuid, p_question uuid, p_shown integer, p_now timestamptz default now()) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s record; v_item jsonb; v_chosen integer;
begin
  select * into s from public.cbt_sittings where id = p_sitting and voided_at is null for update;
  if not found or s.student_id <> p_student then return jsonb_build_object('status', 'not_yours'); end if;
  if s.submitted_at is not null then return jsonb_build_object('status', 'done'); end if;
  if p_now > s.deadline + interval '10 seconds' then
    perform public.cbt_mark(p_sitting, p_now);
    return jsonb_build_object('status', 'time_up');
  end if;
  select e into v_item from jsonb_array_elements(s.layout) e where e->>'q' = p_question::text;
  if v_item is null then return jsonb_build_object('status', 'not_in_test'); end if;
  v_chosen := case when p_shown between 0 and jsonb_array_length(v_item->'o') - 1 then (v_item->'o'->>p_shown)::integer end;
  insert into public.cbt_answers (sitting_id, question_id, school_id, chosen, answered_at)
  values (p_sitting, p_question, s.school_id, v_chosen, p_now)
  on conflict (sitting_id, question_id) do update set chosen = excluded.chosen, answered_at = excluded.answered_at;
  return jsonb_build_object('status', 'saved');
end;
$$;

create or replace function public.finish_cbt(p_sitting uuid, p_student uuid, p_now timestamptz default now()) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.cbt_sittings where id = p_sitting and student_id = p_student and voided_at is null) then
    return jsonb_build_object('status', 'not_yours');
  end if;
  return public.cbt_mark(p_sitting, p_now);
end;
$$;

create or replace function public.note_cbt_leave(p_sitting uuid, p_student uuid) returns void
language sql security definer set search_path = '' as $$
  update public.cbt_sittings set left_count = least(left_count + 1, 10000)
  where id = p_sitting and student_id = p_student and submitted_at is null and voided_at is null
$$;

-- Marks every sitting of a test whose time ran out without the student pressing Finish.
create or replace function public.close_overdue_cbt(p_test uuid, p_now timestamptz default now()) returns integer
language plpgsql security definer set search_path = '' as $$
declare r record; n integer := 0;
begin
  for r in select id from public.cbt_sittings
           where test_id = p_test and submitted_at is null and voided_at is null and deadline + interval '10 seconds' < p_now loop
    perform public.cbt_mark(r.id, p_now);
    n := n + 1;
  end loop;
  return n;
end;
$$;

do $$
declare f text;
begin
  foreach f in array array['cbt_layout(uuid, integer)', 'cbt_mark(uuid, timestamptz)', 'start_cbt(uuid, uuid, timestamptz)',
                           'save_cbt_answer(uuid, uuid, uuid, integer, timestamptz)', 'finish_cbt(uuid, uuid, timestamptz)',
                           'note_cbt_leave(uuid, uuid)', 'close_overdue_cbt(uuid, timestamptz)'] loop
    execute format('revoke execute on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Question pictures: a private bucket. Only the server reads and writes it.
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('cbt', 'cbt', false, 3145728, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;
