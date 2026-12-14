import type { SupabaseClient } from "@supabase/supabase-js";
import { schoolHas } from "@/lib/plans";
import { friendlyTime, hhmm, localDate, localTime } from "@/lib/time";
import { OUT_LABEL, type OutReason } from "@/lib/class-reader";
import { lessonsLine, renderClassTemplate, type ClassUpdateMode } from "@/lib/class-updates";

type Db = SupabaseClient;

// ------------------------------------------------------------------ choices

/** Sets the mode for these (guardian, child) pairs. The database checks each child is that guardian's. */
export async function setClassUpdates(db: Db, pairs: { guardianId: string; studentId: string; schoolId: string }[], mode: ClassUpdateMode, via: "portal" | "whatsapp"): Promise<boolean> {
  if (!pairs.length) return false;
  const now = new Date().toISOString();
  const { error } = await db.from("class_update_prefs").upsert(
    pairs.map((p) => ({ guardian_id: p.guardianId, student_id: p.studentId, school_id: p.schoolId, mode, via, updated_at: now })),
    { onConflict: "guardian_id,student_id" },
  );
  if (error) { console.error("class update preference", error.code); return false; }
  return true;
}

export async function classUpdateModes(db: Db, guardianIds: string[]): Promise<Map<string, ClassUpdateMode>> {
  if (!guardianIds.length) return new Map();
  const { data } = await db.from("class_update_prefs").select("student_id, mode").in("guardian_id", guardianIds);
  return new Map((data ?? []).map((r) => [r.student_id as string, r.mode as ClassUpdateMode]));
}

// ------------------------------------------------------------------ the queue

type Pref = { guardian_id: string; student_id: string; mode: ClassUpdateMode; last_sent_at: string | null; guardians: { phone: string } | null; students: { first_name: string; class_id: string | null; status: string } | null };
type Event = { key: string; at: number; text: string };

/**
 * Queues lesson updates for parents who chose them (run by the send job every 2 minutes). Only for schools with class
 * updates and class readers on, on school days, from an hour before school until an hour after closing.
 *  - first_lesson: once a day, at the child's first tap into a lesson.
 *  - every_lesson: lessons since the last message plus anything unusual, at most one message per N minutes.
 *  - exceptions: one message per unusual event (missed a lesson while in school; out of class too long).
 */
export async function queueClassUpdates(db: Db, now = new Date(), onlySchool: string | null = null): Promise<number> {
  let q = db.from("class_update_prefs").select("school_id").neq("mode", "off");
  if (onlySchool) q = q.eq("school_id", onlySchool);
  const { data: rows } = await q.limit(5000);
  const schools = [...new Set((rows ?? []).map((r) => r.school_id as string))];
  let queued = 0;
  for (const id of schools) {
    try { queued += await queueForSchool(db, id, now); } catch (e) { console.error("class updates", (e as Error).message); }
  }
  return queued;
}

async function queueForSchool(db: Db, schoolId: string, now: Date): Promise<number> {
  if (!(await schoolHas(db, schoolId, "class_updates")) || !(await schoolHas(db, schoolId, "class_mode"))) return 0;
  const { data: school } = await db.from("schools").select("name, timezone, resumption_time, closing_time").eq("id", schoolId).single();
  if (!school) return 0;
  const tz = school.timezone as string;
  const today = localDate(now, tz);
  const t = localTime(now, tz);
  const minutes = (hm: string) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));
  if (minutes(t) < minutes(hhmm(school.resumption_time as string)) - 60 || minutes(t) > minutes(hhmm(school.closing_time as string)) + 60) return 0;
  const { data: schoolDay } = await db.rpc("is_school_day", { p_school: schoolId, p_date: today });
  if (schoolDay === false) return 0;

  const [{ data: settings }, { data: prefRows }] = await Promise.all([
    db.from("alert_settings").select("class_update_every_minutes, class_first_template, class_missed_template, class_out_template").eq("school_id", schoolId).maybeSingle(),
    db.from("class_update_prefs").select("guardian_id, student_id, mode, last_sent_at, guardians(phone), students(first_name, class_id, status)")
      .eq("school_id", schoolId).neq("mode", "off").limit(5000),
  ]);
  if (!settings) return 0;
  const prefs = ((prefRows ?? []) as unknown as Pref[]).filter((p) => p.guardians?.phone && p.students?.status === "active");
  if (!prefs.length) return 0;
  const studentIds = [...new Set(prefs.map((p) => p.student_id))];
  const classIds = [...new Set(prefs.map((p) => p.students!.class_id).filter((c): c is string => !!c))];

  const [{ data: taps }, { data: lessons }, { data: att }, { data: outings }] = await Promise.all([
    db.from("class_taps").select("student_id, lesson_id, direction, reason, source, tapped_at").eq("school_id", schoolId).eq("date", today).in("student_id", studentIds).order("tapped_at"),
    classIds.length ? db.from("lessons").select("id, class_id, subject_name, started_at, ended_at, status").eq("school_id", schoolId).eq("date", today).in("class_id", classIds) : Promise.resolve({ data: [] }),
    db.from("attendance").select("holder_id, sign_in_at, sign_out_at").eq("holder_type", "student").eq("date", today).in("holder_id", studentIds),
    db.from("class_outings").select("id, student_id, reason, left_at, office_alerted_at").eq("school_id", schoolId).eq("date", today).in("student_id", studentIds).not("office_alerted_at", "is", null),
  ]);
  const lessonOf = new Map((lessons ?? []).map((l) => [l.id as string, l]));
  const attOf = new Map((att ?? []).map((a) => [a.holder_id as string, a]));
  const tapsOf = new Map<string, NonNullable<typeof taps>>();
  for (const tp of taps ?? []) tapsOf.set(tp.student_id as string, [...(tapsOf.get(tp.student_id as string) ?? []), tp]);
  // Lessons where the reader was used: only those can be "missed".
  const used = new Set((taps ?? []).filter((tp) => tp.lesson_id).map((tp) => tp.lesson_id as string));
  const { data: anyTaps } = classIds.length ? await db.from("class_taps").select("lesson_id").eq("school_id", schoolId).eq("date", today).in("class_id", classIds).not("lesson_id", "is", null).limit(5000) : { data: [] };
  for (const r of anyTaps ?? []) used.add(r.lesson_id as string);

  const time = (iso: string) => friendlyTime(iso, tz);
  const base = { school: school.name as string };

  // Unusual events per child today, with the time they happened.
  const eventsFor = (studentId: string, first: string, classId: string | null): Event[] => {
    const out: Event[] = [];
    const a = attOf.get(studentId);
    const mine = tapsOf.get(studentId) ?? [];
    for (const l of lessons ?? []) {
      if (l.class_id !== classId || !l.ended_at || !used.has(l.id as string) || !a?.sign_in_at) continue;
      const start = Date.parse(l.started_at as string);
      if (Date.parse(a.sign_in_at as string) > start || (a.sign_out_at && Date.parse(a.sign_out_at as string) <= start)) continue;
      // Any card tap in that lesson (a tap out means they were there), or a teacher's mark other than "absent".
      const accounted = mine.some((tp) => tp.lesson_id === l.id && (tp.source === "tap" || tp.reason !== "absent"));
      if (accounted) continue;
      out.push({ key: `missed:${l.id}`, at: Date.parse(l.ended_at as string), text: renderClassTemplate(settings.class_missed_template as string, { ...base, first_name: first, lesson: l.subject_name as string, time: time(l.started_at as string) }) });
    }
    for (const o of outings ?? []) {
      if (o.student_id !== studentId) continue;
      out.push({ key: `out:${o.id}`, at: Date.parse(o.office_alerted_at as string), text: renderClassTemplate(settings.class_out_template as string, { ...base, first_name: first, time: time(o.left_at as string), reason: OUT_LABEL[o.reason as OutReason]?.toLowerCase() ?? "other" }) });
    }
    return out;
  };

  const rows: Record<string, unknown>[] = [];
  const sentNow: { guardian_id: string; student_id: string }[] = [];
  const msg = (p: Pref, key: string, text: string) => rows.push({
    school_id: schoolId, student_id: p.student_id, guardian_id: p.guardian_id, phone: p.guardians!.phone, type: "class_update",
    message: text, vars: { 1: school.name, 2: text }, dedupe_key: `cu:${key}:${p.student_id}:${p.guardian_id}`,
  });

  for (const p of prefs) {
    const first = p.students!.first_name;
    const ins = (tapsOf.get(p.student_id) ?? []).filter((tp) => tp.direction === "in" && tp.source === "tap");
    if (p.mode === "first_lesson") {
      const tp = ins.find((x) => x.lesson_id && lessonOf.has(x.lesson_id as string)) ?? ins[0];
      if (!tp) continue;
      const lesson = tp.lesson_id ? (lessonOf.get(tp.lesson_id as string)?.subject_name as string | undefined) : undefined;
      msg(p, `first:${today}`, renderClassTemplate(settings.class_first_template as string, { ...base, first_name: first, lesson: lesson ?? "class", time: time(tp.tapped_at as string) }));
    } else if (p.mode === "exceptions") {
      for (const e of eventsFor(p.student_id, first, p.students!.class_id)) msg(p, e.key, e.text);
    } else if (p.mode === "every_lesson") {
      const last = p.last_sent_at ? Date.parse(p.last_sent_at) : 0;
      if (now.getTime() - last < (settings.class_update_every_minutes as number) * 60_000) continue;
      const since = last;
      // The first tap into each lesson since the last message.
      const seen = new Set<string>();
      const items: { lesson: string; time: string }[] = [];
      for (const tp of ins) {
        if (Date.parse(tp.tapped_at as string) <= since) { if (tp.lesson_id) seen.add(tp.lesson_id as string); continue; }
        const key = (tp.lesson_id as string | null) ?? "none";
        if (seen.has(key)) continue;
        seen.add(key);
        const lesson = tp.lesson_id ? (lessonOf.get(tp.lesson_id as string)?.subject_name as string | undefined) : undefined;
        items.push({ lesson: lesson ?? "Class", time: time(tp.tapped_at as string) });
      }
      const events = eventsFor(p.student_id, first, p.students!.class_id).filter((e) => e.at > since);
      if (!items.length && !events.length) continue;
      const text = [lessonsLine(first, items), ...events.map((e) => e.text)].filter(Boolean).join(" ");
      msg(p, `every:${now.toISOString().slice(0, 16)}`, text);
      sentNow.push({ guardian_id: p.guardian_id, student_id: p.student_id });
    }
  }
  if (!rows.length) return 0;
  const { data: inserted, error } = await db.from("sms_logs").upsert(rows, { onConflict: "dedupe_key", ignoreDuplicates: true }).select("id");
  if (error) { console.error("class update messages", error.code); return 0; }
  for (const s of sentNow) {
    await db.from("class_update_prefs").update({ last_sent_at: now.toISOString() }).eq("guardian_id", s.guardian_id).eq("student_id", s.student_id);
  }
  return (inserted ?? []).length;
}
