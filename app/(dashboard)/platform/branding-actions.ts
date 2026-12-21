"use server";

import { revalidatePath } from "next/cache";
import { requireArea } from "@/lib/auth/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { brandingSchema, changedFields } from "@/lib/school-schema";
import { ROOT_DOMAIN } from "@/lib/school-site";
import { fieldErrors, idSchema } from "@/lib/validation";
import type { FormState } from "./actions";

/** A school's web address, colours, motto and contact details. */
export async function saveBranding(_prev: FormState, formData: FormData): Promise<FormState> {
  const actor = await requireArea("platform");
  const id = idSchema.safeParse(formData.get("id"));
  if (!id.success) return { errors: { _form: "Invalid school." } };
  const parsed = brandingSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };

  const db = createAdminClient();
  const { data: before } = await db.from("schools").select("slug, motto, primary_color, accent_color, address, phone, email").eq("id", id.data).maybeSingle();
  const { data: saved, error } = await db.from("schools").update(parsed.data).eq("id", id.data).select("name, slug").maybeSingle();
  if (error?.code === "23505") return { errors: { slug: "Another school already uses this address." } };
  if (error || !saved) return { errors: { _form: "Could not save. Please try again." } };

  const changed = changedFields(before ?? {}, parsed.data, { slug: "web address", primary_color: "main colour", accent_color: "second colour", motto: "motto", address: "address", phone: "phone", email: "email" });
  if (Object.keys(changed).length) await writeAudit({ schoolId: id.data, actorId: actor.id, action: "school.branding", entity: "schools", entityId: id.data, details: changed });
  revalidatePath("/platform", "layout");
  return { ok: saved.slug && saved.slug !== before?.slug ? `Saved. Now add ${saved.slug}.${ROOT_DOMAIN} in Vercel and Cloudflare.` : `${saved.name} saved.` };
}
