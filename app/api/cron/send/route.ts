import { NextResponse, type NextRequest } from "next/server";
import { isCronRequest } from "@/lib/cron-auth";
import { createAdminClient } from "@/lib/supabase/admin";
import { processOutbox, type ProcessResult } from "@/lib/alerts";
import { processPortalDeliveries, queuePortalAbsences } from "@/lib/portal-link";
import { expireHandovers, latePickupSweep } from "@/lib/handover-server";
import { sweepTopups } from "@/lib/topups-server";
import { sweepFeePayments } from "@/lib/fees-server";
import { sweepAdmissionPayments } from "@/lib/admissions-server";
import { queueDueBriefings } from "@/lib/briefing-server";
import { churchAfterServices, churchFollowups } from "@/lib/church-alerts-server";
import { queueClassUpdates } from "@/lib/class-updates-server";
import { escalateHelpRequests } from "@/lib/safety-server";
import { cleanupMoments } from "@/lib/moments-server";
import { cleanupGallery } from "@/lib/gallery-server";
import { ownerAlertSweep } from "@/lib/owner-alerts-server";

export const maxDuration = 60;
/** Stop starting new message batches after this long, so the rest of the run finishes inside maxDuration. */
const DRAIN_BUDGET_MS = 30_000;

/** GET /api/cron/send — sends queued and retry-due SMS. Run every 2 minutes by pg_net / cron. */
export async function GET(req: NextRequest) {
  if (!isCronRequest(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const started = Date.now();
  const db = createAdminClient();
  // Wallet top-ups whose Flutterwave webhook didn't arrive (their receipts then go out in the batch below).
  const topups = await sweepTopups(db).catch((e) => ({ error: (e as Error).message }));
  const fees = await sweepFeePayments(db).catch((e) => ({ error: (e as Error).message }));
  const admissionFees = await sweepAdmissionPayments(db).catch((e) => ({ error: (e as Error).message }));
  // Morning briefings whose time has come (sent in the batch below).
  const briefings = await queueDueBriefings(db).catch((e) => ({ error: (e as Error).message }));
  // Churches: children still waiting 15 minutes after a service, and the pastor's summary after the last one.
  const church = await churchAfterServices(db).catch((e) => ({ error: (e as Error).message }));
  // Churches: the Monday message to last week's first-time families.
  const followups = await churchFollowups(db).catch((e) => ({ error: (e as Error).message }));
  // Lesson updates for parents who chose them (grouped; sent in the batch below).
  const classUpdates = await queueClassUpdates(db).catch((e) => ({ error: (e as Error).message }));
  // Help requests nobody opened in time go to the principal.
  const helpEscalated = await escalateHelpRequests(db).catch((e) => ({ error: (e as Error).message }));
  // Moments: originals after 24 hours, copies when their time is up or consent is withdrawn.
  const moments = await cleanupMoments(db).catch((e) => ({ error: (e as Error).message }));
  // Albums whose time is up, and tags of children whose parents said no.
  const gallery = await cleanupGallery(db).catch((e) => ({ error: (e as Error).message }));
  const total: ProcessResult = { sent: 0, failed: 0, retrying: 0, skipped: 0, held: 0, notConfigured: false };
  // Drain in batches, up to ~500 messages per run, but leave time for the safety sweeps below (late pickups,
  // drop-off windows): with a big backlog the run would otherwise hit the time limit before reaching them.
  for (let i = 0; i < 10 && Date.now() - started < DRAIN_BUDGET_MS; i++) {
    const r = await processOutbox(db, { limit: 50 });
    for (const k of ["sent", "failed", "retrying", "skipped", "held"] as const) total[k] += r[k];
    total.notConfigured = r.notConfigured;
    if (r.notConfigured || r.sent + r.failed + r.retrying + r.skipped + r.held === 0) break;
  }
  // Handover windows whose time is up (drop-off with no parent → flagged, arrival message sent), and late pickups.
  const handovers = await expireHandovers(db).catch((e) => ({ error: (e as Error).message }));
  const latePickups = await latePickupSweep(db).catch((e) => ({ error: (e as Error).message }));
  // Schools with their own portal: today's absences once the cut-off has passed (queued once each).
  const portalAbsences = await queuePortalAbsences(db).catch((e) => ({ error: (e as Error).message }));
  // Taps and events waiting for a school's own portal (retries after a network failure or portal downtime).
  const portal = await processPortalDeliveries(db, { limit: 100 }).catch((e) => ({ error: (e as Error).message }));
  // Kiosk, message and backup problems to the owner's own WhatsApp, and the morning report.
  const owner = await ownerAlertSweep(db).catch((e) => ({ error: (e as Error).message }));
  return NextResponse.json({ ...total, portal, portalAbsences, handovers, latePickups, topups, fees, admissionFees, briefings, church, followups, classUpdates, helpEscalated, moments, gallery, owner });
}
