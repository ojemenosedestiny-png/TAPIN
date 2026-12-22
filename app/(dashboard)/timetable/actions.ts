"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSchoolArea, type SchoolUser } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { fieldErrors } from "@/lib/validation";
import type { ActionState } from "@/components/forms/field";
import { addDays, isoDay } from "@/lib/lesson-loop";

const uuid = z.uuid();
const monday = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => isoDay(d) === 1, "Pick a Monday.");
const FAIL = { errors: { _form: "Could not save. Please try again." } };
type Db = ReturnType<typeof createAdminClient>;

async function requireTimetable(): Promise<SchoolUser> {
  const user = await requireSchoolArea("timetable");
  await requireFeature(user.schoolId, "lesson_loop");
  return user;
}
const audit = (user: SchoolUser, action: string, entity: string, entityId: string | null, details: Record<string, unknown> = {}) =>
  writeAudit({ schoolId: user.schoolId, actorId: user.id, action, entity, entityId, details });

// ------------------------------------------------------------------ periods

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 08:40.");
const periodSchema = z.object({
  id: uuid.optional(),
  day: z.coerce.number().int().min(1).max(7),
  name: z.string().trim().min(1, "Give it a name, e.g. Period 1.").max(30),
  starts_at: time, ends_at: time,
  kind: z.enum(["lesson", "break"]).default("lesson"),
}).refine((v) => v.ends_at > v.starts_at, { message: "It must end after it starts.", path: ["ends_at"] });

export async function savePeriod(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireTimetable();
  const parsed = periodSchema.safeParse({ id: fd.get("id") || undefined, day: fd.get("day"), name: fd.get("name"), starts_at: fd.get("starts_at"), ends_at: fd.get("ends_at"), kind: fd.get("kind") || "lesson" });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const { id, ...row } = parsed.data;
  const db = createAdminClient();
  const { data: clash } = await db.from("periods").select("id, name, starts_at, ends_at").eq("school_id", user.schoolId).eq("day", row.day);
  const overlap = (clash ?? []).find((p) => p.id !== id && row.starts_at < (p.ends_at as string).slice(0, 5) && (p.starts_at as string).slice(0, 5) < row.ends_at);
  if (overlap) return { errors: { starts_at: `It overlaps ${overlap.name}.` } };
  const q = id
    ? db.from("periods").update(row).eq("id", id).eq("school_id", user.schoolId).select("id").single()
    : db.from("periods").insert({ ...row, school_id: user.schoolId }).select("id").single();
  const { data, error } = await q;
  if (error || !data) return error?.code === "23514" ? { errors: { _form: "A break can't have lessons on the timetable. Clear them first." } } : FAIL;
  await audit(user, id ? "period.update" : "period.create", "periods", data.id as string, { day: row.day, name: row.name });
  revalidatePath("/timetable");
  return { ok: id ? "Period saved." : "Period added." };
}

export async function deletePeriod(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireTimetable();
  const id = String(fd.get("id") ?? "");
  if (!uuid.safeParse(id).success) return FAIL;
  const db = createAdminClient();
  const { data, error } = await db.from("periods").delete().eq("id", id).eq("school_id", user.schoolId).select("name");
  if (error || !data?.length) return FAIL;
  await audit(user, "period.delete", "periods", id, { name: data[0]!.name });
  revalidatePath("/timetable");
  return { ok: "Period deleted, with its lessons on the timetable." };
}

/** Monday's periods, copied to every weekday that has none yet. */
export async function copyMondayPeriods(): Promise<ActionState> {
  const user = await requireTimetable();
  const db = createAdminClient();
  const { data: all } = await db.from("periods").select("day, name, starts_at, ends_at, kind").eq("school_id", user.schoolId);
  const mon = (all ?? []).filter((p) => p.day === 1);
  if (!mon.length) return { errors: { _form: "Add Monday's periods first." } };
  const empty = [2, 3, 4, 5].filter((d) => !(all ?? []).some((p) => p.day === d));
  if (!empty.length) return { errors: { _form: "Tuesday to Friday already have periods." } };
  const { error } = await db.from("periods").insert(empty.flatMap((day) => mon.map((p) => ({ ...p, day, school_id: user.schoolId }))));
  if (error) return FAIL;
  await audit(user, "period.copy", "periods", null, { days: empty });
  revalidatePath("/timetable");
  return { ok: `Copied to ${empty.length} day${empty.length === 1 ? "" : "s"}.` };
}

// ------------------------------------------------------------------ the week's timetable

type SlotRow = { period_id: string; subject_id: string | null; staff_id: string | null; classroom_id: string | null };

/** The class's rows in force for a week: its own, or its latest earlier week's. */
async function effectiveRows(db: Db, schoolId: string, classId: string, week: string): Promise<{ week: string | null; rows: SlotRow[] }> {
  const { data: latest } = await db.from("timetable_slots").select("week_start").eq("school_id", schoolId).eq("class_id", classId)
    .lte("week_start", week).order("week_start", { ascending: false }).limit(1).maybeSingle();
  if (!latest) return { week: null, rows: [] };
  const { data } = await db.from("timetable_slots").select("period_id, subject_id, staff_id, classroom_id").eq("class_id", classId).eq("week_start", latest.week_start);
  return { week: latest.week_start as string, rows: (data ?? []) as SlotRow[] };
}

/** Gives a class its own rows for the week (a copy of the ones in force) before one is changed. */
async function ownWeek(db: Db, user: SchoolUser, classId: string, week: string): Promise<boolean> {
  const eff = await effectiveRows(db, user.schoolId, classId, week);
  if (eff.week === week || !eff.rows.length) return true;
  const { error } = await db.from("timetable_slots").insert(eff.rows.map((r) => ({ ...r, school_id: user.schoolId, class_id: classId, week_start: week, created_by: user.id })));
  return !error || error.code === "23505";
}

const slotSchema = z.object({
  week: monday, class_id: uuid, period_id: uuid,
  /** "" clears the cell; "free" marks a free period; otherwise a subject. */
  subject: z.union([z.literal(""), z.literal("free"), uuid]),
  staff_id: uuid.nullable(), classroom_id: uuid.nullable(),
});

export async function saveSlot(input: z.input<typeof slotSchema>): Promise<ActionState> {
  const user = await requireTimetable();
  const parsed = slotSchema.safeParse(input);
  if (!parsed.success) return FAIL;
  const v = parsed.data;
  const db = createAdminClient();
  const [{ data: cls }, { data: period }] = await Promise.all([
    db.from("classes").select("id").eq("id", v.class_id).eq("school_id", user.schoolId).maybeSingle(),
    db.from("periods").select("id, kind").eq("id", v.period_id).eq("school_id", user.schoolId).maybeSingle(),
  ]);
  if (!cls || !period || period.kind !== "lesson") return FAIL;
  if (!(await ownWeek(db, user, v.class_id, v.week))) return FAIL;
  const where = () => db.from("timetable_slots").delete().eq("class_id", v.class_id).eq("week_start", v.week).eq("period_id", v.period_id);
  if (v.subject === "") {
    const { error } = await where();
    if (error) return FAIL;
  } else {
    const subjectId = v.subject === "free" ? null : v.subject;
    let staffId = subjectId ? v.staff_id : null;
    if (subjectId && !staffId) {
      // No teacher chosen: the one who teaches this subject to this class, when there's one.
      const { data: t } = await db.from("teacher_assignments").select("staff_id").eq("class_id", v.class_id).eq("subject_id", subjectId).limit(1).maybeSingle();
      staffId = (t?.staff_id as string | undefined) ?? null;
    }
    const { error } = await db.from("timetable_slots").upsert(
      { school_id: user.schoolId, week_start: v.week, period_id: v.period_id, class_id: v.class_id, subject_id: subjectId, staff_id: staffId, classroom_id: v.classroom_id, created_by: user.id },
      { onConflict: "class_id,week_start,period_id" },
    );
    if (error) {
      console.error("timetable slot", error.code);
      return error.code === "23503" || error.code === "P0001" ? { errors: { _form: "Choose from this school's subjects, teachers and rooms." } } : FAIL;
    }
  }
  await audit(user, "timetable.update", "timetable_slots", null, { class_id: v.class_id, week: v.week });
  revalidatePath("/timetable");
  return { ok: "Saved." };
}

/** Every class's timetable in force last week becomes this week's own (classes that already have their own keep it). */
export async function copyLastWeek(week: string): Promise<ActionState> {
  const user = await requireTimetable();
  if (!monday.safeParse(week).success) return FAIL;
  const db = createAdminClient();
  const prev = addDays(week, -7);
  const { data: classes } = await db.from("classes").select("id").eq("school_id", user.schoolId);
  let copied = 0;
  for (const c of classes ?? []) {
    const { data: mine } = await db.from("timetable_slots").select("id").eq("class_id", c.id).eq("week_start", week).limit(1);
    if (mine?.length) continue;
    const eff = await effectiveRows(db, user.schoolId, c.id as string, prev);
    if (!eff.rows.length) continue;
    const { error } = await db.from("timetable_slots").insert(eff.rows.map((r) => ({ ...r, school_id: user.schoolId, class_id: c.id, week_start: week, created_by: user.id })));
    if (!error) copied++;
  }
  if (!copied) return { errors: { _form: "Nothing to copy: every class already has this week, or last week was empty." } };
  await audit(user, "timetable.copy", "timetable_slots", null, { week, classes: copied });
  revalidatePath("/timetable");
  return { ok: `Copied last week for ${copied} class${copied === 1 ? "" : "es"}.` };
}

// ------------------------------------------------------------------ classrooms (shown on the Devices page)

const roomSchema = z.object({
  id: uuid.optional(),
  name: z.string().trim().min(1, "Give the room a name, e.g. JSS 1A room.").max(40),
  class_id: uuid.nullable(),
});

export async function saveClassroom(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireTimetable();
  const parsed = roomSchema.safeParse({ id: fd.get("id") || undefined, name: fd.get("name"), class_id: fd.get("class_id") || null });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const { id, ...row } = parsed.data;
  const db = createAdminClient();
  const q = id
    ? db.from("classrooms").update(row).eq("id", id).eq("school_id", user.schoolId).select("id").single()
    : db.from("classrooms").insert({ ...row, school_id: user.schoolId }).select("id").single();
  const { data, error } = await q;
  if (error || !data) return error?.code === "23505" ? { errors: { name: "There's already a room with that name." } } : FAIL;
  await audit(user, id ? "classroom.update" : "classroom.create", "classrooms", data.id as string, { name: row.name });
  revalidatePath("/devices");
  revalidatePath("/timetable");
  return { ok: id ? "Room saved." : "Room added." };
}

export async function deleteClassroom(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const user = await requireTimetable();
  const id = String(fd.get("id") ?? "");
  if (!uuid.safeParse(id).success) return FAIL;
  const db = createAdminClient();
  const { data: boards } = await db.from("devices").select("revoked_at").eq("classroom_id", id).eq("board", true).limit(1);
  if (boards?.length) {
    return { errors: { _form: boards[0]!.revoked_at ? "A board was registered in this room, so it stays on record. Rename it instead." : "Revoke this room's board on the Devices page first." } };
  }
  const { data, error } = await db.from("classrooms").delete().eq("id", id).eq("school_id", user.schoolId).select("name");
  if (error || !data?.length) return FAIL;
  await audit(user, "classroom.delete", "classrooms", id, { name: data[0]!.name });
  revalidatePath("/devices");
  revalidatePath("/timetable");
  return { ok: "Room deleted." };
}
