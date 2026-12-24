"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { myChildren } from "@/lib/parent-children";
import { idSchema } from "@/lib/validation";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { reportItem } from "@/lib/gallery-server";

/** A parent reports an album photo or video they can see: hidden for everyone until the school reviews it. */
export async function reportGalleryAction(itemId: string, reason: string): Promise<{ ok: boolean; error?: string }> {
  const id = idSchema.safeParse(itemId);
  const text = String(reason ?? "").trim();
  if (!id.success || text.length < 2 || text.length > 300) return { ok: false, error: "Tell us briefly what's wrong." };
  const me = await myChildren();
  if (!me) return { ok: false, error: "Please sign in again." };
  if (!(await checkRateLimitShared(`gallery-report:${me.userId}`, { max: 10, windowMs: 60 * 60_000 })).ok) return { ok: false, error: "Too many reports. Please try later." };
  const ok = await reportItem(createAdminClient(), me.guardianIds, id.data, text);
  if (!ok) return { ok: false, error: "Couldn't find that photo." };
  revalidatePath("/parent/photos", "layout");
  return { ok: true };
}
