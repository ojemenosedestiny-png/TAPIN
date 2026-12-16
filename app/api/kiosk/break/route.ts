import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { runAfter } from "@/lib/background";
import { authenticateKiosk } from "@/lib/kiosk-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { schoolHas } from "@/lib/plans";
import { BREAK_REASONS } from "@/lib/staff-breaks";
import { goHome, stepOut } from "@/lib/staff-breaks-server";
import { staffFromMenuTap } from "@/lib/staff-menu-server";
import { staffTapNotice } from "@/lib/staff-security-server";
import type { TapResponse } from "@/app/api/tap/route";

const bodySchema = z.discriminatedUnion("choice", [
  z.object({ choice: z.literal("home"), tap_id: z.number().int().positive() }),
  z.object({ choice: z.literal("out"), tap_id: z.number().int().positive(), reason: z.enum(BREAK_REASONS) }),
]);

const json = (body: TapResponse | { error: string }, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** POST /api/kiosk/break — an office worker's choice after a menu tap: going home, or stepping out and why. */
export async function POST(req: NextRequest) {
  const auth = await authenticateKiosk(req);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  const { device } = auth;

  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "Invalid choice." }, 400);
  const input = parsed.data;

  const db = createAdminClient();
  const now = new Date();
  const [tap, on] = await Promise.all([staffFromMenuTap(db, device, input.tap_id, now), schoolHas(db, device.school.id, "staff_breaks")]);
  // 409, not 403: a 403 tells the kiosk it has been revoked.
  if (!on || device.school.kind !== "organisation") return json({ error: "Stepping out is switched off." }, 409);
  if (!tap.ok) return json({ error: tap.error }, tap.status === 403 ? 409 : tap.status);

  const who = { staffId: tap.staffId, tapId: tap.tapId, now };
  const r = input.choice === "home" ? await goHome(db, device, who) : await stepOut(db, device, { ...who, reason: input.reason });
  if (!r.ok) return json({ error: r.error }, r.status);
  if (input.choice === "home") {
    runAfter("staff notice", () => staffTapNotice(db, device, { staffId: tap.staffId, name: tap.person.name, action: "signed_out", late: false, early: !!r.early, tappedAt: now }));
  }
  return json({ ...tap.person, ...r.response, class: "Staff" });
}
