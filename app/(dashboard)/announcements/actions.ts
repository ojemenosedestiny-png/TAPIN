"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { fieldErrors } from "@/lib/validation";
import type { ActionState } from "@/components/forms/field";
import { announcementSchema } from "@/lib/parent-portal";
import { postAnnouncement, removeAnnouncement } from "@/lib/messages-server";

async function admin() {
  const user = await requireSchoolArea("announcements");
  await requireFeature(user.schoolId, "parent_portal");
  return { user, me: { id: user.id, role: user.role, schoolId: user.schoolId } };
}

export async function postAnnouncementAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, me } = await admin();
  const audience = fd.get("audience") === "class" ? "class" : "school";
  const parsed = announcementSchema.safeParse({
    title: String(fd.get("title") ?? ""), body: String(fd.get("body") ?? ""), audience,
    classId: audience === "class" ? (String(fd.get("classId") ?? "") || null) : null,
  });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const id = await postAnnouncement(createAdminClient(), me, parsed.data);
  if (!id) return { errors: { _form: "Couldn't post. Please try again." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "announcement.post", entity: "announcements", entityId: id, details: { audience: parsed.data.audience } });
  revalidatePath("/announcements");
  return { ok: "Posted. Parents see it when they open the portal." };
}

export async function removeAnnouncementAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, me } = await admin();
  const id = z.uuid().safeParse(fd.get("id"));
  if (!id.success) return { errors: { _form: "Invalid request." } };
  if (!(await removeAnnouncement(createAdminClient(), me, id.data))) return { errors: { _form: "Couldn't remove it." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "announcement.remove", entity: "announcements", entityId: id.data, details: {} });
  revalidatePath("/announcements");
  return { ok: "Removed." };
}
