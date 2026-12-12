import { NextResponse, after, type NextRequest } from "next/server";
import { authenticateKiosk } from "@/lib/kiosk-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { schoolHas } from "@/lib/plans";
import { refundSale } from "@/lib/payouts-server";
import { refundProblem } from "@/lib/payouts";
import { processOutbox } from "@/lib/alerts";

/**
 * POST /api/pos/refund — the till refunds one of its own sales, within the school's refund window. Body: { sale_id }.
 * The money goes back to the child's wallet and the parent is told. A second request changes nothing.
 */
export async function POST(req: NextRequest) {
  const auth = await authenticateKiosk(req, { till: true });
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const db = createAdminClient();
  if (!(await schoolHas(db, auth.device.school.id, "wallet"))) return NextResponse.json({ error: "The wallet isn't switched on for this school." }, { status: 403 });
  const body = (await req.json().catch(() => null)) as { sale_id?: unknown } | null;
  const saleId = typeof body?.sale_id === "string" && /^[0-9a-f-]{36}$/i.test(body.sale_id) ? body.sale_id : null;
  if (!saleId) return NextResponse.json({ error: "Bad refund." }, { status: 400 });
  try {
    const r = await refundSale(db, saleId, { deviceId: auth.device.id });
    if (!r.ok) return NextResponse.json({ ok: false, error: refundProblem(r.reason, Number(r.window_minutes) || undefined) }, { status: 409 });
    after(() => processOutbox(db, { schoolId: auth.device.school.id, limit: 10 }).catch((e) => console.error("refund alert send", e)));
    return NextResponse.json({ ok: true, total_kobo: r.total_kobo });
  } catch (e) {
    console.error("pos refund", (e as Error).message);
    return NextResponse.json({ error: "Couldn't refund the sale. Please try again." }, { status: 503 });
  }
}
