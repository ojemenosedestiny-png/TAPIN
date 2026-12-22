/**
 * A teacher at the classroom board (server only): starting their timetabled lesson, or ending it, with their staff PIN
 * (the same PIN as at the gate; five wrong tries lock it for 15 minutes and tell the admin).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { KioskDevice } from "@/lib/kiosk-auth";
import { localDate, localTime } from "@/lib/time";
import { staffPinLocked, validStaffPin } from "@/lib/staff-security";
import { tryStaffPin } from "@/lib/staff-security-server";
import { endReaderLesson, startReaderLesson } from "@/lib/class-reader-server";
import { slotsOn } from "@/lib/lesson-loop-server";
import { slotForTap, type Slot } from "@/lib/lesson-loop";
import type { Coverage } from "@/lib/scheme";

type Db = SupabaseClient;
type Result = { ok: true } | { ok: false; error: string; status?: number };

async function checkPin(db: Db, device: KioskDevice, staffId: string, pin: string): Promise<Result> {
  if (!validStaffPin(pin)) return { ok: false, error: "Enter your 4 to 6 digit staff PIN." };
  const [{ data: staff }, { data: row }] = await Promise.all([
    db.from("staff").select("name, status").eq("id", staffId).eq("school_id", device.school.id).maybeSingle(),
    db.from("staff_pins").select("pin_hash, failures, locked_until").eq("staff_id", staffId).maybeSingle(),
  ]);
  if (!staff || staff.status !== "active") return { ok: false, error: "That teacher isn't active at this school." };
  if (!row) return { ok: false, error: "You don't have a staff PIN yet. Ask the school admin to set one, or tap your card on the class reader." };
  const now = new Date();
  if (staffPinLocked(row.locked_until as string | null, now)) return { ok: false, error: "Too many wrong PINs. Try again in 15 minutes.", status: 423 };
  const r = await tryStaffPin(db, device, row as { pin_hash: string; failures: number; locked_until: string | null }, { staffId, name: staff.name as string, pin, alert: true }, now);
  return r.ok ? { ok: true } : { ok: false, error: r.error, status: r.locked ? 423 : 400 };
}

const asRoomDevice = (device: KioskDevice, classId: string) => ({ id: device.id, classId, sharedRoom: false, school: device.school, classroomId: device.classroomId });

/** The teacher's lesson timetabled in this room now (10 minutes before it starts until it ends). */
async function slotHere(db: Db, device: KioskDevice, staffId: string, now: Date): Promise<Slot | null> {
  const school = device.school;
  const slots = await slotsOn(db, school.id, localDate(now, school.timezone));
  const { data: room } = await db.from("classrooms").select("class_id").eq("id", device.classroomId!).maybeSingle();
  return slotForTap(slots, { staffId, localTime: localTime(now, school.timezone), classId: null, classroomId: device.classroomId, homeClassId: (room?.class_id as string | null) ?? null });
}

export async function boardStart(db: Db, device: KioskDevice, o: { staffId: string; pin: string }): Promise<Result> {
  const now = new Date();
  const slot = await slotHere(db, device, o.staffId, now);
  if (!slot?.subject_id) return { ok: false, error: "You don't have a lesson in this room now. Tap your card on the class reader to start any other lesson." };
  const pin = await checkPin(db, device, o.staffId, o.pin);
  if (!pin.ok) return pin;
  const r = await startReaderLesson(db, asRoomDevice(device, slot.class_id), o.staffId, slot.subject_id, slot.class_id, { slot });
  return r.ok ? { ok: true } : { ok: false, error: r.error };
}

export async function boardEnd(db: Db, device: KioskDevice, o: { pin: string; coverage: Coverage; coverageNote: string | null }): Promise<Result> {
  const { data: state } = await db.from("board_state").select("lesson_id").eq("classroom_id", device.classroomId!).maybeSingle();
  const { data: lesson } = state?.lesson_id
    ? await db.from("lessons").select("id, staff_id, class_id, start_device_id").eq("id", state.lesson_id).eq("status", "open").maybeSingle()
    : { data: null };
  if (!lesson) return { ok: false, error: "No lesson is running on this board." };
  const pin = await checkPin(db, device, lesson.staff_id as string, o.pin);
  if (!pin.ok) return pin;
  // The lesson is closed from where it was started (its class's reader, a shared room, or this board).
  const { data: startDev } = await db.from("devices").select("shared_room").eq("id", lesson.start_device_id).maybeSingle();
  const shared = startDev?.shared_room === true;
  const from = { id: shared ? (lesson.start_device_id as string) : device.id, classId: lesson.class_id as string, sharedRoom: shared, school: device.school, classroomId: device.classroomId };
  const ended = await endReaderLesson(db, from, lesson.staff_id as string, null, { coverage: o.coverage, coverageNote: o.coverageNote });
  return ended ? { ok: true } : { ok: false, error: "Couldn't end the lesson. Please try again." };
}
