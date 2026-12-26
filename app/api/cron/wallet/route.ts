import { NextResponse, type NextRequest } from "next/server";
import { isCronRequest } from "@/lib/cron-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { reconcile, runDueSettlements } from "@/lib/payouts-server";
import { sendFeeReminders } from "@/lib/fees-server";

export const maxDuration = 60;

/**
 * GET /api/cron/wallet — daily at 07:30 Lagos. Creates the vendor settlements due today (each waits for the
 * school's approval), then checks the books: the ledger must balance and match the Flutterwave balance TapIn entered.
 * Anything wrong alerts TapIn on WhatsApp (or SMS). Also queues the day's school-fee reminders (sent by the 2-minute
 * outbox).
 */
export async function GET(req: NextRequest) {
  if (!isCronRequest(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const db = createAdminClient();
  const settlements = await runDueSettlements(db).catch((e) => ({ error: (e as Error).message }));
  const check = await reconcile(db, { source: "cron" }).then((r) => ({ status: r.status, difference_kobo: r.differenceKobo })).catch((e) => ({ error: (e as Error).message }));
  const feeReminders = await sendFeeReminders(db).catch((e) => ({ error: (e as Error).message }));
  return NextResponse.json({ settlements, check, feeReminders });
}
