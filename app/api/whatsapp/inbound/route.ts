import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { runAfter } from "@/lib/background";
import { parseDeliveryFailures, parseInbound, parseReceipts } from "@/lib/whatsapp-assistant";
import { recordDeliveryFailures } from "@/lib/alerts";
import { handleInbound } from "@/lib/whatsapp-assistant-server";
import { validMetaSignature } from "@/lib/meta-whatsapp";
import { parseStatuses } from "@/lib/whatsapp-problems";

// Voice notes from teachers are transcribed and drafted after the reply to Meta: allow time for both.
export const maxDuration = 120;

/** The webhook address carries a secret: /api/whatsapp/inbound?key=<WHATSAPP_INBOUND_SECRET>. */
function keyOk(req: NextRequest, given: string | null): boolean {
  const secret = process.env.WHATSAPP_INBOUND_SECRET?.trim();
  if (!secret || secret.length < 16 || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** "sent 1, delivered 1" from a Meta webhook's statuses, or "" when it has none. */
function statusCounts(body: unknown): string {
  const counts = new Map<string, number>();
  const entries = body && typeof body === "object" ? (body as { entry?: unknown }).entry : null;
  for (const e of Array.isArray(entries) ? (entries as { changes?: { value?: { statuses?: { status?: unknown }[] } }[] }[]) : []) {
    for (const s of (e?.changes ?? []).flatMap((c) => c?.value?.statuses ?? [])) {
      const k = typeof s?.status === "string" ? s.status.slice(0, 20) : "unknown";
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
  }
  return [...counts].map(([k, n]) => `${k} ${n}`).join(", ");
}

/** Meta's one-time webhook check: echo hub.challenge when hub.verify_token is our secret. */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  if (sp.get("hub.mode") === "subscribe" && keyOk(req, sp.get("hub.verify_token"))) {
    return new Response(sp.get("hub.challenge") ?? "", { headers: { "Content-Type": "text/plain" } });
  }
  return new Response("Forbidden", { status: 403 });
}

/**
 * POST /api/whatsapp/inbound?key=… — a parent's WhatsApp message (from Termii, or Meta's Cloud API).
 * Answers 200 straight away; the reply is worked out and sent just after.
 */
export async function POST(req: NextRequest) {
  if (!keyOk(req, req.nextUrl.searchParams.get("key"))) {
    // Say why (never the secret itself), so a wrong webhook address shows up in the logs.
    const reason = !process.env.WHATSAPP_INBOUND_SECRET?.trim() ? "WHATSAPP_INBOUND_SECRET is not set"
      : process.env.WHATSAPP_INBOUND_SECRET.trim().length < 16 ? "WHATSAPP_INBOUND_SECRET is shorter than 16 characters"
      : !req.nextUrl.searchParams.get("key") ? "the webhook address has no ?key="
      : "the ?key= in the webhook address does not match WHATSAPP_INBOUND_SECRET";
    console.warn(`[whatsapp inbound] rejected: ${reason}`);
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const raw = await req.text();
  if (raw.length > 64_000) return NextResponse.json({ error: "Too large" }, { status: 413 });
  const signature = req.headers.get("x-hub-signature-256");
  // Meta signs every webhook with the app secret; a signed request must match it.
  if (signature && !validMetaSignature(raw, signature)) {
    console.warn(`[whatsapp inbound] rejected: ${process.env.WHATSAPP_APP_SECRET?.trim() ? "signature does not match WHATSAPP_APP_SECRET (copy the App secret again)" : "WHATSAPP_APP_SECRET is not set"}`);
    return NextResponse.json({ error: "Bad signature" }, { status: 401 });
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    body = Object.fromEntries(new URLSearchParams(raw)); // some providers post form data
  }
  const messages = parseInbound(body).slice(0, 10);
  console.info(`[whatsapp inbound] accepted: ${messages.length} message(s)`);
  const receipts = parseReceipts(body);
  if (receipts.read.length || receipts.failed.length) {
    // "Seen" on a room leader's phone. Receipts for any other message change nothing.
    runAfter("whatsapp receipts", async () => {
      const { error } = await createAdminClient().rpc("church_call_receipts", { p_read: receipts.read, p_failed: receipts.failed });
      if (error) console.error("whatsapp receipts", error.code);
    });
  }
  // Any message Meta took but couldn't deliver (e.g. a marketing limit): the log says so, with Meta's reason.
  const undelivered = parseDeliveryFailures(body);
  // Delivery reports in the log too (for messages not in sms_logs, such as sign-in codes): counts and Meta's reasons, never numbers or text.
  const states = statusCounts(body);
  if (states) console.info(`[whatsapp inbound] delivery reports: ${states}`);
  for (const f of undelivered) console.warn(`[whatsapp inbound] not delivered: ${f.reason}`);
  // For System health: each failure by Meta's code (an unpaid bill, an expired token…), and that messages are getting through.
  const report = parseStatuses(body);
  if (report.delivered || report.failures.length) {
    runAfter("whatsapp status", async () => {
      const db = createAdminClient();
      if (report.delivered) await db.rpc("record_whatsapp_status", { p_code: null, p_title: null, p_details: null, p_link: null });
      for (const f of report.failures.slice(0, 20)) {
        const { error } = await db.rpc("record_whatsapp_status", { p_code: f.code, p_title: f.title, p_details: f.details, p_link: f.link });
        if (error) console.error("whatsapp status", error.code);
      }
    });
  }
  if (undelivered.length) {
    runAfter("whatsapp delivery failures", async () => {
      await recordDeliveryFailures(createAdminClient(), undelivered);
    });
  }
  if (messages.length) {
    const db = createAdminClient();
    runAfter("whatsapp assistant", async () => {
      for (const m of messages) await handleInbound(db, m);
    });
  }
  return NextResponse.json({ ok: true, received: messages.length });
}
