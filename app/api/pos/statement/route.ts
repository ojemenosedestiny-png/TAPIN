import { NextResponse, type NextRequest } from "next/server";
import { authenticateKiosk } from "@/lib/kiosk-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { schoolHas } from "@/lib/plans";
import { checkRateLimit } from "@/lib/rate-limit";
import { parseRange } from "@/lib/reports";
import { localDate } from "@/lib/time";
import { vendorStatement } from "@/lib/payouts-server";

/** GET /api/pos/statement?from&to — the shop's statement (sales, refunds, payouts) as CSV, from its till. */
export async function GET(req: NextRequest) {
  const auth = await authenticateKiosk(req, { till: true });
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const db = createAdminClient();
  if (!(await schoolHas(db, auth.device.school.id, "wallet"))) return NextResponse.json({ error: "The wallet isn't switched on for this school." }, { status: 403 });
  if (!checkRateLimit(`statement:${auth.device.id}`, { max: 10, windowMs: 10 * 60_000 }).ok) return NextResponse.json({ error: "Too many downloads. Try again in a few minutes." }, { status: 429 });
  const sp = req.nextUrl.searchParams;
  const range = parseRange(sp.get("from") ?? undefined, sp.get("to") ?? undefined, localDate(new Date(), auth.device.school.timezone));
  const st = await vendorStatement(db, auth.device.vendorId!, range.from, range.to);
  if (!st) return NextResponse.json({ error: "Shop not found." }, { status: 404 });
  return new NextResponse(st.csv, { headers: {
    "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "no-store",
    "Content-Disposition": `attachment; filename="statement-${range.from}-to-${range.to}.csv"`,
  } });
}
