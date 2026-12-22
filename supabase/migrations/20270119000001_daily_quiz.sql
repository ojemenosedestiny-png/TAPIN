-- School OS step 5: the daily quiz (feature daily_quiz, in the Daily quiz module).
--  * quiz_questions: each scheme week's question bank (multiple choice with 4 options, or true/false). Drafts, written
--    by a teacher or by Claude, go live only when a teacher approves them.
--  * quiz_settings: when the day's quizzes close (21:00 by default) and whether parents see their child's scores.
--  * quizzes: one per lesson tapped out as covered fully or partly: up to 5 approved questions from the lesson's week,
--    with the class average and "needs revision" (average under 50%) kept for step 6.
--  * quiz_recipients: who the quiz went to (present in the lesson, or added by the teacher), each with their own order
--    of questions and options. quiz_attempts / quiz_answers: one attempt each, every answer kept.
--  * quiz_skips: a lesson that got no quiz (no approved questions, or no scheme week), for the Director's report.
--  * release_quiz(), quiz_add_students() and submit_quiz() run on the server only. Students and parents never read
--    these tables: the server shows them their own. Admins and teachers read them.

update public.modules set built = true where key = 'daily_quiz';
insert into public.features (key, name, description, package, status, sort, kinds, module) values
  ('daily_quiz', 'Daily quiz', 'A short quiz on the lesson''s topic after each lesson, marked automatically.',
   'premium', 'live', 117, '{school}', 'daily_quiz')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------
-- The question bank
-- ---------------------------------------------------------------------------
create table if not exists public.quiz_questions (
  id          uuid primary key default gen_random_uuid(),
  school_id   uuid not null references public.schools (id) on delete cascade,
  week_id     uuid not null references public.scheme_weeks (id) on delete cascade,
  kind        text not null check (kind in ('mc', 'tf')),
  body        text not null check (length(trim(body)) between 3 and 500),
  options     text[] not null,
  answer      smallint not null check (answer >= 0),
  explanation text not null default '' check (length(explanation) <= 500),
  image_path  text check (image_path is null or split_part(image_path, '/', 1) = school_id::text),
  status      text not null default 'draft' check (status in ('draft', 'approved')),
  source      text not null default 'teacher' check (source in ('teacher', 'ai')),
  created_by  uuid references public.users (id) on delete set null,
  approved_by uuid references public.users (id) on delete set null,
  approved_at timestamptz,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  check ((kind = 'mc' and cardinality(options) = 4) or (kind = 'tf' and options = array['True', 'False'])),
  check (answer < cardinality(options)),
  check (array_position(options, '') is null),
  check ((status = 'approved') = (approved_at is not null))
);
create index if not exists quiz_questions_week on public.quiz_questions (week_id, status);
create index if not exists quiz_questions_school on public.quiz_questions (school_id);

create table if not exists public.quiz_settings (
  school_id   uuid primary key references public.schools (id) on delete cascade,
  closes_at   time not null default '21:00',
  parents_see boolean not null default false,
  updated_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Quizzes, who they went to, and the answers
-- ---------------------------------------------------------------------------
create table if not exists public.quizzes (
  id             uuid primary key default gen_random_uuid(),
  school_id      uuid not null references public.schools (id) on delete cascade,
  lesson_id      uuid not null unique references public.lessons (id) on delete cascade,
  week_id        uuid references public.scheme_weeks (id) on delete set null,
  class_id       uuid references public.classes (id) on delete set null,
  subject_id     uuid references public.subjects (id) on delete set null,
  staff_id       uuid references public.staff (id) on delete set null,
  class_name     text not null,
  subject_name   text not null,
  topic          text,
  question_ids   uuid[] not null check (cardinality(question_ids) between 1 and 5),
  released_at    timestamptz not null default now(),
  closes_at      timestamptz not null,
  recipients     integer not null default 0,
  attempts       integer not null default 0,
  average        numeric(5, 2),                       -- the class's average score, in percent
  needs_revision boolean not null default false,      -- average under 50%
  check (closes_at > released_at)
);
create index if not exists quizzes_school_released on public.quizzes (school_id, released_at desc);
create index if not exists quizzes_class_subject on public.quizzes (class_id, subject_id, released_at desc);

create table if not exists public.quiz_recipients (
  quiz_id    uuid not null references public.quizzes (id) on delete cascade,
  student_id uuid not null references public.students (id) on delete cascade,
  school_id  uuid not null references public.schools (id) on delete cascade,
  reason     text not null default 'present' check (reason in ('present', 'added')),
  -- This student's order: [{"q": question id, "o": [option index shown first, second, …]}, …]
  layout     jsonb not null,
  added_at   timestamptz not null default now(),
  primary key (quiz_id, student_id)
);
create index if not exists quiz_recipients_student on public.quiz_recipients (student_id, added_at desc);
create index if not exists quiz_recipients_school on public.quiz_recipients (school_id);

create table if not exists public.quiz_attempts (
  id           uuid primary key default gen_random_uuid(),
  quiz_id      uuid not null references public.quizzes (id) on delete cascade,
  student_id   uuid not null references public.students (id) on delete cascade,
  school_id    uuid not null references public.schools (id) on delete cascade,
  score        integer not null check (score >= 0),
  total        integer not null check (total > 0 and score <= total),
  submitted_at timestamptz not null default now(),
  unique (quiz_id, student_id),
  foreign key (quiz_id, student_id) references public.quiz_recipients (quiz_id, student_id) on delete cascade
);
create index if not exists quiz_attempts_student on public.quiz_attempts (student_id, submitted_at desc);
create index if not exists quiz_attempts_school on public.quiz_attempts (school_id);

create table if not exists public.quiz_answers (
  attempt_id  uuid not null references public.quiz_attempts (id) on delete cascade,
  question_id uuid not null references public.quiz_questions (id) on delete cascade,
  school_id   uuid not null references public.schools (id) on delete cascade,
  chosen      smallint,                               -- the option's index in the bank (null: not answered)
  correct     boolean not null,
  answered_at timestamptz not null default now(),
  primary key (attempt_id, question_id)
);
create index if not exists quiz_answers_question on public.quiz_answers (question_id);
create index if not exists quiz_answers_school on public.quiz_answers (school_id);

create table if not exists public.quiz_skips (
  id          uuid primary key default gen_random_uuid(),
  school_id   uuid not null references public.schools (id) on delete cascade,
  lesson_id   uuid not null unique references public.lessons (id) on delete cascade,
  week_id     uuid references public.scheme_weeks (id) on delete set null,
  class_id    uuid references public.classes (id) on delete set null,
  subject_id  uuid references public.subjects (id) on delete set null,
  reason      text not null check (reason in ('no_questions', 'no_scheme')),
  recorded_at timestamptz not null default now()
);
create index if not exists quiz_skips_school on public.quiz_skips (school_id, recorded_at desc);

-- A question's week, and a quiz's lesson, must be the same school's.
create or replace function public.check_quiz_refs() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'quiz_questions' then
    if not exists (select 1 from public.scheme_weeks w where w.id = new.week_id and w.school_id = new.school_id) then
      raise exception 'question points at another school';
    end if;
  elsif not exists (select 1 from public.lessons l where l.id = new.lesson_id and l.school_id = new.school_id) then
    raise exception 'quiz points at another school';
  end if;
  return new;
end;
$$;
revoke execute on function public.check_quiz_refs() from public, anon, authenticated;
drop trigger if exists quiz_questions_refs on public.quiz_questions;
create trigger quiz_questions_refs before insert or update on public.quiz_questions for each row execute function public.check_quiz_refs();
drop trigger if exists quizzes_refs on public.quizzes;
create trigger quizzes_refs before insert or update of lesson_id, school_id on public.quizzes for each row execute function public.check_quiz_refs();
drop trigger if exists quiz_skips_refs on public.quiz_skips;
create trigger quiz_skips_refs before insert or update of lesson_id, school_id on public.quiz_skips for each row execute function public.check_quiz_refs();

-- ---------------------------------------------------------------------------
-- Who reads: the school's admins and teachers. Nobody writes from the browser.
-- ---------------------------------------------------------------------------
do $$
declare
  t text;
  v_check text := 'school_id in (select public.schools_with(variadic array[''daily_quiz''])) or (select public.is_super_admin())';
begin
  foreach t in array array['quiz_questions', 'quiz_settings', 'quizzes', 'quiz_recipients', 'quiz_attempts', 'quiz_answers', 'quiz_skips'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon', t);
    execute format('revoke insert, update, delete, truncate on public.%I from authenticated', t);
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.can_read_schemes(school_id))', t || '_select', t);
    execute format('drop policy if exists mfa_required on public.%I', t);
    execute format('create policy mfa_required on public.%I as restrictive for all to authenticated using (public.mfa_ok()) with check (public.mfa_ok())', t);
    execute format('drop policy if exists module_on on public.%I', t);
    execute format('create policy module_on on public.%I as restrictive for all to authenticated using (%s) with check (%s)', t, v_check, v_check);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- A student's own order of questions and options (volatile: different for each call).
-- ---------------------------------------------------------------------------
create or replace function public.quiz_layout(p_ids uuid[]) returns jsonb
language sql volatile security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('q', q.id,
           'o', (select jsonb_agg(i order by random()) from generate_series(0, cardinality(q.options) - 1) i)) order by random()), '[]'::jsonb)
  from public.quiz_questions q where q.id = any(p_ids)
$$;
revoke execute on function public.quiz_layout(uuid[]) from public, anon, authenticated;
grant execute on function public.quiz_layout(uuid[]) to service_role;

-- ---------------------------------------------------------------------------
-- After tap-out: the lesson's quiz, for the students who were in class during it.
-- In class = their last class tap before the lesson started was "in", or they tapped (or were marked) in during it.
-- ---------------------------------------------------------------------------
create or replace function public.release_quiz(p_lesson uuid, p_now timestamptz default now())
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  l record;
  v_tz text;
  v_ids uuid[];
  v_close timestamptz;
  v_quiz uuid;
  v_topic text;
  v_end timestamptz;
begin
  select * into l from public.lessons where id = p_lesson for update;
  if not found or l.status = 'open' or l.coverage is null or l.coverage not in ('full', 'partial') then
    return jsonb_build_object('status', 'not_ready');
  end if;
  if not public.school_has_feature(l.school_id, 'daily_quiz') then
    return jsonb_build_object('status', 'off');
  end if;
  select id into v_quiz from public.quizzes where lesson_id = p_lesson;
  if found then return jsonb_build_object('status', 'exists', 'quiz_id', v_quiz); end if;
  if l.scheme_week_id is null then
    insert into public.quiz_skips (school_id, lesson_id, class_id, subject_id, reason)
    values (l.school_id, l.id, l.class_id, l.subject_id, 'no_scheme') on conflict (lesson_id) do nothing;
    return jsonb_build_object('status', 'skipped', 'reason', 'no_scheme');
  end if;
  select array_agg(id) into v_ids from (
    select id from public.quiz_questions where week_id = l.scheme_week_id and status = 'approved' order by random() limit 5
  ) x;
  if v_ids is null then
    insert into public.quiz_skips (school_id, lesson_id, week_id, class_id, subject_id, reason)
    values (l.school_id, l.id, l.scheme_week_id, l.class_id, l.subject_id, 'no_questions') on conflict (lesson_id) do nothing;
    return jsonb_build_object('status', 'skipped', 'reason', 'no_questions');
  end if;

  select timezone into v_tz from public.schools where id = l.school_id;
  select ((l.date + coalesce((select closes_at from public.quiz_settings where school_id = l.school_id), '21:00'::time)) at time zone v_tz)
    into v_close;
  if v_close < p_now + interval '30 minutes' then v_close := p_now + interval '2 hours'; end if;
  select topic into v_topic from public.scheme_weeks where id = l.scheme_week_id;

  insert into public.quizzes (school_id, lesson_id, week_id, class_id, subject_id, staff_id, class_name, subject_name, topic, question_ids, released_at, closes_at)
  values (l.school_id, l.id, l.scheme_week_id, l.class_id, l.subject_id, l.staff_id, l.class_name, l.subject_name, v_topic, v_ids, p_now, v_close)
  returning id into v_quiz;

  v_end := coalesce(l.ended_at, p_now);
  insert into public.quiz_recipients (quiz_id, student_id, school_id, reason, layout)
  select v_quiz, s.id, l.school_id, 'present', public.quiz_layout(v_ids)
  from public.students s
  where s.class_id = l.class_id and s.school_id = l.school_id and s.status = 'active'
    and (
      exists (select 1 from public.class_taps t where t.student_id = s.id and t.date = l.date and t.direction = 'in'
              and t.tapped_at between l.started_at and v_end)
      or (select t.direction from public.class_taps t where t.student_id = s.id and t.date = l.date and t.tapped_at <= l.started_at
          order by t.tapped_at desc limit 1) = 'in'
    );
  update public.quizzes set recipients = (select count(*) from public.quiz_recipients where quiz_id = v_quiz) where id = v_quiz;
  return jsonb_build_object('status', 'released', 'quiz_id', v_quiz);
end;
$$;
revoke execute on function public.release_quiz(uuid, timestamptz) from public, anon, authenticated;
grant execute on function public.release_quiz(uuid, timestamptz) to service_role;

-- The teacher sends the quiz to more of the class (null: everyone in the class who doesn't have it yet).
create or replace function public.quiz_add_students(p_quiz uuid, p_students uuid[] default null)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  q record;
  v_n integer;
begin
  select * into q from public.quizzes where id = p_quiz for update;
  if not found or q.closes_at <= now() then return 0; end if;
  insert into public.quiz_recipients (quiz_id, student_id, school_id, reason, layout)
  select q.id, s.id, q.school_id, 'added', public.quiz_layout(q.question_ids)
  from public.students s
  where s.class_id = q.class_id and s.school_id = q.school_id and s.status = 'active'
    and (p_students is null or s.id = any(p_students))
  on conflict (quiz_id, student_id) do nothing;
  get diagnostics v_n = row_count;
  update public.quizzes set recipients = (select count(*) from public.quiz_recipients where quiz_id = q.id) where id = q.id;
  return v_n;
end;
$$;
revoke execute on function public.quiz_add_students(uuid, uuid[]) from public, anon, authenticated;
grant execute on function public.quiz_add_students(uuid, uuid[]) to service_role;

-- ---------------------------------------------------------------------------
-- A student's answers: marked at once, one attempt, before the quiz closes.
-- p_answers: {"<question id>": <position the student chose, as shown to them>, …}
-- ---------------------------------------------------------------------------
create or replace function public.submit_quiz(p_quiz uuid, p_student uuid, p_answers jsonb, p_now timestamptz default now())
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  q record;
  r record;
  item jsonb;
  v_q record;
  v_shown integer;
  v_chosen integer;
  v_score integer := 0;
  v_total integer := 0;
  v_attempt uuid;
  v_results jsonb := '[]'::jsonb;
begin
  select * into r from public.quiz_recipients where quiz_id = p_quiz and student_id = p_student for update;
  if not found then return jsonb_build_object('status', 'not_yours'); end if;
  select * into q from public.quizzes where id = p_quiz;
  if exists (select 1 from public.quiz_attempts where quiz_id = p_quiz and student_id = p_student) then
    return jsonb_build_object('status', 'done');
  end if;
  if p_now > q.closes_at then return jsonb_build_object('status', 'closed'); end if;

  insert into public.quiz_attempts (quiz_id, student_id, school_id, score, total, submitted_at)
  values (p_quiz, p_student, q.school_id, 0, greatest(jsonb_array_length(r.layout), 1), p_now) returning id into v_attempt;

  for item in select * from jsonb_array_elements(r.layout) loop
    select id, answer, cardinality(options) as n into v_q from public.quiz_questions where id = (item->>'q')::uuid;
    if not found then continue; end if;
    v_total := v_total + 1;
    v_shown := case when jsonb_typeof(p_answers -> (item->>'q')) = 'number' then (p_answers ->> (item->>'q'))::integer end;
    v_chosen := case when v_shown between 0 and v_q.n - 1 then (item->'o'->>v_shown)::integer end;
    if v_chosen = v_q.answer then v_score := v_score + 1; end if;
    insert into public.quiz_answers (attempt_id, question_id, school_id, chosen, correct, answered_at)
    values (v_attempt, v_q.id, q.school_id, v_chosen, coalesce(v_chosen = v_q.answer, false), p_now);
    v_results := v_results || jsonb_build_object('q', v_q.id, 'chosen', v_chosen, 'answer', v_q.answer, 'correct', coalesce(v_chosen = v_q.answer, false));
  end loop;
  update public.quiz_attempts set score = v_score, total = greatest(v_total, 1) where id = v_attempt;

  update public.quizzes z set
    attempts = s.n,
    average = s.avg,
    needs_revision = s.avg < 50
  from (select count(*) as n, round(avg(a.score * 100.0 / a.total), 2) as avg from public.quiz_attempts a where a.quiz_id = p_quiz) s
  where z.id = p_quiz;
  return jsonb_build_object('status', 'marked', 'score', v_score, 'total', greatest(v_total, 1), 'results', v_results);
end;
$$;
revoke execute on function public.submit_quiz(uuid, uuid, jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.submit_quiz(uuid, uuid, jsonb, timestamptz) to service_role;
