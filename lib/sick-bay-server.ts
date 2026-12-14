import type { SupabaseClient } from "@supabase/supabase-js";
import { schoolHas } from "@/lib/plans";
import { renderTemplate } from "@/lib/alert-rules";
import { friendlyTime } from "@/lib/time";
import type { OutReason } from "@/lib/class-reader";

type Db = SupabaseClient;

/** Time limits out of class, per reason (minutes). Sick bay has no timer: it goes on the nurse's list. */
export type OutLimits = Record<Exclude<OutReason, "sick_bay">, number>;
export const DEFAULT_OUT_LIMITS: OutLimits = { toilet: 10, library: 20, office: 20, other: 15 };

export async function outLimits(db: Db, schoolId: string): Promise<OutLimits> {
  const { data } = await db.from("alert_settings").select("out_toilet_minutes, out_library_minutes, out_office_minutes, out_other_minutes").eq("school_id", schoolId).maybeSingle();
  if (!data) return DEFAULT_OUT_LIMITS;
  return {
    toilet: (data.out_toilet_minutes as number) ?? DEFAULT_OUT_LIMITS.toilet, library: (data.out_library_minutes as number) ?? DEFAULT_OUT_LIMITS.library,
    office: (data.out_office_minutes as number) ?? DEFAULT_OUT_LIMITS.office, other: (data.out_other_minutes as number) ?? DEFAULT_OUT_LIMITS.other,
  };
}

// ------------------------------------------------------------------ time out of class

/** A card tap out (not to the sick bay) starts the clock for that reason. */
export async function openOuting(db: Db, o: { schoolId: string; studentId: string; classId: string | null; lessonId: string | null; tapId: number; reason: Exclude<OutReason, "sick_bay">; date: string; at: Date }) {
  const limits = await outLimits(db, o.schoolId);
  // A child is out once at a time: anything still open (a missed tap back in) is closed first.
  await closeOuting(db, { schoolId: o.schoolId, studentId: o.studentId, at: o.at, by: "tap", tapId: null });
  const { error } = await db.from("class_outings").insert({
    school_id: o.schoolId, student_id: o.studentId, class_id: o.classId, lesson_id: o.lessonId, out_tap_id: o.tapId,
    reason: o.reason, date: o.date, left_at: o.at.toISOString(), limit_minutes: limits[o.reason],
  });
  if (error && error.code !== "23505") console.error("open outing", error.code);
}

/** Back in class (a tap in, or the teacher's "with me"): closes the child's open outing, if any. */
export async function closeOuting(db: Db, o: { schoolId: string; studentId: string; at: Date; by: "tap" | "teacher"; tapId: number | null }) {
  const { error } = await db.from("class_outings").update({ status: "back", back_at: o.at.toISOString(), back_tap_id: o.tapId, closed_by: o.by })
    .eq("school_id", o.schoolId).eq("student_id", o.studentId).eq("status", "out");
  if (error) console.error("close outing", error.code);
}

// ------------------------------------------------------------------ sick bay

/**
 * A child goes to the sick bay (a card tap out, the teacher's mark, or the nurse adds them). Opens a visit on the
 * nurse's list (one open visit per child) and, with class updates on, tells the parents once.
 */
export async function openSickBayVisit(db: Db, o: { schoolId: string; studentId: string; classId: string | null; from: "tap" | "teacher" | "nurse"; tapId: number | null; date: string; at: Date }): Promise<string | null> {
  await closeOuting(db, { schoolId: o.schoolId, studentId: o.studentId, at: o.at, by: o.from === "tap" ? "tap" : "teacher", tapId: null });
  const { data, error } = await db.from("sick_bay_visits").insert({
    school_id: o.schoolId, student_id: o.studentId, class_id: o.classId, date: o.date, came_at: o.at.toISOString(), came_from: o.from, class_tap_id: o.tapId,
  }).select("id").single();
  if (error) {
    if (error.code !== "23505") console.error("open sick bay visit", error.code);
    return null; // already in the sick bay
  }
  await tellParentsSickBay(db, o.schoolId, data.id as string);
  return data.id as string;
}

/** The nurse (or a returning tap) closes the visit: back to class, going home, or other, with an optional note. */
export async function closeSickBayVisit(db: Db, o: { schoolId: string; visitId?: string; studentId?: string; outcome: "back_to_class" | "home" | "other"; note?: string | null; userId?: string | null; at?: Date }): Promise<boolean> {
  const patch: Record<string, unknown> = { left_at: (o.at ?? new Date()).toISOString(), outcome: o.outcome };
  if (o.note !== undefined) { patch.note = o.note || null; patch.noted_by = o.userId ?? null; }
  let q = db.from("sick_bay_visits").update(patch).eq("school_id", o.schoolId).is("left_at", null);
  if (o.visitId) q = q.eq("id", o.visitId);
  else if (o.studentId) q = q.eq("student_id", o.studentId);
  else return false;
  const { data, error } = await q.select("id");
  if (error) { console.error("close sick bay visit", error.code); return false; }
  return (data ?? []).length > 0;
}

/** The nurse's note on an open or closed visit (today's list). */
export async function noteSickBayVisit(db: Db, schoolId: string, visitId: string, note: string, userId: string): Promise<boolean> {
  const { data, error } = await db.from("sick_bay_visits").update({ note: note || null, noted_by: userId }).eq("school_id", schoolId).eq("id", visitId).select("id");
  if (error) { console.error("sick bay note", error.code); return false; }
  return (data ?? []).length > 0;
}

/** One calm message to each guardian per visit, only when the school has class updates and the message switched on. */
export async function tellParentsSickBay(db: Db, schoolId: string, visitId: string): Promise<number> {
  if (!(await schoolHas(db, schoolId, "class_updates"))) return 0;
  const [{ data: settings }, { data: visit }, { data: school }] = await Promise.all([
    db.from("alert_settings").select("sick_bay_parent_enabled, sick_bay_template").eq("school_id", schoolId).maybeSingle(),
    db.from("sick_bay_visits").select("id, student_id, came_at, parent_told_at").eq("id", visitId).eq("school_id", schoolId).maybeSingle(),
    db.from("schools").select("name, timezone").eq("id", schoolId).maybeSingle(),
  ]);
  if (!settings?.sick_bay_parent_enabled || !visit || visit.parent_told_at || !school) return 0;
  const [{ data: st }, { data: links }] = await Promise.all([
    db.from("students").select("first_name, last_name").eq("id", visit.student_id).maybeSingle(),
    db.from("student_guardians").select("guardians(id, phone)").eq("student_id", visit.student_id),
  ]);
  if (!st) return 0;
  const text = renderTemplate(settings.sick_bay_template as string, {
    first_name: st.first_name as string, full_name: `${st.first_name} ${st.last_name}`, school: school.name as string,
    time: friendlyTime(visit.came_at as string, school.timezone as string),
  }).replace(/\s+/g, " ").trim();
  const rows = (links ?? []).flatMap((l) => {
    const g = l.guardians as unknown as { id: string; phone: string } | null;
    return g ? [{
      school_id: schoolId, student_id: visit.student_id, guardian_id: g.id, phone: g.phone, type: "sick_bay", message: text,
      vars: { 1: school.name, 2: text }, dedupe_key: `sickbay:${visit.id}:${g.id}`,
    }] : [];
  });
  if (!rows.length) return 0;
  const { error } = await db.from("sms_logs").upsert(rows, { onConflict: "dedupe_key", ignoreDuplicates: true });
  if (error) { console.error("sick bay message", error.code); return 0; }
  await db.from("sick_bay_visits").update({ parent_told_at: new Date().toISOString() }).eq("id", visit.id);
  return rows.length;
}
