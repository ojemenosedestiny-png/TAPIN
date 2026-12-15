"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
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
  const leaders = z.array(idSchema).max(50).safeParse(fd.getAll("leader"));
  if (!leaders.success) return { errors: { _form: "Choose the leaders from the list." } };
  const db = createAdminClient();
  const { data, error } = id
    ? await db.from("rooms").update({ ...row, updated_at: new Date().toISOString() }).eq("id", id.data).eq("school_id", user.schoolId).select("id").maybeSingle()
    : await db.from("rooms").insert({ ...row, school_id: user.schoolId }).select("id").maybeSingle();
  if (error?.code === "23505") return { errors: { name: `There is already a room called ${name}.` } };
  if (error || !data) return { errors: { _form: "Could not save the room. Please try again." } };
  // Who leads it: taken off first, so someone removed never keeps the room because the second step failed.
  const off = db.from("room_leaders").delete().eq("school_id", user.schoolId).eq("room_id", data.id);
  const { error: e1 } = await (leaders.data.length ? off.not("user_id", "in", `(${leaders.data.join(",")})`) : off);
  const { error: e2 } = leaders.data.length
    ? await db.from("room_leaders").upsert(leaders.data.map((u) => ({ school_id: user.schoolId, room_id: data.id, user_id: u })), { onConflict: "room_id,user_id", ignoreDuplicates: true })
    : { error: null };
  if (e1 || e2) return { errors: { _form: "The room was saved, but not its leaders. Please try again." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: id ? "room.update" : "room.create", entity: "rooms", entityId: data.id, details: { name, from, to, capacity, leaders: leaders.data.length } });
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
