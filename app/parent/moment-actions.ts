"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { myChildren } from "@/lib/parent-children";
import { schoolHas } from "@/lib/plans";
import { idSchema } from "@/lib/validation";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { reportMoment, setMediaConsent } from "@/lib/moments-server";

/** A parent reports a Moment of their child: hidden for everyone until the school reviews it. */
export async function reportMomentAction(momentId: string, reason: string): Promise<{ ok: boolean; error?: string }> {
  const id = idSchema.safeParse(momentId);
  const text = String(reason ?? "").trim();
  if (!id.success || text.length < 2 || text.length > 300) return { ok: false, error: "Tell us briefly what's wrong." };
  const me = await myChildren();
  if (!me) return { ok: false, error: "Please sign in again." };
  if (!(await checkRateLimitShared(`moment-report:${me.userId}`, { max: 10, windowMs: 60 * 60_000 })).ok) return { ok: false, error: "Too many reports. Please try later." };
  const ok = await reportMoment(createAdminClient(), { guardianIds: me.guardianIds, momentId: id.data, reason: text });
  if (!ok) return { ok: false, error: "Couldn't find that photo." };
  revalidatePath("/parent", "layout");
  return { ok: true };
}

/** A parent's photo consent for one of their own children. "No" removes the child's copies straight away. */
export async function setPhotoConsent(studentId: string, answer: "yes" | "no"): Promise<{ ok: boolean; error?: string }> {
  const id = idSchema.safeParse(studentId);
  if (!id.success || (answer !== "yes" && answer !== "no")) return { ok: false, error: "Invalid choice." };
  const me = await myChildren();
  const kid = me?.students.find((s) => s.id === id.data);
  if (!me || !kid) return { ok: false, error: "We couldn't find that child." };
  const db = createAdminClient();
  if (!(await schoolHas(db, kid.school_id, "moments"))) return { ok: false, error: "Your school doesn't share Moments yet." };
  if (!(await checkRateLimitShared(`parent-consent:${me.userId}`, { max: 20, windowMs: 60 * 60_000 })).ok) return { ok: false, error: "Too many changes. Please try later." };
  const ok = await setMediaConsent(db, { guardianIds: me.guardianIds, studentId: id.data, schoolId: kid.school_id, answer });
  if (!ok) return { ok: false, error: "Couldn't save your answer. Please try again." };
  revalidatePath("/parent", "layout");
  return { ok: true };
}
