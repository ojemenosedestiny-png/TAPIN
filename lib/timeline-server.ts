import type { SupabaseClient } from "@supabase/supabase-js";
import { schoolHas } from "@/lib/plans";
import { hhmm, localDate } from "@/lib/time";
import { buildDay, type DayInput, type TimelineItem } from "@/lib/timeline";
import { signView } from "@/lib/moments";
import { quizOn, quizSettings } from "@/lib/quiz-server";

type Db = SupabaseClient;

/** Whether a school shows the day timeline (class updates and class readers on). */
export async function timelineOn(db: Db, schoolId: string): Promise<boolean> {
  return (await schoolHas(db, schoolId, "class_updates")) && (await schoolHas(db, schoolId, "class_mode"));
}

/**
 * One child's timeline for each day from `from` to `to` (school-local dates), newest first. Server only: call it
 * only for a child the caller is allowed to see (the parent portal proves that with parent_children first).
 */
export async function loadTimelines(db: Db, studentId: string, from: string, to: string, now = new Date(), viewer: { guardianId: string } | null = null): Promise<{ date: string; items: TimelineItem[] }[]> {
  const { data: st } = await db.from("students").select("id, school_id, class_id, transport, schools(timezone, resumption_time)").eq("id", studentId).maybeSingle();
  if (!st) return [];
  const school = st.schools as unknown as { timezone: string; resumption_time: string };
  const schoolId = st.school_id as string;
  const [walletOn, { data: settings }] = await Promise.all([
    schoolHas(db, schoolId, "wallet"),
    db.from("alert_settings").select("lunch_end_time").eq("school_id", schoolId).maybeSingle(),
  ]);
  const [{ data: att }, { data: exc }, { data: lessons }, { data: taps }, { data: outings }, { data: bay }, { data: sales }] = await Promise.all([
    db.from("attendance").select("date, sign_in_at, sign_out_at, picked_up_by").eq("holder_type", "student").eq("holder_id", studentId).gte("date", from).lte("date", to),
    db.from("excusals").select("date, reason").eq("student_id", studentId).gte("date", from).lte("date", to),
    st.class_id ? db.from("lessons").select("id, date, subject_name, started_at, ended_at, staff(name)").eq("class_id", st.class_id).gte("date", from).lte("date", to).order("started_at") : Promise.resolve({ data: [] }),
    db.from("class_taps").select("date, lesson_id, direction, reason, source, tapped_at").eq("student_id", studentId).gte("date", from).lte("date", to).order("tapped_at"),
    db.from("class_outings").select("date, lesson_id, reason, left_at, back_at").eq("student_id", studentId).gte("date", from).lte("date", to),
    db.from("sick_bay_visits").select("date, came_at, left_at, outcome, note").eq("student_id", studentId).gte("date", from).lte("date", to),
    walletOn ? db.from("sales").select("id, sale_date, sold_at, total_kobo, vendors(name), sale_items(name, qty)").eq("student_id", studentId).eq("status", "approved").gte("sale_date", from).lte("sale_date", to) : Promise.resolve({ data: [] }),
  ]);
  // Moments: only for a parent viewer, and only their own child's copies.
  const momentsBy = new Map<string, { at: string; caption: string | null; image: string; momentId: string }[]>();
  if (viewer && (await schoolHas(db, schoolId, "moments"))) {
    const { data: tags } = await db.from("moment_tags").select("moment_id, copy_path, moments(date, status, shared_at, caption)").eq("student_id", studentId).not("copy_path", "is", null);
    for (const t of tags ?? []) {
      const m = t.moments as unknown as { date: string; status: string; shared_at: string | null; caption: string | null } | null;
      if (!m || m.status !== "shared" || !m.shared_at || m.date < from || m.date > to) continue;
      momentsBy.set(m.date, [...(momentsBy.get(m.date) ?? []), { at: m.shared_at, caption: m.caption, image: signView(t.moment_id as string, studentId, viewer.guardianId, now.getTime()), momentId: t.moment_id as string }]);
    }
  }
  // Quizzes the child finished: only for a parent viewer, and only when the school lets parents see scores.
  const quizzesBy = new Map<string, NonNullable<DayInput["quizzes"]>>();
  if (viewer && (await quizOn(db, schoolId)) && (await quizSettings(db, schoolId)).parents_see) {
    const { data: tries } = await db.from("quiz_attempts").select("score, total, submitted_at, quizzes(subject_name, topic)").eq("school_id", schoolId).eq("student_id", studentId)
      .gte("submitted_at", new Date(new Date(`${from}T00:00:00Z`).getTime() - 86_400_000).toISOString())
      .lte("submitted_at", new Date(new Date(`${to}T23:59:59Z`).getTime() + 86_400_000).toISOString()).limit(200);
    for (const q of tries ?? []) {
      const z = q.quizzes as unknown as { subject_name: string; topic: string | null } | null;
      const date = localDate(new Date(q.submitted_at as string), school.timezone);
      if (date < from || date > to) continue;
      quizzesBy.set(date, [...(quizzesBy.get(date) ?? []), { at: q.submitted_at as string, subject: z?.subject_name ?? "Quiz", topic: z?.topic ?? null, score: q.score as number, total: q.total as number }]);
    }
  }
  const lessonIds = (lessons ?? []).map((l) => l.id as string);
  const [{ data: notes }, { data: used }] = await Promise.all([
    lessonIds.length ? db.from("lesson_notes").select("lesson_id, body").in("lesson_id", lessonIds) : Promise.resolve({ data: [] }),
    lessonIds.length ? db.from("class_taps").select("lesson_id").in("lesson_id", lessonIds).limit(5000) : Promise.resolve({ data: [] }),
  ]);
  const usedSet = new Set((used ?? []).map((u) => u.lesson_id as string));
  const noteMap = new Map((notes ?? []).map((n) => [n.lesson_id as string, n.body as string]));
  type Row = Record<string, unknown>;
  const by = (rows: unknown, key: string) => {
    const m = new Map<string, Row[]>();
    for (const r of (rows ?? []) as Row[]) m.set(r[key] as string, [...(m.get(r[key] as string) ?? []), r]);
    return m;
  };
  const attBy = new Map((att ?? []).map((a) => [a.date as string, a]));
  const excBy = new Map((exc ?? []).map((e) => [e.date as string, e.reason as string]));
  const lessonsBy = by(lessons, "date"), tapsBy = by(taps, "date"), outBy = by(outings, "date"), bayBy = by(bay, "date"), salesBy = by(sales, "sale_date");
  const resumption = hhmm(school.resumption_time);
  const localHm = (iso: string) => new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: school.timezone }).format(new Date(iso));

  const days: string[] = [];
  for (let d = new Date(`${to}T12:00:00Z`); d >= new Date(`${from}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - 1)) days.push(d.toISOString().slice(0, 10));
  return days.map((date) => {
    const a = attBy.get(date);
    const input: DayInput = {
      date, tz: school.timezone, now,
      attendance: a ? { sign_in_at: a.sign_in_at as string | null, sign_out_at: a.sign_out_at as string | null, picked_up_by: (a.picked_up_by as string | null) ?? null, late: !!a.sign_in_at && localHm(a.sign_in_at as string) > resumption } : null,
      transport: st.transport === "bus" ? "bus" : "parent",
      excusedReason: excBy.get(date) ?? null,
      lessons: (lessonsBy.get(date) ?? []).map((l) => ({ id: l.id as string, subject: l.subject_name as string, teacher: (l.staff as unknown as { name: string } | null)?.name ?? "", startedAt: l.started_at as string, endedAt: (l.ended_at as string | null) ?? null, readerUsed: usedSet.has(l.id as string) })),
      taps: (tapsBy.get(date) ?? []).map((x) => ({ lessonId: (x.lesson_id as string | null) ?? null, direction: x.direction as "in" | "out", reason: (x.reason as string | null) ?? null, source: x.source as "tap" | "teacher", at: x.tapped_at as string })),
      outings: (outBy.get(date) ?? []).map((o) => ({ lessonId: (o.lesson_id as string | null) ?? null, reason: o.reason as "toilet", leftAt: o.left_at as string, backAt: (o.back_at as string | null) ?? null })),
      notes: noteMap,
      sickBay: (bayBy.get(date) ?? []).map((v) => ({ cameAt: v.came_at as string, leftAt: (v.left_at as string | null) ?? null, outcome: (v.outcome as string | null) ?? null, note: (v.note as string | null) ?? null })),
      purchases: (salesBy.get(date) ?? []).map((s) => ({ at: s.sold_at as string, totalKobo: Number(s.total_kobo), items: ((s.sale_items as unknown as { name: string; qty: number }[]) ?? []), vendor: (s.vendors as unknown as { name: string } | null)?.name ?? "" })),
      lunchEnd: walletOn && settings?.lunch_end_time ? hhmm(settings.lunch_end_time as string) : null,
      moments: momentsBy.get(date) ?? [],
      quizzes: quizzesBy.get(date) ?? [],
    };
    return { date, items: buildDay(input) };
  });
}

/** Today's date and the first day shown, for a school's timeline length. */
export async function timelineRange(db: Db, schoolId: string, tz: string, now = new Date()): Promise<{ today: string; from: string }> {
  const { data } = await db.from("alert_settings").select("timeline_days").eq("school_id", schoolId).maybeSingle();
  const daysBack = Math.max(1, Math.min(60, (data?.timeline_days as number) ?? 14));
  const today = localDate(now, tz);
  const from = new Date(`${today}T12:00:00Z`);
  from.setUTCDate(from.getUTCDate() - (daysBack - 1));
  return { today, from: from.toISOString().slice(0, 10) };
}
