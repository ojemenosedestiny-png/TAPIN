"use server";

import { revalidatePath } from "next/cache";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { roomSchema, yearsToMonths } from "@/lib/church";
import { fieldErrors, idSchema } from "@/lib/validation";
import type { ActionState } from "@/components/forms/field";

export async function saveRoom(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireSchoolArea("rooms");
  await requireFeature(user.schoolId, "church_checkin");
  const parsed = roomSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const { name, from, to, capacity } = parsed.data;
  const id = fd.get("id") ? idSchema.safeParse(fd.get("id")) : null;
  if (id && !id.success) return { errors: { _form: "Invalid room." } };
  const row = { name, capacity, ...yearsToMonths(from, to) };
  const db = createAdminClient();
  const { data, error } = id
    ? await db.from("rooms").update({ ...row, updated_at: new Date().toISOString() }).eq("id", id.data).eq("school_id", user.schoolId).select("id").maybeSingle()
    : await db.from("rooms").insert({ ...row, school_id: user.schoolId }).select("id").maybeSingle();
  if (error?.code === "23505") return { errors: { name: `There is already a room called ${name}.` } };
  if (error || !data) return { errors: { _form: "Could not save the room. Please try again." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: id ? "room.update" : "room.create", entity: "rooms", entityId: data.id, details: { name, from, to, capacity } });
  revalidatePath("/rooms");
  return { ok: `${name} saved.` };
}

export async function deleteRoom(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireSchoolArea("rooms");
  await requireFeature(user.schoolId, "church_checkin");
  const id = idSchema.safeParse(fd.get("id"));
  if (!id.success) return { errors: { _form: "Invalid room." } };
  const { data, error } = await createAdminClient().from("rooms").delete().eq("id", id.data).eq("school_id", user.schoolId).select("id, name").maybeSingle();
  if (error || !data) return { errors: { _form: "Could not delete the room." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "room.delete", entity: "rooms", entityId: data.id, details: { name: data.name } });
  revalidatePath("/rooms");
  return { ok: `${data.name} deleted.` };
}
