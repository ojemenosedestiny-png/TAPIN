"use server";

import { revalidatePath } from "next/cache";
import { requireSchoolArea } from "@/lib/auth/session";
import { writeAudit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import type { ActionState } from "@/components/forms/field";

/** Send each new parent their sign-in link by WhatsApp as soon as they're added. Off until the school turns it on. */
export async function saveParentLinksAuto(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireSchoolArea("settings");
  if (user.role !== "director" && user.role !== "school_admin" && user.role !== "super_admin") return { errors: { _form: "Only the director or a school admin can change this." } };
  const on = fd.get("parent_links_auto") === "on";
  const { error } = await createAdminClient().from("schools").update({ parent_links_auto: on }).eq("id", user.schoolId);
  if (error) {
    console.error("parent links auto", error.code);
    return { errors: { _form: "Could not save. Please try again." } };
  }
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "school.parent_links_auto", entity: "schools", entityId: user.schoolId, details: { on } });
  revalidatePath("/settings");
  return { ok: on ? "On. New parents get their link by WhatsApp when they're added." : "Off. Send parent links from each student's page." };
}
