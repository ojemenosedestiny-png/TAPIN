"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { processOutbox } from "@/lib/alerts";
import { requireSchoolArea } from "@/lib/auth/session";
import { runAfter } from "@/lib/background";
import { CALL_REASONS } from "@/lib/church-room";
import { callParent, hallReady, roomsFor } from "@/lib/church-room-server";
import { schoolHas } from "@/lib/plans";
import { createAdminClient } from "@/lib/supabase/admin";
import { idSchema } from "@/lib/validation";
import type { ActionState } from "@/components/forms/field";

const GONE = "This child has been collected or moved to another room.";

/** Who is asking, and the rooms they may act in. The database checks the child is in one of them. */
async function leader() {
  const user = await requireSchoolArea("room");
  const db = createAdminClient();
  if (!(await schoolHas(db, user.schoolId, "church_checkin"))) return null;
  return { user, db, only: (await roomsFor(db, user)).only };
}
const OFF: ActionState = { errors: { _form: "Children's check-in isn't switched on for your church." } };

export async function callParentNow(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await leader();
  if (!ctx) return OFF;
  const { user, db, only } = ctx;
  if (!(await schoolHas(db, user.schoolId, "call_parent"))) return { errors: { _form: "Calling a parent isn't part of your package." } };
  const p = z.object({ checkin: idSchema, reason: z.enum(CALL_REASONS) }).safeParse(Object.fromEntries(fd));
  if (!p.success) return { errors: { _form: "Choose why you are calling." } };
  const hall = fd.get("hall") === "on" && (await hallReady(db, user.schoolId));
  const result = await callParent(db, user.schoolId, user.id, only, p.data.checkin, p.data.reason, hall);
  if (result === "ok") runAfter("parent call", () => processOutbox(db, { limit: 20, schoolId: user.schoolId }));
  revalidatePath("/room");
  if (result === "gone") return { errors: { _form: GONE } };
  return result === "wait" ? { errors: { _form: "The parents were called less than 2 minutes ago." } } : { ok: hall ? "Calling the parents on WhatsApp and the hall screen." : "Calling the parents on WhatsApp." };
}

export async function moveChild(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await leader();
  if (!ctx) return OFF;
  const { user, db, only } = ctx;
  const p = z.object({ checkin: idSchema, room: idSchema }).safeParse(Object.fromEntries(fd));
  if (!p.success) return { errors: { _form: "Choose a room." } };
  const { data, error } = await db.rpc("church_move_child", { p_school: user.schoolId, p_checkin: p.data.checkin, p_room: p.data.room, p_user: user.id, p_rooms: only });
  if (error) return { errors: { _form: "Could not move the child. Please try again." } };
  revalidatePath("/room");
  return data === "ok" ? { ok: "Moved for this service." } : { errors: { _form: GONE } };
}

export async function parentArrived(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const ctx = await leader();
  if (!ctx) return OFF;
  const { user, db, only } = ctx;
  const id = idSchema.safeParse(fd.get("call"));
  if (!id.success) return { errors: { _form: "Invalid call." } };
  const { data, error } = await db.rpc("church_parent_arrived", { p_school: user.schoolId, p_call: id.data, p_user: user.id, p_rooms: only });
  revalidatePath("/room");
  return error || data !== "ok" ? { errors: { _form: "Could not save. Please try again." } } : { ok: "Marked as here." };
}
