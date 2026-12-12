import { NextResponse } from "next/server";
import { schoolAdminPost, jsonError } from "@/lib/api";
import { deviceSchema } from "@/lib/validation";
import { createAdminClient } from "@/lib/supabase/admin";
import { generateDeviceToken, hashDeviceToken } from "@/lib/devices";
import { writeAudit } from "@/lib/audit";
import { schoolHas } from "@/lib/plans";

/** POST /api/devices — register a gate kiosk, or a tuck-shop till when vendor_id is given. The token is returned once and only its hash is stored. */
export const POST = schoolAdminPost(deviceSchema, async ({ user, input }) => {
  const db = createAdminClient();
  const vendorId = input.vendor_id ?? null;
  if (vendorId) {
    if (!(await schoolHas(db, user.schoolId, "wallet"))) return jsonError(403, "The wallet isn't part of your package.");
    const { data: v } = await db.from("vendors").select("id").eq("id", vendorId).eq("school_id", user.schoolId).maybeSingle();
    if (!v) return jsonError(400, "Choose one of your shops.");
  }
  const token = generateDeviceToken();
  const { data, error } = await db
    .from("devices")
    .insert({ school_id: user.schoolId, name: input.name, token_hash: hashDeviceToken(token), vendor_id: vendorId })
    .select("id, name, created_at")
    .single();
  if (error) {
    console.error("device insert", error);
    return jsonError(500, "Could not register the device. Please try again.");
  }
  await writeAudit({
    schoolId: user.schoolId, actorId: user.id, action: "device.create", entity: "devices", entityId: data.id,
    details: { name: data.name, till: !!vendorId },
  });
  return NextResponse.json({ id: data.id, name: data.name, token, till: !!vendorId }, { headers: { "Cache-Control": "no-store" } });
});
