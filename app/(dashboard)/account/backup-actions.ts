"use server";

import { revalidatePath } from "next/cache";
import { requireArea } from "@/lib/auth/session";
import { writeAudit } from "@/lib/audit";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { createAdminClient } from "@/lib/supabase/admin";
import { makeBackupCodes } from "@/lib/auth/backup-codes";

export type BackupState = { codes?: string[]; error?: string };

/** A new set of 10 backup codes (the old set stops working), shown once. Only with WhatsApp two-step on. */
export async function makeNewBackupCodes(_prev: BackupState, _fd: FormData): Promise<BackupState> {
  const user = await requireArea("account");
  const db = createAdminClient();
  const { data } = await db.from("users").select("whatsapp_two_step").eq("id", user.id).maybeSingle();
  if (!data?.whatsapp_two_step) return { error: "Turn on two-step sign-in by WhatsApp first." };
  if (!(await checkRateLimitShared(`backup-codes:${user.id}`, { max: 5, windowMs: 60 * 60_000 })).ok) return { error: "You've made several sets in the last hour. Wait a little and try again." };
  const codes = await makeBackupCodes(db, user.id);
  if (!codes) return { error: "Couldn't make the codes. Try again." };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "auth.backup_codes", entity: "users", entityId: user.id });
  revalidatePath("/account");
  return { codes };
}
