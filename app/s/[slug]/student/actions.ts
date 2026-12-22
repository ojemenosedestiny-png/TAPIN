"use server";

import { cookies, headers } from "next/headers";
import { isSuspended } from "@/lib/suspension";
import { redirect } from "next/navigation";
import { LAST_ACTIVE_COOKIE, LAST_ACTIVE_OPTIONS } from "@/lib/auth/idle";
import { LAST_SIGN_IN_COOKIE, LAST_SIGN_IN_OPTIONS } from "@/lib/auth/sign-in-pages";
import { writeAudit } from "@/lib/audit";
import { siteSchool } from "@/lib/brand-server";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { studentByAdmission, cleanAdmissionNo } from "@/lib/student-signin";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { lockKey, lockedFor, lockedText, rightPassword, wrongPassword } from "@/lib/auth/lockout";

export type StudentSignInState = { error?: string };
const WRONG = "That admission number and password don't match. Check them, or ask your teacher to reset your password.";

/** Admission number and password, at this school's address only. The same answer whether or not the number exists. */
export async function studentSignIn(_prev: StudentSignInState, fd: FormData): Promise<StudentSignInState> {
  const school = await siteSchool();
  if (!school || school.kind !== "school") return { error: "Open your school's own TapIn address to sign in." };
  const admission = cleanAdmissionNo(String(fd.get("admission_no") ?? ""));
  const password = String(fd.get("password") ?? "");
  if (!admission || !password) return { error: "Enter your admission number and password." };
  if (await isSuspended(createAdminClient(), school.id)) return { error: "TapIn is paused for your school at the moment." };

  const ip = (await headers()).get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const who = `${school.id}:${admission.toLowerCase()}`;
  // A classroom shares one address, so the per-address limit is generous; each student gets 5 tries per 15 minutes.
  if (!(await checkRateLimitShared(`student-pw-ip:${ip}`, { max: 60, windowMs: 15 * 60_000 })).ok || !(await checkRateLimitShared(`student-pw:${who}`, { max: 5, windowMs: 15 * 60_000 })).ok) {
    return { error: "Too many tries. Wait 15 minutes, or ask your teacher." };
  }

  const key = lockKey("student", who);
  const locked = await lockedFor(key);
  if (locked) return { error: `${lockedText(locked)} Or ask your teacher.` };
  const found = await studentByAdmission(createAdminClient(), school.id, admission);
  if (!found) { await wrongPassword(key); return { error: WRONG }; }
  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({ email: found.email, password });
  if (error) {
    const now = await wrongPassword(key);
    if (now) {
      await writeAudit({ schoolId: school.id, actorId: null, action: "student.locked", entity: "students", entityId: found.studentId, details: { minutes: now } });
      return { error: `${lockedText(now)} Or ask your teacher.` };
    }
    return { error: WRONG };
  }
  await rightPassword(key);
  await writeAudit({ schoolId: school.id, actorId: null, action: "student.sign_in", entity: "students", entityId: found.studentId, details: { by: "password" } });
  const jar = await cookies();
  jar.set(LAST_ACTIVE_COOKIE, String(Date.now()), LAST_ACTIVE_OPTIONS);
  jar.set(LAST_SIGN_IN_COOKIE, "student", LAST_SIGN_IN_OPTIONS);
  redirect("/my-day");
}

export async function studentSignOut() {
  const supabase = await createClient();
  await supabase.auth.signOut();
  (await cookies()).delete(LAST_ACTIVE_COOKIE);
  redirect("/student");
}
