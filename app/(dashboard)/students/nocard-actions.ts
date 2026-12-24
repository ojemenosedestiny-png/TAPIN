"use server";

import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { requireSchoolArea } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { idSchema } from "@/lib/validation";
import { NO_CARD_UID } from "@/lib/nfc";
import { noCardNotes } from "@/lib/no-card";
import { processOutbox, queueTapAlertsWithRetry } from "@/lib/alerts";
import { friendlyTime, hhmm, localDate, localTime } from "@/lib/time";
import type { ActionState } from "@/components/forms/field";

/**
 * A student came without their card: a school admin or their class teacher signs them in from the dashboard.
 * Recorded like a kiosk sign-in (the real time, late if after resumption), marked "no card", and the parents
 * get the usual arrival message. Only students the user may see (RLS), and only once a day.
 */
export async function signInWithoutCard(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireSchoolArea("students");
  const id = idSchema.safeParse(formData.get("student_id"));
  if (!id.success) return { errors: { _form: "Invalid request." } };

  // Through RLS: a teacher only sees students in their own classes.
  const supabase = await createClient();
  const { data: student } = await supabase.from("students")
    .select("id, first_name, last_name, class_id, status, classes(name)").eq("id", id.data).maybeSingle();
  if (!student) return { errors: { _form: "You can only sign in students in your own classes." } };
  if (student.status !== "active") return { errors: { _form: "This student is no longer active." } };

  const db = createAdminClient();
  const { data: school } = await db.from("schools").select("id, name, timezone, resumption_time").eq("id", user.schoolId).single();
  if (!school) return { errors: { _form: "School not found." } };
  const now = new Date();
  const date = localDate(now, school.timezone);
  const late = hhmm(localTime(now, school.timezone)) > hhmm(school.resumption_time);
  const name = `${student.first_name} ${student.last_name}`;

  const { error } = await db.from("attendance").insert({
    school_id: user.schoolId, holder_type: "student", holder_id: student.id, date, sign_in_at: now.toISOString(), device_id: null,
  });
  if (error?.code === "23505") return { errors: { _form: `${student.first_name} is already signed in today.` } };
  if (error) return { errors: { _form: "Could not sign them in. Please try again." } };

  await db.from("tap_events").insert({
    school_id: user.schoolId, device_id: null, uid: NO_CARD_UID, holder_type: "student", holder_id: student.id,
    result: "signed_in", late, tapped_at: now.toISOString(),
  });
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "attendance.no_card", entity: "attendance", entityId: student.id, details: { date, late } });

  // The parents' message and the office note, after the answer.
  const className = (student.classes as unknown as { name: string } | null)?.name ?? null;
  after(async () => {
    const queued = await queueTapAlertsWithRetry(db, {
      school: { id: school.id, name: school.name, timezone: school.timezone },
      student: { id: student.id, firstName: student.first_name, fullName: name, classId: student.class_id, className },
      action: "signed_in", late, tappedAt: now,
    });
    if (queued) await processOutbox(db, { limit: 20, schoolId: school.id });
    await noCardNotes(db, {
      schoolId: school.id, studentId: student.id, name, place: "the dashboard", time: friendlyTime(now, school.timezone),
      by: user.name, action: "signed_in", at: now, timeZone: school.timezone,
    });
  });

  revalidatePath("/today", "layout");
  revalidatePath("/students");
  return { ok: `${student.first_name} is signed in${late ? " (late)" : ""}. Their parents are being told.` };
}
