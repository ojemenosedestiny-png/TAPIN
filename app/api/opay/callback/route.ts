import { NextResponse, type NextRequest } from "next/server";
import { settleInvoicePayment } from "@/lib/invoice-payments";
import { settleTopup } from "@/lib/topups-server";
import { TOPUP_REF } from "@/lib/topups";
import { settleFeePayment } from "@/lib/fees-server";
import { FEE_PAY_REF } from "@/lib/fees";
import { settleAdmissionPayment } from "@/lib/admissions-server";
import { ADM_PAY_REF } from "@/lib/admissions";
import { createAdminClient } from "@/lib/supabase/admin";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";

/**
 * POST /api/opay/callback — OPay's payment notification. It only tells TapIn which reference to look at:
 * the status is then asked from OPay directly (signed), so a forged callback can't mark anything paid,
 * and a repeated one changes nothing (an invoice is paid once; a wallet top-up or a fee payment counts once).
 */
export async function POST(req: NextRequest) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  if (!(await checkRateLimitShared(`opay-cb:${ip}`, { max: 60, windowMs: 60_000 })).ok) return NextResponse.json({ ok: false }, { status: 429 });
  const body = (await req.json().catch(() => null)) as { payload?: { reference?: unknown }; reference?: unknown } | null;
  const reference = String(body?.payload?.reference ?? body?.reference ?? "");
  if (/^TAPIN-INV-[0-9A-F]{12}$/.test(reference)) {
    const r = await settleInvoicePayment(reference);
    return NextResponse.json({ ok: true, status: r.status });
  }
  if (TOPUP_REF.test(reference)) {
    const r = await settleTopup(createAdminClient(), reference);
    return NextResponse.json({ ok: true, status: r.status });
  }
  if (FEE_PAY_REF.test(reference)) {
    const r = await settleFeePayment(createAdminClient(), reference).catch(() => ({ status: "pending" as const }));
    return NextResponse.json({ ok: true, status: r.status });
  }
  if (ADM_PAY_REF.test(reference)) {
    const r = await settleAdmissionPayment(createAdminClient(), reference).catch(() => ({ status: "pending" as const }));
    return NextResponse.json({ ok: true, status: r.status });
  }
  return NextResponse.json({ ok: true }); // not ours: acknowledge and ignore
}
