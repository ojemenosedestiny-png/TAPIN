"use server";

import { revalidatePath } from "next/cache";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { writeAudit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { fieldErrors, idSchema } from "@/lib/validation";
import { acceptSchema, declineSchema, scheduleSchema, settingsSchema } from "@/lib/admissions";
import { acceptApplication, declineApplication, saveAdmissionSettings, scheduleTest, waiveFee } from "@/lib/admissions-server";
import type { ActionState } from "@/components/forms/field";

const fail = (msg: string): ActionState => ({ errors: { _form: msg } });

async function ctx() {
  const user = await requireSchoolArea("admissions");
  await requireFeature(user.schoolId, "admissions");
  return { user, db: createAdminClient() };
}
function done(msg: string, id?: string | null): ActionState {
  revalidatePath("/admissions");
  revalidatePath("/admissions/settings");
  if (id) revalidatePath(`/admissions/${id}`);
  return { ok: msg };
}
const str = (fd: FormData, k: string) => String(fd.get(k) ?? "");
const optId = (fd: FormData, k: string) => { const v = idSchema.safeParse(fd.get(k)); return v.success ? v.data : null; };
const audit = (schoolId: string, actorId: string, action: string, entityId: string | null, details: Record<string, unknown> = {}) =>
  writeAudit({ schoolId, actorId, action, entity: action === "admissions.settings" ? "admission_settings" : "admission_applications", entityId, details });

export async function saveSettingsAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await ctx();
  const parsed = settingsSchema.safeParse({
    open: fd.get("open") === "on", form_fee: str(fd, "form_fee"), intro: str(fd, "intro"),
    class_ids: fd.getAll("class_ids").map(String), documents: str(fd, "documents").split("\n").map((d) => d.trim()).filter(Boolean),
    number_prefix: str(fd, "number_prefix"), next_number: str(fd, "next_number"),
  });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const r = await saveAdmissionSettings(db, user.schoolId, user.id, parsed.data);
  if (!r.ok) return fail(r.error);
  await audit(user.schoolId, user.id, "admissions.settings", null, { open: parsed.data.open, form_fee_kobo: parsed.data.form_fee, classes: parsed.data.class_ids.length });
  return done("Admission settings saved.");
}

export async function waiveAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await ctx();
  const id = optId(fd, "id");
  if (!id) return fail("Application not found.");
  const r = await waiveFee(db, user.schoolId, id, user.id);
  if (!r.ok) return fail(r.error);
  await audit(user.schoolId, user.id, "admissions.waive", id);
  return done("Form fee waived. The application is now with the office.", id);
}

export async function scheduleAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await ctx();
  const id = optId(fd, "id");
  if (!id) return fail("Application not found.");
  const parsed = scheduleSchema.safeParse({ kind: str(fd, "kind"), date: str(fd, "date"), time: str(fd, "time"), place: str(fd, "place"), note: str(fd, "note") });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const r = await scheduleTest(db, user.schoolId, id, parsed.data);
  if (!r.ok) return fail(r.error);
  await audit(user.schoolId, user.id, "admissions.schedule", id, { kind: parsed.data.kind, date: parsed.data.date, time: parsed.data.time });
  return done("Booked. The parent has been sent the date on WhatsApp.", id);
}

export async function acceptAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await ctx();
  const id = optId(fd, "id");
  if (!id) return fail("Application not found.");
  const parsed = acceptSchema.safeParse({ class_id: str(fd, "class_id"), admission_no: str(fd, "admission_no"), term_id: str(fd, "term_id"), note: str(fd, "note") });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const r = await acceptApplication(db, { schoolId: user.schoolId, id, actor: user.id, classId: parsed.data.class_id, admissionNo: parsed.data.admission_no, termId: parsed.data.term_id, note: parsed.data.note });
  if (!r.ok) return fail(r.error);
  await audit(user.schoolId, user.id, "admissions.accept", id, { student_id: r.studentId, admission_no: r.admissionNo, bill_id: r.billId });
  revalidatePath("/students");
  revalidatePath("/fees");
  return done(`Accepted. Admission number ${r.admissionNo}; the parent has the offer on WhatsApp.`, id);
}

export async function declineAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await ctx();
  const id = optId(fd, "id");
  if (!id) return fail("Application not found.");
  const parsed = declineSchema.safeParse({ note: str(fd, "note") });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const r = await declineApplication(db, user.schoolId, id, user.id, parsed.data.note);
  if (!r.ok) return fail(r.error);
  await audit(user.schoolId, user.id, "admissions.decline", id);
  return done("Declined. The parent has been told politely on WhatsApp.", id);
}
