"use server";

import { isAdminRole } from "@/lib/auth/roles";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { idSchema } from "@/lib/validation";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { MOMENT_PLACES, type MomentPlace } from "@/lib/moments";
import { createMoment, deleteMoment, saveTags, shareMoment } from "@/lib/moments-server";

async function guard() {
  const user = await requireSchoolArea("moments");
  await requireFeature(user.schoolId, "moments");
  return user;
}

const takeForm = z.object({
  class_id: idSchema,
  place: z.enum(MOMENT_PLACES as [string, ...string[]], { message: "Where was it taken?" }),
  caption: z.string().trim().max(140, "Keep the caption under 140 characters.").optional(),
  not_blocked: z.literal("on", { message: "Please confirm where it wasn't taken." }),
});

/** A teacher uploads a photo (already made smaller on the phone). Returns the new Moment's id to tag. */
export async function takeMoment(fd: FormData): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const user = await guard();
  if (!(await checkRateLimitShared(`moment-take:${user.id}`, { max: 30, windowMs: 60 * 60_000 })).ok) return { ok: false, error: "Too many photos in an hour." };
  const parsed = takeForm.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Check the form." };
  const file = fd.get("photo");
  if (!(file instanceof File) || file.size < 1000) return { ok: false, error: "Choose a photo." };
  if (file.size > 5 * 1024 * 1024) return { ok: false, error: "That photo is too big." };
  const db = createAdminClient();
  const { data: school } = await db.from("schools").select("timezone").eq("id", user.schoolId).single();
  const r = await createMoment(db, {
    user: { id: user.id, schoolId: user.schoolId, role: user.role }, classId: parsed.data.class_id, place: parsed.data.place as MomentPlace,
    caption: parsed.data.caption || null, photo: Buffer.from(await file.arrayBuffer()), tz: (school?.timezone as string) ?? "Africa/Lagos",
  });
  if (r.ok) await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "moment.take", entity: "moments", entityId: r.id });
  return r;
}

const tagList = z.array(z.object({ studentId: idSchema, x: z.number().min(0).max(1), y: z.number().min(0).max(1), r: z.number().min(0.02).max(0.5) })).max(60);

/** Saves the tags and shares (or re-shares after fixing tags): each tagged child's copy is made now. */
export async function shareMomentAction(id: string, tags: unknown, caption: string): Promise<{ ok: boolean; error?: string; copies?: number }> {
  const user = await guard();
  const mid = idSchema.safeParse(id);
  const t = tagList.safeParse(tags);
  const cap = z.string().trim().max(140).safeParse(caption);
  if (!mid.success || !t.success || !cap.success) return { ok: false, error: "Check the tags and caption." };
  const db = createAdminClient();
  const u = { id: user.id, schoolId: user.schoolId, role: user.role };
  const saved = await saveTags(db, { user: u, momentId: mid.data, tags: t.data });
  if (!saved.ok) return saved;
  const r = await shareMoment(db, { user: u, momentId: mid.data, caption: cap.data || null });
  if (!r.ok) return r;
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "moment.share", entity: "moments", entityId: mid.data, details: { copies: r.copies } });
  revalidatePath("/moments");
  return { ok: true, copies: r.copies };
}

/** The teacher who took it, or a school admin, deletes a Moment (files and all). */
export async function deleteMomentAction(id: string): Promise<{ ok: boolean; error?: string }> {
  const user = await guard();
  const mid = idSchema.safeParse(id);
  if (!mid.success) return { ok: false, error: "Couldn't find that Moment." };
  const db = createAdminClient();
  const { data: m } = await db.from("moments").select("taken_by").eq("id", mid.data).eq("school_id", user.schoolId).maybeSingle();
  if (!m || (m.taken_by !== user.id && !isAdminRole(user.role))) return { ok: false, error: "Couldn't find that Moment." };
  if (!(await deleteMoment(db, user.schoolId, mid.data))) return { ok: false, error: "Couldn't delete it. Please try again." };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "moment.delete", entity: "moments", entityId: mid.data });
  revalidatePath("/moments");
  return { ok: true };
}

/** A school admin reviews a parent's report: show it again, or delete it. */
export async function reviewReport(reportId: string, decision: "restore" | "delete"): Promise<{ ok: boolean; error?: string }> {
  const user = await guard();
  if (!isAdminRole(user.role)) return { ok: false, error: "Only a school admin can review reports." };
  const rid = idSchema.safeParse(reportId);
  if (!rid.success || (decision !== "restore" && decision !== "delete")) return { ok: false, error: "Invalid choice." };
  const db = createAdminClient();
  const { data: rep } = await db.from("moment_reports").select("id, moment_id").eq("id", rid.data).eq("school_id", user.schoolId).is("reviewed_at", null).maybeSingle();
  if (!rep) return { ok: false, error: "This report has already been reviewed." };
  if (decision === "delete") {
    if (!(await deleteMoment(db, user.schoolId, rep.moment_id as string))) return { ok: false, error: "Couldn't delete it. Please try again." };
  } else {
    await db.from("moment_reports").update({ reviewed_by: user.id, reviewed_at: new Date().toISOString(), decision }).eq("moment_id", rep.moment_id).is("reviewed_at", null);
    await db.from("moments").update({ status: "shared" }).eq("id", rep.moment_id).eq("status", "hidden");
  }
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: `moment.report_${decision}`, entity: "moments", entityId: rep.moment_id as string });
  revalidatePath("/moments");
  return { ok: true };
}
