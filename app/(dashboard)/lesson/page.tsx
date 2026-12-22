import type { Metadata } from "next";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { friendlyTime, localDate, localTime } from "@/lib/time";
import { clampSlide, minutesOf } from "@/lib/lesson-loop";
import { LESSON_COLS, lessonContent, myStaffId, slotsOn, teacherChannel } from "@/lib/lesson-loop-server";
import { revisionNote } from "@/lib/quiz-server";
import { PageHeader } from "@/components/dashboard/page-header";
import { BoardControls, EndLesson, LessonPing, RateLesson } from "./controls";

export const metadata: Metadata = { title: "Lesson mode" };

const day = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

export default async function LessonModePage() {
  const user = await requireSchoolArea("lesson");
  await requireFeature(user.schoolId, "lesson_loop");
  const db = createAdminClient();
  const staffId = await myStaffId(db, user);
  if (!staffId) {
    return (
      <>
        <PageHeader title="Lesson mode" description="Control your class board from this laptop while you teach." />
        <p className="surface rounded-xl p-6 text-sm text-muted-foreground">Your login isn&apos;t linked to a staff record yet. Ask the school admin to link it on the Staff page.</p>
      </>
    );
  }
  const { data: school } = await db.from("schools").select("timezone").eq("id", user.schoolId).maybeSingle();
  const tz = (school?.timezone as string | undefined) ?? "Africa/Lagos";
  const now = new Date();
  const today = localDate(now, tz);
  const since = localDate(new Date(now.getTime() - 14 * 86_400_000), tz);

  const [{ data: open }, { data: unrated }, slots] = await Promise.all([
    db.from("lessons").select(LESSON_COLS).eq("school_id", user.schoolId).eq("staff_id", staffId).eq("status", "open").order("started_at", { ascending: false }).limit(1).maybeSingle(),
    db.from("lessons").select("id, date, class_name, subject_name, started_at").eq("school_id", user.schoolId).eq("staff_id", staffId).neq("status", "open")
      .is("coverage", null).not("scheme_week_id", "is", null).gte("date", since).order("started_at", { ascending: false }).limit(10),
    slotsOn(db, user.schoolId, today),
  ]);
  const lesson = open ? await lessonContent(db, open as never) : null;
  const classroomId = (open as { classroom_id?: string | null } | null)?.classroom_id ?? null;
  const { data: state } = lesson && classroomId
    ? await db.from("board_state").select("lesson_id, slide, resource_id, blank").eq("classroom_id", classroomId).maybeSingle()
    : { data: null };
  const onBoard = !!state && state.lesson_id === lesson?.id;

  // Today's timetable for this teacher.
  const mine = slots.filter((s) => s.staff_id === staffId && s.subject_id).sort((a, b) => minutesOf(a.starts_at) - minutesOf(b.starts_at));
  const ids = (xs: (string | null)[]) => [...new Set(xs.filter(Boolean) as string[])].concat("00000000-0000-0000-0000-000000000000");
  const [{ data: classes }, { data: subjects }, { data: rooms }] = await Promise.all([
    db.from("classes").select("id, name").in("id", ids(mine.map((s) => s.class_id))),
    db.from("subjects").select("id, name").in("id", ids(mine.map((s) => s.subject_id))),
    db.from("classrooms").select("id, name").in("id", ids(mine.map((s) => s.classroom_id))),
  ]);
  const nameOf = (xs: { id: string; name: string }[] | null, id: string | null) => (id ? xs?.find((x) => x.id === id)?.name ?? "" : "");
  const t = localTime(now, tz);
  // A topic the class's last quiz showed needs revising (class average under 50%): on the running lesson and today's list.
  const openRow = open as { id: string; class_id: string | null; subject_id: string | null } | null;
  const pairs = [...new Map(mine.map((s) => [`${s.class_id}:${s.subject_id}`, s])).values()];
  const [nowRevise, ...slotRevise] = await Promise.all([
    openRow ? revisionNote(db, user.schoolId, openRow.class_id, openRow.subject_id, openRow.id) : Promise.resolve(null),
    ...pairs.map((s) => revisionNote(db, user.schoolId, s.class_id, s.subject_id, openRow?.id)),
  ]);
  const reviseFor = new Map(pairs.map((s, i) => [`${s.class_id}:${s.subject_id}`, slotRevise[i]]));

  return (
    <>
      <LessonPing channel={teacherChannel(user.id)} />
      <PageHeader title="Lesson mode" description="Tap your card at the class reader to start a lesson. It opens here, and you control the class board from this page." />

      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <section className="surface rounded-xl p-5" aria-labelledby="now-title">
          {lesson ? (
            <>
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h2 id="now-title" className="text-xl font-semibold text-ink">{lesson.subject} · {lesson.className}</h2>
                <p className="text-sm text-muted-foreground">
                  Started {friendlyTime(lesson.startedAt, tz)}{lesson.plannedEnd ? ` · ends ${friendlyTime(lesson.plannedEnd, tz)}` : ""}{lesson.unscheduled ? " · not on the timetable" : ""}
                </p>
              </div>
              {nowRevise && (
                <p role="status" className="mt-3 rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-950">
                  <span className="font-semibold">Needs revision: {nowRevise.topic}.</span> The class averaged {nowRevise.average}% on its last quiz. Go over it again before moving on.
                </p>
              )}
              <div className="mt-3 rounded-lg bg-muted/60 px-4 py-3">
                <p className="text-sm text-muted-foreground">
                  {lesson.weekNo ? `Week ${lesson.weekNo}${lesson.carried ? " · continued from last lesson" : ""}${lesson.draft ? " · scheme not approved yet" : ""}` : "No scheme of work for this week."}
                </p>
                {lesson.topic && <p className="mt-1 font-medium text-ink">{lesson.topic}</p>}
                {lesson.objectives.length > 0 && (
                  <ul className="mt-2 list-disc space-y-0.5 pl-5 text-sm text-ink">{lesson.objectives.map((o) => <li key={o}>{o}</li>)}</ul>
                )}
              </div>
              <h3 className="mt-6 mb-3 font-semibold text-ink">The class board</h3>
              <BoardControls lessonId={lesson.id} hasBoard={onBoard} slides={lesson.slides.length} resources={lesson.resources}
                state={{ slide: clampSlide((state?.slide as number) ?? 0, lesson.slides.length), resourceId: (state?.resource_id as string | null) ?? null, blank: state?.blank === true }} />
              {onBoard && lesson.slides.length > 0 && !state?.resource_id && (
                <div className="mt-4 rounded-lg border border-border p-4">
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">On the board now</p>
                  <p className="mt-1 font-semibold text-ink">{lesson.slides[clampSlide((state?.slide as number) ?? 0, lesson.slides.length)]?.title}</p>
                </div>
              )}
              <h3 className="mt-6 mb-3 font-semibold text-ink">End the lesson</h3>
              <p className="mb-3 text-sm text-muted-foreground">How much of today&apos;s topic did you cover? Partly or not covered brings it back next lesson.</p>
              <EndLesson lessonId={lesson.id} />
            </>
          ) : (
            <>
              <h2 id="now-title" className="text-xl font-semibold text-ink">No lesson running</h2>
              <p className="mt-2 text-sm text-muted-foreground">Tap your card at the class reader when you get to class. This page updates by itself.</p>
            </>
          )}
        </section>

        <aside className="space-y-6">
          <section className="surface rounded-xl p-5" aria-labelledby="today-title">
            <h2 id="today-title" className="mb-3 font-semibold text-ink">Your lessons today</h2>
            {mine.length === 0 ? <p className="text-sm text-muted-foreground">Nothing on the timetable for you today.</p> : (
              <ol className="space-y-2">
                {mine.map((s) => (
                  <li key={s.slot_id} className={`text-sm ${s.ends_at.slice(0, 5) <= t ? "text-muted-foreground" : "text-ink"}`}>
                    <span className="tabular-nums">{s.starts_at.slice(0, 5)}</span> · {nameOf(subjects, s.subject_id)} · {nameOf(classes, s.class_id)}
                    {s.classroom_id ? ` · ${nameOf(rooms, s.classroom_id)}` : ""}
                    {reviseFor.get(`${s.class_id}:${s.subject_id}`) && (
                      <span className="mt-0.5 block text-xs text-amber-800">Needs revision: {reviseFor.get(`${s.class_id}:${s.subject_id}`)!.topic} ({reviseFor.get(`${s.class_id}:${s.subject_id}`)!.average}% on the quiz)</span>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </section>
          {(unrated ?? []).length > 0 && (
            <section className="surface rounded-xl p-5" aria-labelledby="rate-title">
              <h2 id="rate-title" className="font-semibold text-ink">How much did you cover?</h2>
              <p className="mb-3 text-sm text-muted-foreground">These lessons ended without an answer.</p>
              <ul className="space-y-5">
                {(unrated ?? []).map((l) => (
                  <li key={l.id}>
                    <p className="mb-2 text-sm font-medium text-ink">{day(l.date as string)} · {l.subject_name} · {l.class_name}</p>
                    <RateLesson lessonId={l.id as string} />
                  </li>
                ))}
              </ul>
            </section>
          )}
        </aside>
      </div>
    </>
  );
}
