import type { NextRequest } from "next/server";
import { getCurrentUser } from "@/lib/auth/session";
import { canAccessAs } from "@/lib/auth/roles";
import { createAdminClient } from "@/lib/supabase/admin";
import { schoolHas } from "@/lib/plans";
import { checkRateLimit } from "@/lib/rate-limit";
import { parseRange } from "@/lib/reports";
import { localDate } from "@/lib/time";
import { vendorStatement } from "@/lib/payouts-server";
import { writeAudit } from "@/lib/audit";

/** GET /api/wallet/statement?vendor&from&to — a shop's statement as CSV, for the school to give the vendor. */
export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user || user.needsMfa || !user.schoolId || !canAccessAs(user.role, "wallet", user.schoolKind)) return new Response("Sign in first.", { status: 401 });
  if (!checkRateLimit(`export:${user.id}`, { max: 20, windowMs: 10 * 60_000 }).ok) return new Response("Too many exports. Try again in a few minutes.", { status: 429 });
  const db = createAdminClient();
  if (!(await schoolHas(db, user.schoolId, "wallet"))) return new Response("The wallet isn't part of your package.", { status: 403 });
  const sp = req.nextUrl.searchParams;
  const vendorId = sp.get("vendor") ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(vendorId)) return new Response("Choose a shop.", { status: 400 });
  const { data: v } = await db.from("vendors").select("id").eq("id", vendorId).eq("school_id", user.schoolId).maybeSingle();
  if (!v) return new Response("Shop not found.", { status: 404 });
  const { data: school } = await db.from("schools").select("timezone").eq("id", user.schoolId).single();
  const range = parseRange(sp.get("from") ?? undefined, sp.get("to") ?? undefined, localDate(new Date(), school?.timezone ?? "Africa/Lagos"));
  const st = await vendorStatement(db, vendorId, range.from, range.to);
  if (!st) return new Response("Shop not found.", { status: 404 });
  await writeAudit({ schoolId: user.schoolId, actorId: user.id, action: "vendor.statement", entity: "vendors", entityId: vendorId, details: range });
  return new Response(st.csv, { headers: {
    "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "no-store",
    "Content-Disposition": `attachment; filename="statement-${range.from}-to-${range.to}.csv"`,
  } });
}
