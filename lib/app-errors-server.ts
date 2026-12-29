/**
 * Records a server error in app_errors (server only). Never throws and never logs the error twice:
 * a failure to record is one short console line, so a broken database can't cause a loop of errors.
 */
import { createAdminClient } from "@/lib/supabase/admin";
import { cleanRoute, errorMessage, fingerprint, isControlFlow, scrub, topFrames, type ErrorSource } from "@/lib/app-errors";

/** At most this many writes a minute from one server instance (an error in a loop mustn't flood the database). */
const MAX_PER_MINUTE = 30;
let windowStart = 0;
let inWindow = 0;

export async function recordAppError(err: unknown, where: { source: ErrorSource; route?: string; path?: string; method?: string }): Promise<void> {
  try {
    // Tests load the real .env.local: a test that makes a job fail on purpose must not write to the live table.
    if (process.env.VITEST && process.env.RECORD_APP_ERRORS !== "1") return;
    if (isControlFlow(err)) return;
    const now = Date.now();
    if (now - windowStart > 60_000) { windowStart = now; inWindow = 0; }
    if (++inWindow > MAX_PER_MINUTE) return;
    const route = cleanRoute(where.route, where.path);
    const message = scrub(errorMessage(err)) || "Unknown error";
    const { error } = await createAdminClient().rpc("record_app_error", {
      p_fingerprint: fingerprint(where.source, route, message),
      p_source: where.source,
      p_route: route,
      p_method: where.method ?? null,
      p_message: message,
      p_stack: topFrames(err),
    });
    if (error) console.warn("[app errors] couldn't record:", error.code ?? error.message);
  } catch (e) {
    console.warn("[app errors] couldn't record:", (e as Error).message);
  }
}
