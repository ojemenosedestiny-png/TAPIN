/**
 * WhatsApp problems: Meta's delivery reports turned into what the owner needs to know and do
 * (pure functions, tested). Stored in whatsapp_problems; shown on System health.
 */
import { scrub } from "@/lib/app-errors";

export type StatusReport = { delivered: number; failures: { code: string; title: string; details: string | null; link: string | null }[] };

/** Only Meta's own pages are kept as links. */
const META_LINK = /https:\/\/([a-z]+\.)?facebook\.com\/[^\s"'<>)]+/i;

/** The delivered/read reports and the failures (with Meta's code, reason and link) in one webhook body. */
export function parseStatuses(body: unknown): StatusReport {
  const out: StatusReport = { delivered: 0, failures: [] };
  const entries = body && typeof body === "object" ? (body as { entry?: unknown }).entry : null;
  type Err = { code?: unknown; title?: unknown; message?: unknown; error_data?: { details?: unknown }; href?: unknown };
  const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  for (const e of Array.isArray(entries) ? (entries as { changes?: { value?: { statuses?: { status?: unknown; errors?: Err[] }[] } }[] }[]) : []) {
    for (const s of (e?.changes ?? []).flatMap((c) => c?.value?.statuses ?? [])) {
      if (s?.status === "delivered" || s?.status === "read") { out.delivered++; continue; }
      if (s?.status !== "failed") continue;
      const err = Array.isArray(s.errors) ? s.errors[0] : undefined;
      const code = typeof err?.code === "number" || (typeof err?.code === "string" && /^\d{1,8}$/.test(err.code)) ? String(err.code) : "unknown";
      const raw = text(err?.error_data?.details);
      const link = (raw ?? "").match(META_LINK)?.[0] ?? (typeof err?.href === "string" && META_LINK.test(err.href) ? err.href : null);
      const details = raw ? scrub(raw.replace(META_LINK, "").replace(/\s*Visit\s*\.?$/i, "").trim()) || null : null;
      out.failures.push({ code, title: scrub(text(err?.title) ?? text(err?.message) ?? "Meta gave no reason").slice(0, 200), details, link: link?.slice(0, 500) ?? null });
    }
  }
  return out;
}

export type Explained = {
  headline: string;
  whatToDo: string;
  /** true: it stops (nearly) every message, so System health shows it in red until a message is delivered again. */
  blocksAll: boolean;
  /** Where to fix it, when Meta didn't give a link. */
  fallbackLink: string | null;
  linkLabel: string | null;
};

const BILLING = "https://business.facebook.com/billing_hub/accounts";
const MANAGER = "https://business.facebook.com/wa/manage/home/";
const TEMPLATES = "https://business.facebook.com/wa/manage/message-templates/";

/** What a Meta error code means for TapIn, in plain words. */
export function explain(code: string, metaTitle: string): Explained {
  const n = Number(code);
  switch (code) {
    case "131042":
      return { headline: "WhatsApp is blocking messages: unpaid Meta bill", whatToDo: "Pay the balance on your WhatsApp billing page (the amount is shown there), and check the card on file works for international payments. Messages start again a few minutes after payment.", blocksAll: true, fallbackLink: BILLING, linkLabel: "Open WhatsApp billing" };
    case "190":
      return { headline: "WhatsApp access has expired", whatToDo: "Make a new permanent access token in Meta (System users) and put it in Vercel as WHATSAPP_ACCESS_TOKEN, then redeploy.", blocksAll: true, fallbackLink: "https://business.facebook.com/settings/system-users", linkLabel: "Open system users" };
    case "368":
    case "131031":
      return { headline: "Meta has restricted or locked the WhatsApp account", whatToDo: "Open WhatsApp Manager and follow Meta's steps (often a policy review or verification). Nothing sends until it's lifted.", blocksAll: true, fallbackLink: MANAGER, linkLabel: "Open WhatsApp Manager" };
    case "133010":
      return { headline: "TapIn's WhatsApp number isn't registered", whatToDo: "The sending number was removed or needs registering again in WhatsApp Manager → Phone numbers.", blocksAll: true, fallbackLink: MANAGER, linkLabel: "Open WhatsApp Manager" };
    case "131048":
      return { headline: "WhatsApp flagged TapIn's messages as spam", whatToDo: "Too many people blocked or reported messages. Send fewer messages for a day and check the quality rating in WhatsApp Manager → Phone numbers.", blocksAll: false, fallbackLink: MANAGER, linkLabel: "Open WhatsApp Manager" };
    case "131056":
    case "130429":
      return { headline: "Sending too fast", whatToDo: "Too many messages in a short time (or to the same number). They'll go through when sending slows down; nothing to pay.", blocksAll: false, fallbackLink: null, linkLabel: null };
    case "131049":
      return { headline: "WhatsApp held some marketing messages", whatToDo: "WhatsApp limits marketing messages to people who get many. Nothing to pay; attendance and safety alerts aren't affected.", blocksAll: false, fallbackLink: null, linkLabel: null };
    case "131050":
      return { headline: "Someone stopped marketing messages", whatToDo: "They chose not to receive marketing messages from TapIn. Nothing to do.", blocksAll: false, fallbackLink: null, linkLabel: null };
    case "131026":
      return { headline: "A number can't receive WhatsApp messages", whatToDo: "The number may not be on WhatsApp, or the app is too old. Check the number with the family.", blocksAll: false, fallbackLink: null, linkLabel: null };
    case "131047":
      return { headline: "A reply came too late", whatToDo: "A free reply was sent more than 24 hours after the person's last message. Nothing to pay.", blocksAll: false, fallbackLink: null, linkLabel: null };
  }
  if (n >= 132000 && n < 133000) {
    return { headline: "A message template has a problem", whatToDo: "A WhatsApp template may be paused, rejected, changed or missing a value. Check Message templates in WhatsApp Manager.", blocksAll: false, fallbackLink: TEMPLATES, linkLabel: "Open message templates" };
  }
  return { headline: metaTitle || "WhatsApp couldn't deliver some messages", whatToDo: "Meta's own explanation is below. If it keeps happening, check WhatsApp Manager.", blocksAll: false, fallbackLink: MANAGER, linkLabel: "Open WhatsApp Manager" };
}

export type ProblemRow = { code: string; title: string; details: string | null; link: string | null; count: number; first_seen: string; last_seen: string; alerted_at: string | null };

/** Problems that haven't cleared: seen in the last 7 days and after the last delivered message. */
export function activeProblems(rows: ProblemRow[], now: Date): ProblemRow[] {
  const delivered = rows.find((r) => r.code === "_delivered")?.last_seen;
  const weekAgo = now.getTime() - 7 * 86_400_000;
  return rows.filter((r) => r.code !== "_delivered" && Date.parse(r.last_seen) >= weekAgo && (!delivered || Date.parse(r.last_seen) > Date.parse(delivered)))
    .sort((a, b) => Date.parse(b.last_seen) - Date.parse(a.last_seen));
}

export type Health = { state: "ok" | "warning" | "blocked" | "unknown"; lastDelivered: string | null; problems: (ProblemRow & Explained)[] };

export function whatsappHealth(rows: ProblemRow[], now: Date): Health {
  const lastDelivered = rows.find((r) => r.code === "_delivered")?.last_seen ?? null;
  const problems = activeProblems(rows, now).map((r) => ({ ...r, ...explain(r.code, r.title) }));
  const state = problems.some((p) => p.blocksAll) ? "blocked" : problems.length ? "warning" : lastDelivered ? "ok" : "unknown";
  return { state, lastDelivered, problems };
}

/** The owner's WhatsApp message about a problem that stops messages (it may not arrive if WhatsApp is blocked). */
export function problemAlertText(p: ProblemRow & Explained): string {
  return `📵 ${p.headline} (#${p.code}). ${p.count} message${p.count === 1 ? "" : "s"} not delivered. ${p.whatToDo} See System health in TapIn.`;
}
