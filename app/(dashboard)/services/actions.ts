"use server";

import { revalidatePath } from "next/cache";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { serviceSchema } from "@/lib/church";
import { fieldErrors, idSchema } from "@/lib/validation";
import type { ActionState } from "@/components/forms/field";

async function admin() {
  const user = await requireSchoolArea("services");
  await requireFeature(user.schoolId, "church_checkin");
  return { user, db: createAdminClient() };
}
const refresh = () => { revalidatePath("/services"); revalidatePath("/today"); };

export async function saveService(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await admin();
  const parsed = serviceSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const id = fd.get("id") ? idSchema.safeParse(fd.get("id")) : null;
  if (id && !id.success) return { errors: { _form: "Invalid service." } };
  const row = { ...parsed.data, active: fd.get("active") === "on" };
  const { data, error } = id
    ? await db.from("services").update({ ...row, updated_at: new Date().toISOString() }).eq("id", id.data).eq("school_id", user.schoolId).select("id").maybeSingle()
    : await db.from("services").insert({ ...row, school_id: user.schoolId }).select("id").maybeSingle();
  if (error || !data) return { errors: { _form: "Could not save the service. Please try again." } };
  // Opens it at once if its check-in time has already started (otherwise the 5-minute job does).
  const { error: syncErr } = await db.rpc("sync_service_sessions", { p_school: user.schoolId });
  if (syncErr) console.error("service sync", syncErr.code);
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: id ? "service.update" : "service.create", entity: "services", entityId: data.id, details: row });
  refresh();
  return { ok: `${row.name} saved.` };
}

export async function deleteService(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await admin();
  const id = idSchema.safeParse(fd.get("id"));
  if (!id.success) return { errors: { _form: "Invalid service." } };
  const { data: open } = await db.from("service_sessions").select("id").eq("service_id", id.data).eq("school_id", user.schoolId).eq("status", "open").limit(1);
  if (open?.length) return { errors: { _form: "Check-in is open for this service. Close it first." } };
  const { data, error } = await db.from("services").delete().eq("id", id.data).eq("school_id", user.schoolId).select("id, name").maybeSingle();
  if (error || !data) return { errors: { _form: "Could not delete the service." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "service.delete", entity: "services", entityId: data.id, details: { name: data.name } });
  refresh();
  return { ok: `${data.name} deleted. Past services stay on record.` };
}

export async function openSession(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await admin();
  const id = idSchema.safeParse(fd.get("id"));
  if (!id.success) return { errors: { _form: "Invalid service." } };
  const { data, error } = await db.rpc("open_service_session", { p_school: user.schoolId, p_service: id.data, p_actor: user.id });
  if (data === "ended") return { errors: { _form: "Today's time for this service has already passed. Change its times first." } };
  if (error || data !== "opened") return { errors: { _form: "Could not open check-in." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "service.open", entity: "services", entityId: id.data });
  refresh();
  return { ok: "Check-in is open." };
}

export async function closeSession(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await admin();
  const id = idSchema.safeParse(fd.get("id"));
  if (!id.success) return { errors: { _form: "Invalid service." } };
  const { data, error } = await db.from("service_sessions").update({ status: "closed", closed_at: new Date().toISOString(), closed_by: user.id })
    .eq("id", id.data).eq("school_id", user.schoolId).eq("status", "open").select("id, name").maybeSingle();
  if (error || !data) return { errors: { _form: "That service is already closed." } };
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "service.close", entity: "service_sessions", entityId: data.id, details: { name: data.name } });
  refresh();
  return { ok: `${data.name} is closed.` };
}
