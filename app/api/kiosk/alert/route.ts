import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { authenticateKiosk } from "@/lib/kiosk-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { friendlyTime } from "@/lib/time";

const query = z.object({ tap: z.coerce.number().int().positive() });

export type AlertStatus =
  | { status: "sent"; at: string; channel: "whatsapp" | "sms" }
  | { status: "pending" }
  | { status: "failed" }
  | { status: "none" };

/**
 * GET /api/kiosk/alert?tap=<tap_id> — has the parent's alert for this tap gone out yet? The kiosk asks for a few
 * seconds after a sign-in or sign-out, so its footer says "Parent notified at …" only once it really was.
 * Only taps from this kiosk's own school; the answer holds no phone numbers or message text.
 */
export async function GET(req: NextRequest) {
  const auth = await authenticateKiosk(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const { device } = auth;
  const parsed = query.safeParse({ tap: req.nextUrl.searchParams.get("tap") });
  if (!parsed.success) return NextResponse.json({ error: "Invalid tap." }, { status: 400 });

  const db = createAdminClient();
  const { data: tap } = await db.from("tap_events").select("holder_id, holder_type, tapped_at")
    .eq("id", parsed.data.tap).eq("school_id", device.school.id).maybeSingle();
  if (!tap || tap.holder_type !== "student") return json({ status: "none" });

  // The alerts queued for this tap: same child, made from a few seconds before to a minute after the tap.
  const at = new Date(tap.tapped_at as string).getTime();
  const { data: rows } = await db.from("sms_logs").select("status, channel, sent_at")
    .eq("school_id", device.school.id).eq("student_id", tap.holder_id)
    .in("type", ["arrival", "late", "departure", "early", "pickup", "bus"])
    .gte("created_at", new Date(at - 10_000).toISOString()).lte("created_at", new Date(at + 60_000).toISOString())
    .limit(10);
  const list = rows ?? [];
  const sent = list.find((r) => r.status === "sent" && r.sent_at);
  if (sent) return json({ status: "sent", at: friendlyTime(sent.sent_at as string, device.school.timezone), channel: sent.channel === "sms" ? "sms" : "whatsapp" });
  if (list.some((r) => r.status === "queued" || r.status === "sending")) return json({ status: "pending" });
  if (list.length) return json({ status: "failed" });
  return json({ status: "none" });
}

const json = (body: AlertStatus) => NextResponse.json(body, { headers: { "Cache-Control": "no-store" } });
