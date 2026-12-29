/**
 * App errors: cleaning and grouping server errors before they're stored (pure functions, tested).
 * What's stored must never hold personal data: emails, phone numbers and the values Postgres puts in
 * "Key (...)=(...)" details are removed. Numbers and ids are taken out of the fingerprint, so
 * "Wallet 123 not found" and "Wallet 456 not found" count as one error.
 */

export type ErrorSource = "render" | "route" | "action" | "proxy" | "background";

/** Next.js control flow (redirect, notFound, dynamic bail-outs) arrives as thrown errors: not real errors. */
const CONTROL_FLOW = /^(NEXT_REDIRECT|NEXT_NOT_FOUND|NEXT_HTTP_ERROR_FALLBACK|DYNAMIC_SERVER_USAGE|BAILOUT_TO_CLIENT_SIDE_RENDERING|NEXT_PRERENDER_INTERRUPTED|HANGING_PROMISE_REJECTION)/;

export function isControlFlow(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const digest = "digest" in err ? String((err as { digest: unknown }).digest ?? "") : "";
  const message = err instanceof Error ? err.message : "";
  return CONTROL_FLOW.test(digest) || CONTROL_FLOW.test(message);
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message || err.name;
  if (typeof err === "object" && err !== null && "message" in err) return String((err as { message: unknown }).message);
  return String(err);
}

/** Removes personal data from an error message. */
export function scrub(text: string): string {
  return text
    .replace(/\(([^()]*)\)=\(([^()]*)\)/g, "($1)=(…)") // Postgres: Key (email)=(a@b.com) already exists
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email]")
    .replace(/\+?\d[\d\s-]{8,}\d/g, "[number]")
    .replace(/\b(Bearer|token|key|secret|password)[=: ]+[^\s(]\S*/gi, "$1 [hidden]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 500);
}

/** The same error with different ids or numbers in it groups as one. */
export function fingerprint(source: ErrorSource, route: string, message: string): string {
  const shape = message
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, ":id")
    .replace(/\d+/g, "#")
    .replace(/"[^"]*"|'[^']*'/g, (q) => (q.length > 40 ? '"…"' : q))
    .slice(0, 200);
  return `${source}|${route}|${shape}`;
}

/** The top of the stack: up to 8 frames, with folders above the project cut off. */
export function topFrames(err: unknown): string | null {
  if (!(err instanceof Error) || !err.stack) return null;
  const frames = err.stack.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("at ")).slice(0, 8);
  if (!frames.length) return null;
  return frames.map((f) => f.replace(/(?:file:\/\/)?(?:[A-Za-z]:)?[\\/][^\s()]*?[\\/](\.next|app|lib|components|node_modules)[\\/]/g, "$1/")).join("\n").slice(0, 2000);
}

/** A route path from Next.js (/app/(dashboard)/wallet/page) or a request path, without its query string. */
export function cleanRoute(routePath: string | undefined, path: string | undefined): string {
  return (routePath || (path ?? "").split("?")[0] || "unknown").slice(0, 200);
}

/** Owner WhatsApp text for an error. */
/** With `fixable` (the Claude fix agent is set up), the message ends with how to start a fix. */
export function errorAlertText(e: { ref: string; route: string; message: string; count: number; first_seen: string; alerted_count: number }, timeOf: (iso: string) => string, fixable = false): string {
  const where = e.route.replace(/^\/app/, "").replace(/\/(page|route)$/, "") || "/";
  const times = e.alerted_count > 0
    ? `still happening: ${e.count - e.alerted_count} more times (${e.count} in all)`
    : `${e.count} time${e.count === 1 ? "" : "s"} since ${timeOf(e.first_seen)}`;
  const next = fixable ? `Reply FIX ${e.ref} to let Claude fix it.` : "See System health in TapIn.";
  return `⚠️ Error ${e.ref} on ${where}: ${e.message.slice(0, 160)} – ${times}. ${next}`;
}

export type ErrorRow = { id: number; ref: string; route: string; message: string; count: number; first_seen: string; last_seen: string; alerted_at: string | null; alerted_count: number; status: string };

/** Tell the owner again about an error at most this often, and only if it kept happening. */
export const REALERT_AFTER_MS = 6 * 3_600_000;
/** Errors spelled out one by one in a sweep; the rest are summed up in one line. */
export const ERRORS_SPELLED_OUT = 3;

/** Which errors the owner should hear about now: new ones, and old ones still happening 6 hours after the last message. */
export function errorsToAlert(rows: ErrorRow[], now: Date): ErrorRow[] {
  return rows.filter((e) => {
    if (e.status !== "open") return false;
    if (!e.alerted_at) return true;
    return now.getTime() - Date.parse(e.alerted_at) >= REALERT_AFTER_MS && e.count > e.alerted_count && Date.parse(e.last_seen) > Date.parse(e.alerted_at);
  });
}

/** The WhatsApp messages for a sweep's errors: up to three in full, then one line for the rest. */
export function errorMessages(rows: ErrorRow[], timeOf: (iso: string) => string, fixable = false): string[] {
  const full = rows.slice(0, ERRORS_SPELLED_OUT).map((e) => errorAlertText(e, timeOf, fixable));
  const rest = rows.slice(ERRORS_SPELLED_OUT);
  if (rest.length) full.push(`⚠️ And ${rest.length} more error${rest.length === 1 ? "" : "s"}: ${rest.map((e) => e.ref).join(", ")}. See System health in TapIn.`);
  return full;
}
