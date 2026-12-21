"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireArea } from "@/lib/auth/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { normaliseNgPhone } from "@/lib/phone";
import { isColour } from "@/lib/brand";
import { ROOT_DOMAIN, isSlug } from "@/lib/school-site";
import { emailSchema, fieldErrors, idSchema } from "@/lib/validation";
import type { FormState } from "./actions";

const text = (max: number) => z.string().trim().max(max, `At most ${max} characters.`).default("").transform((v) => v || null);
const colour = z.string().trim().toLowerCase().default("").refine((v) => v === "" || isColour(v), "Use a colour code such as #0f766e.").transform((v) => v || null);
const brandingSchema = z.object({
  slug: z.string().trim().toLowerCase().default("").refine((v) => v === "" || isSlug(v), "3 to 32 small letters, numbers or dashes. Some words, such as www and login, are TapIn's own.").transform((v) => v || null),
  motto: text(120),
  primary_color: colour,
  accent_color: colour,
  address: text(200),
  phone: z.string().trim().default("").refine((v) => v === "" || normaliseNgPhone(v) !== null, "Enter a Nigerian number, e.g. 0803 123 4567.").transform((v) => normaliseNgPhone(v)),
  email: z.union([z.literal("").transform(() => null), emailSchema]).default(null),
});

/** A school's web address, colours, motto and contact details. */
export async function saveBranding(_prev: FormState, formData: FormData): Promise<FormState> {
  const actor = await requireArea("platform");
  const id = idSchema.safeParse(formData.get("id"));
  if (!id.success) return { errors: { _form: "Invalid school." } };
  const parsed = brandingSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };

  const db = createAdminClient();
  const { data: before } = await db.from("schools").select("slug").eq("id", id.data).maybeSingle();
  const { data: saved, error } = await db.from("schools").update(parsed.data).eq("id", id.data).select("name, slug").maybeSingle();
  if (error?.code === "23505") return { errors: { slug: "Another school already uses this address." } };
  if (error || !saved) return { errors: { _form: "Could not save. Please try again." } };

  await writeAudit({
    schoolId: id.data, actorId: actor.id, action: "school.branding", entity: "schools", entityId: id.data,
    details: { slug: saved.slug, previous_slug: before?.slug ?? null, primary_color: parsed.data.primary_color, accent_color: parsed.data.accent_color, motto: parsed.data.motto },
  });
  revalidatePath("/platform");
  return { ok: saved.slug && saved.slug !== before?.slug ? `Saved. Now add ${saved.slug}.${ROOT_DOMAIN} in Vercel and Cloudflare.` : `${saved.name} saved.` };
}
