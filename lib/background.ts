import { after } from "next/server";

/**
 * Runs work after the response is sent (Next.js `after`). Outside a request (scripts, tests)
 * it simply runs now. Errors are logged and recorded in app_errors, never thrown — background work must not break a tap.
 */
export function runAfter(label: string, work: () => Promise<unknown>): void {
  const safe = () => work().catch(async (e) => {
    console.error(`[${label}]`, e);
    // Also kept for the owner (System health, WhatsApp). Loaded here so scripts without a database still run.
    const { recordAppError } = await import("@/lib/app-errors-server");
    await recordAppError(e, { source: "background", route: label });
  });
  try {
    after(safe);
  } catch {
    void safe();
  }
}
