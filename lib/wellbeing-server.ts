import type { SupabaseClient } from "@supabase/supabase-js";
import { friendlyTime } from "@/lib/time";
import { alertPeople, safetyAudit } from "@/lib/safety-server";
import { DEFAULT_WELLBEING_NOTE, wellbeingNote, type WellbeingSign } from "@/lib/safety";

type Db = SupabaseClient;

export type Checkin = { id: string; studentId: string; note: string; week: string; answer: "checked_fine" | "raised" | null };

/**
 * The quiet notes for a class teacher about their own class (last two weeks): the note only, never the signs.
 * Reading them is audited.
 */
export async function teacherCheckins(db: Db, schoolId: string, userId: string, classId: string): Promise<Checkin[]> {
  const { data: cls } = await db.from("classes").select("class_teacher_id").eq("id", classId).eq("school_id", schoolId).maybeSingle();
  if (!cls || cls.class_teacher_id !== userId) return [];
  const since = new Date(Date.now() - 14 * 86_400_000).toISOString().slice(0, 10);
  const [{ data }, { data: settings }] = await Promise.all([
    db.from("wellbeing_flags").select("id, student_id, week, teacher_answer, students(first_name)").eq("school_id", schoolId).eq("class_id", classId).gte("week", since).order("week", { ascending: false }),
    db.from("safety_settings").select("wellbeing_note").eq("school_id", schoolId).maybeSingle(),
  ]);
  if (!data?.length) return [];
  for (const r of data) await safetyAudit(db, { schoolId, actorId: userId, action: "checkin.view", entity: "student", entityId: r.student_id as string });
  const tpl = (settings?.wellbeing_note as string | undefined) ?? DEFAULT_WELLBEING_NOTE;
  return data.map((r) => ({
    id: r.id as string, studentId: r.student_id as string, week: r.week as string, answer: (r.teacher_answer as Checkin["answer"]) ?? null,
    note: wellbeingNote(tpl, (r.students as unknown as { first_name: string } | null)?.first_name ?? "A child"),
  }));
}

/** The class teacher answers: checked and fine, or raised with the safety lead (who is then told). */
export async function answerCheckin(db: Db, o: { schoolId: string; userId: string; id: string; answer: "checked_fine" | "raised"; sendNow?: boolean }): Promise<boolean> {
  const { data: flag } = await db.from("wellbeing_flags").select("id, class_id, classes(class_teacher_id, name)").eq("id", o.id).eq("school_id", o.schoolId).maybeSingle();
  const cls = flag?.classes as unknown as { class_teacher_id: string | null; name: string } | null;
  if (!flag || cls?.class_teacher_id !== o.userId) return false;
  const { data } = await db.from("wellbeing_flags").update({ teacher_answer: o.answer, answered_by: o.userId, answered_at: new Date().toISOString() })
    .eq("id", o.id).is("teacher_answer", null).select("id");
  if (!data?.length) return false;
  await safetyAudit(db, { schoolId: o.schoolId, actorId: o.userId, action: o.answer === "raised" ? "checkin.raised" : "checkin.fine", entity: "student", entityId: null });
  if (o.answer === "raised") {
    const { data: school } = await db.from("schools").select("timezone").eq("id", o.schoolId).single();
    await alertPeople(db, o.schoolId, ["lead"], { time: friendlyTime(new Date(), (school?.timezone as string) ?? "Africa/Lagos"), place: cls.name, escalated: false, kind: "raised", key: `checkin:${o.id}`, sendNow: o.sendNow !== false });
  }
  return true;
}

export type FlagRow = { id: string; studentId: string; child: string; className: string | null; week: string; signs: WellbeingSign[]; answer: Checkin["answer"]; answeredBy: string | null; hasTeacher: boolean };

/** All flags for the safety leads and principal (audited). */
export async function listWellbeingFlags(db: Db, schoolId: string, actorId: string): Promise<FlagRow[]> {
  await safetyAudit(db, { schoolId, actorId, action: "checkin.list", entity: "student" });
  const { data } = await db.from("wellbeing_flags").select("id, student_id, week, signs, teacher_answer, students(first_name, last_name), classes(name, class_teacher_id), users:users!wellbeing_flags_answered_by_fkey(name)")
    .eq("school_id", schoolId).order("week", { ascending: false }).order("created_at", { ascending: false }).limit(200);
  return (data ?? []).map((r) => {
    const st = r.students as unknown as { first_name: string; last_name: string } | null;
    const cls = r.classes as unknown as { name: string; class_teacher_id: string | null } | null;
    return {
      id: r.id as string, studentId: r.student_id as string, child: st ? `${st.first_name} ${st.last_name}` : "A student", className: cls?.name ?? null,
      week: r.week as string, signs: (r.signs as WellbeingSign[]) ?? [], answer: (r.teacher_answer as Checkin["answer"]) ?? null,
      answeredBy: (r.users as unknown as { name: string } | null)?.name ?? null, hasTeacher: !!cls?.class_teacher_id,
    };
  });
}
