import { NextResponse, type NextRequest } from "next/server";
import { flutterwaveKey, validWebhookHash } from "@/lib/flutterwave";
import { settlePayment } from "@/lib/payments";
import { settleInvoicePayment } from "@/lib/invoice-payments";
import { settleTopup } from "@/lib/topups-server";
import { TOPUP_REF } from "@/lib/topups";
import { settleFeePayment } from "@/lib/fees-server";
import { FEE_PAY_REF } from "@/lib/fees";
import { settleAdmissionPayment } from "@/lib/admissions-server";
import { ADM_PAY_REF } from "@/lib/admissions";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * POST /api/flutterwave/webhook: Flutterwave tells us a payment went through (even if the payer closed the page).
 * Checked against the secret hash, and it only says which reference to look at: TapIn then asks Flutterwave for the
 * status itself, so a forged call can't mark anything paid, and a repeated one changes nothing (each payment counts once).
 * Set this URL and a secret hash in Flutterwave → Settings → Webhooks, and the same hash as FLW_SECRET_HASH.
 */
export async function POST(req: NextRequest) {
  if (!flutterwaveKey()) return NextResponse.json({ error: "Payments are off." }, { status: 503 });
  if (!validWebhookHash(process.env.FLW_SECRET_HASH?.trim(), req.headers.get("verif-hash"))) {
    return NextResponse.json({ error: "Not from Flutterwave." }, { status: 401 });
  }
  const event = (await req.json().catch(() => null)) as { event?: string; data?: { tx_ref?: string } } | null;
  const reference = event?.event === "charge.completed" ? String(event.data?.tx_ref ?? "") : "";
  if (!reference) return NextResponse.json({ received: true });

  if (/^TAPIN-INV-[0-9A-F]{12}$/.test(reference)) await settleInvoicePayment(reference);
  else if (TOPUP_REF.test(reference)) await settleTopup(createAdminClient(), reference);
  else if (FEE_PAY_REF.test(reference)) await settleFeePayment(createAdminClient(), reference);
  else if (ADM_PAY_REF.test(reference)) await settleAdmissionPayment(createAdminClient(), reference);
  else await settlePayment(reference); // school subscriptions (TAPIN-SCH / TAPIN-PAR)
  return NextResponse.json({ received: true });
}
