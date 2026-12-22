import { NextResponse, after, type NextRequest } from "next/server";
import { authenticateKiosk } from "@/lib/kiosk-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { normaliseUid } from "@/lib/nfc";
import { isClientId, parseBasket } from "@/lib/pos";
import { queueSaleAlerts, sell } from "@/lib/pos-server";
import { processOutbox } from "@/lib/alerts";
import { schoolHas } from "@/lib/plans";

export const maxDuration = 30;

/**
 * POST /api/pos/sale — one tuck-shop sale from a till (device token). Body:
 *   { uid, items: [{ product_id, qty }], client_id, sold_at, offline? }
 * The database decides (card, freeze, blocked items, daily limit, balance) in one locked call; the parent's
 * alerts are queued after the answer is sent, so the till isn't kept waiting.
 */
export async function POST(req: NextRequest) {
  const auth = await authenticateKiosk(req, { till: true });
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const db = createAdminClient();
  if (!(await schoolHas(db, auth.device.school.id, "wallet"))) return NextResponse.json({ error: "The wallet isn't switched on for this school." }, { status: 403 });

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
  const uid = normaliseUid(typeof body?.uid === "string" ? body.uid : null);
  const items = parseBasket(body?.items);
  const soldAt = typeof body?.sold_at === "string" && !Number.isNaN(Date.parse(body.sold_at)) ? new Date(body.sold_at).toISOString() : null;
  if (!uid || !items || !isClientId(body?.client_id) || !soldAt) return NextResponse.json({ error: "Bad sale." }, { status: 400 });
  // A suspended school takes no new sales; a sale the till saved while offline already happened, so it is recorded.
  if (auth.device.school.status === "suspended" && body?.offline !== true) {
    return NextResponse.json({ error: "TapIn is paused for this school, so the tuck shop can't take payments." }, { status: 423 });
  }

  try {
    const r = await sell(db, auth.device.id, { uid, items, clientId: body.client_id, soldAt, offline: body?.offline === true }, auth.device.school.id);
    after(async () => {
      if (await queueSaleAlerts(db, r)) await processOutbox(db, { schoolId: auth.device.school.id, limit: 10 }).catch((e) => console.error("sale alert send", e));
    });
    const { student, ...rest } = r;
    // The till needs the child's name and photo to check it's the right child; nothing else about them.
    return NextResponse.json({ ...rest, student: student ? { first_name: student.first_name, last_name: student.last_name } : null, low_balance_crossed: undefined, purchase_alerts: undefined });
  } catch (e) {
    const msg = (e as Error).message;
    if (/not sold here|not on sale|quantity|items|bad sale time|client id/.test(msg)) return NextResponse.json({ error: "Some items aren't on sale. Refresh the till." }, { status: 409 });
    console.error("pos sale", e);
    return NextResponse.json({ error: "Couldn't complete the sale. Please try again." }, { status: 503 });
  }
}
