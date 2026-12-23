import { randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { schoolAdminPost, jsonError } from "@/lib/api";
import { deviceSchema } from "@/lib/validation";
import { createAdminClient } from "@/lib/supabase/admin";
import { generateDeviceToken, hashDeviceToken } from "@/lib/devices";
import { writeAudit } from "@/lib/audit";
import { schoolHas } from "@/lib/plans";

/** POST /api/devices — register a gate kiosk, a tuck-shop till (vendor_id), a class reader (class_id), a shared-room reader (shared_room) or a bus reader (bus_id). The token is returned once and only its hash is stored. */
export const POST = schoolAdminPost(deviceSchema, async ({ user, input }) => {
  const db = createAdminClient();
  const vendorId = input.vendor_id ?? null;
  if (vendorId) {
    if (!(await schoolHas(db, user.schoolId, "wallet"))) return jsonError(403, "The wallet isn't part of your package.");
    const { data: v } = await db.from("vendors").select("id").eq("id", vendorId).eq("school_id", user.schoolId).maybeSingle();
    if (!v) return jsonError(400, "Choose one of your shops.");
  }
  const classId = input.class_id ?? null;
  if (classId) {
    if (!(await schoolHas(db, user.schoolId, "class_mode"))) return jsonError(403, "Class readers aren't part of your package.");
    const { data: c } = await db.from("classes").select("id").eq("id", classId).eq("school_id", user.schoolId).maybeSingle();
    if (!c) return jsonError(400, "Choose one of your classes.");
  }
  const sharedRoom = input.shared_room === true;
  if (sharedRoom && !(await schoolHas(db, user.schoolId, "class_mode"))) return jsonError(403, "Class readers aren't part of your package.");
  const studentLogin = input.student_login === true;
  const board = input.board === true;
  const classroomId = input.classroom_id ?? null;
  if (classroomId) {
    if (!(await schoolHas(db, user.schoolId, "lesson_loop"))) return jsonError(403, "Classroom boards aren't part of your package.");
    const { data: r } = await db.from("classrooms").select("id").eq("id", classroomId).eq("school_id", user.schoolId).maybeSingle();
    if (!r) return jsonError(400, "Choose one of your classrooms.");
  }
  const busId = input.bus_id ?? null;
  if (busId) {
    if (!(await schoolHas(db, user.schoolId, "transport"))) return jsonError(403, "Transport isn't part of your package.");
    const { data: b } = await db.from("buses").select("id").eq("id", busId).eq("school_id", user.schoolId).eq("active", true).maybeSingle();
    if (!b) return jsonError(400, "Choose one of your buses.");
  }
  const loop = classroomId ? { classroom_id: classroomId, ...(board ? { board: true, board_channel: randomBytes(24).toString("base64url") } : {}) } : {};
  const token = generateDeviceToken();
  const { data, error } = await db
    .from("devices")
    .insert({ school_id: user.schoolId, name: input.name, token_hash: hashDeviceToken(token), vendor_id: vendorId, class_id: classId, shared_room: sharedRoom, ...(studentLogin ? { student_login: true } : {}), ...(busId ? { bus_id: busId } : {}), ...loop })
    .select("id, name, created_at")
    .single();
  if (error) {
    console.error("device insert", error);
    return jsonError(500, "Could not register the device. Please try again.");
  }
  await writeAudit({
    schoolId: user.schoolId, actorId: user.id, action: "device.create", entity: "devices", entityId: data.id,
    details: { name: data.name, till: !!vendorId, reader: !!classId || sharedRoom, shared_room: sharedRoom, student_login: studentLogin, board, classroom_id: classroomId, bus_id: busId },
  });
  return NextResponse.json({ id: data.id, name: data.name, token, till: !!vendorId, reader: !!classId || sharedRoom, studentLogin, board, classroomId, bus: !!busId }, { headers: { "Cache-Control": "no-store" } });
});
