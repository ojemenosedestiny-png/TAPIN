import type { NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { hashDeviceToken } from "@/lib/devices";
import { checkRateLimit } from "@/lib/rate-limit";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";

export type KioskDevice = {
  id: string;
  name: string;
  /** Set for a tuck-shop till (a device paired to a vendor); null for a gate kiosk. */
  vendorId: string | null;
  /** Set for a class reader (a device paired to a class); null otherwise. */
  classId: string | null;
  /** A class reader for a shared room (lab, library, hall): it takes the class with a lesson running there. */
  sharedRoom: boolean;
  /** Set for a bus reader (a device paired to a bus); null otherwise. */
  busId?: string | null;
  /** The classroom a reader or smart board is in (lesson loop), or null. */
  classroomId: string | null;
  /** A smart board: its secret Realtime channel. Null for every other device. */
  boardChannel: string | null;
  school: { id: string; name: string; logo_url: string | null; timezone: string; resumption_time: string; closing_time: string; handover_enabled?: boolean; staff_pin_required?: boolean; staff_photo?: boolean; staff_alerts?: boolean; staff_from?: string | null; staff_until?: string | null; kind?: string; status?: string };
};

type DeviceRow = { id: string; name: string; revoked_at: string | null; vendor_id: string | null; class_id: string | null; shared_room: boolean | null; student_login?: boolean | null; classroom_id?: string | null; board?: boolean | null; board_channel?: string | null; bus_id?: string | null; schools: unknown };

export type KioskAuth = { ok: true; device: KioskDevice } | { ok: false; status: number; error: string };

function clientIp(req: NextRequest) {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
}

/**
 * Verifies "Authorization: Bearer <device token>". Only the SHA-256 hash is stored, and revoked
 * devices are refused immediately. Also marks the device as seen.
 * Each device does one job: a till (paired to a vendor) only uses the till's API ({ till: true }), a class reader (paired
 * to a class, or a shared room) only the reader's API ({ reader: true }), a student sign-in laptop only the student card
 * sign-in ({ login: true }), a smart board only the board's API ({ board: true }), a bus reader only the bus API
 * ({ bus: true }), and a gate kiosk none of them.
 */
export async function authenticateKiosk(req: NextRequest, opts: { till?: boolean; reader?: boolean; login?: boolean; board?: boolean; bus?: boolean } = {}): Promise<KioskAuth> {
  const header = req.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  if (!/^tapin_dev_[A-Za-z0-9_-]{20,100}$/.test(token)) {
    // Throttle guessing from one address.
    const limit = await checkRateLimitShared(`kiosk-bad:${clientIp(req)}`, { max: 20, windowMs: 60_000 });
    return { ok: false, status: limit.ok ? 401 : 429, error: "This kiosk isn't registered. Enter a device token." };
  }

  const db = createAdminClient();
  const cols = "id, name, revoked_at, vendor_id, class_id, shared_room, schools(id, name, logo_url, timezone, resumption_time, closing_time, handover_enabled, staff_pin_required, staff_photo, staff_alerts, staff_from, staff_until, kind, status)";
  const find = (c: string) => db.from("devices").select(c).eq("token_hash", hashDeviceToken(token)).maybeSingle<DeviceRow>();
  let { data, error } = await find(`${cols}, student_login, classroom_id, board, board_channel, bus_id`);
  // Before the transport update is on the database there are no bus readers.
  if (error && /bus_id/.test(error.message)) ({ data, error } = await find(`${cols}, student_login, classroom_id, board, board_channel`));
  // Before the lesson loop update is on the database there are no boards (nor, before the student sign-in update, laptops).
  if (error && /classroom_id|board/.test(error.message)) ({ data, error } = await find(`${cols}, student_login`));
  if (error && /student_login/.test(error.message)) ({ data, error } = await find(cols));
  if (error) return { ok: false, status: 503, error: "Server unavailable. Taps are being saved." };
  if (!data) {
    const limit = await checkRateLimitShared(`kiosk-bad:${clientIp(req)}`, { max: 20, windowMs: 60_000 });
    return { ok: false, status: limit.ok ? 401 : 429, error: "This device token isn't valid." };
  }
  if (data.revoked_at) return { ok: false, status: 403, error: "This kiosk has been revoked. Ask the school admin." };
  const role = data.vendor_id ? "till" : data.class_id || data.shared_room ? "reader" : data.student_login ? "login" : data.board ? "board" : data.bus_id ? "bus" : "gate";
  const wanted = opts.till ? "till" : opts.reader ? "reader" : opts.login ? "login" : opts.board ? "board" : opts.bus ? "bus" : "gate";
  if (role !== wanted) {
    const what = {
      till: "a tuck-shop till. Open the till screen instead.", reader: "a class reader. Open the class reader screen instead.",
      login: "a student sign-in laptop. Open the school's TapIn address and choose Students.", gate: "a gate kiosk.",
      board: "a classroom board. Open its /board address instead.", bus: "a bus reader. Open the bus reader screen (/bus) instead.",
    }[role];
    return { ok: false, status: 403, error: `This device is ${what}` };
  }

  // A suspended school: student sign-in waits; the gate and class readers keep children safe. (The till decides per
  // sale: sales it saved while offline already happened and still sync, new ones wait. See app/api/pos/sale.)
  const status = (data.schools as { status?: string } | null)?.status;
  if (status === "suspended" && role === "login") return { ok: false, status: 423, error: "TapIn is paused for this school at the moment." };

  const perDevice = checkRateLimit(`kiosk:${data.id}`, { max: 240, windowMs: 60_000 });
  if (!perDevice.ok) return { ok: false, status: 429, error: "Too many taps. Wait a moment." };

  // Fire-and-forget heartbeat.
  void db.from("devices").update({ last_seen: new Date().toISOString() }).eq("id", data.id).then(() => {});

  return { ok: true, device: { id: data.id, name: data.name, vendorId: (data.vendor_id as string | null) ?? null, busId: (data.bus_id as string | null) ?? null, classId: (data.class_id as string | null) ?? null, sharedRoom: data.shared_room === true, classroomId: (data.classroom_id as string | null) ?? null, boardChannel: data.board ? (data.board_channel as string | null) ?? null : null, school: data.schools as unknown as KioskDevice["school"] } };
}
