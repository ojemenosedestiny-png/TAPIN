/**
 * Agent jobs: the owner's WhatsApp replies that start the Claude fix workflow, and the rules around it
 * (pure functions, tested). The server side is lib/agent-jobs-server.ts; the workflow is
 * .github/workflows/claude-fix.yml.
 */

/** A fix runs on GitHub for 20 minutes at most; after this long without a report it counts as failed. */
export const JOB_TIMEOUT_MS = 35 * 60_000;
/** FIX works for an error the owner was told about in the last 24 hours. */
export const FIX_WINDOW_MS = 24 * 3_600_000;
/** At most this many fixes a day, whatever happens. */
export const MAX_JOBS_PER_DAY = 10;

/** UNDO works for a fix shipped in the last 24 hours. */
export const UNDO_WINDOW_MS = 24 * 3_600_000;

export type OwnerCommand = { kind: "fix"; ref: string } | { kind: "ship"; code: string } | { kind: "undo" };

/**
 * "FIX E1A2B3", "SHIP 482193" or "UNDO" (any case, spaces around it) → the command;
 * anything else → null (the normal assistant answers).
 */
export function parseOwnerCommand(text: string): OwnerCommand | null {
  const t = text.trim().replace(/[.!]$/, "").trim();
  const fix = /^fix\s+(e[0-9a-f]{5,8})$/i.exec(t);
  if (fix) return { kind: "fix", ref: fix[1].toUpperCase() };
  const ship = /^ship\s+(\d{6})$/i.exec(t);
  if (ship) return { kind: "ship", code: ship[1] };
  if (/^undo$/i.test(t)) return { kind: "undo" };
  return null;
}

/**
 * Files the agent must never change: anything at the top of the project (config, package files, the proxy),
 * hidden folders (.github, .env, .claude), the database (supabase/) and scripts (backups and restores).
 * The workflow checks the same list before tests run; this copy is the one that counts, because it runs
 * in the live app and the agent can't change it.
 */
export function blockedFiles(files: string[]): string[] {
  return files.filter((f) => {
    const p = f.replace(/\\/g, "/").replace(/^\.\//, "");
    return !p.includes("/") || p.startsWith(".") || p.includes("/.") || /^(supabase|scripts|node_modules|public)\//.test(p);
  });
}

/** Money code: wallet, payments, payouts, fees, payroll, billing, invoices and the tuck shop till. */
const MONEY = /(^|\/)(wallet|pay|payments?|payouts?|fees?|payroll|my-pay|payslips?|billing|invoices?|flutterwave|opay|money|pos|till|topups?)(?=[-_./]|$)/i;

export function touchesMoney(files: string[]): boolean {
  return files.some((f) => MONEY.test(f.replace(/\\/g, "/")));
}

/** One line, no more than `max` characters, for a WhatsApp message. */
export function oneLine(text: string, max = 300): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

export type ErrorForFix = { ref: string; status: string; alerted_at: string | null };

/** Why FIX can't start now, or null when it can. */
export function fixBlocked(e: ErrorForFix | null, ref: string, now: Date, active: { error_ref: string } | null, todayCount: number): string | null {
  if (!e) return `I can't find error ${ref}. Check the code in the alert.`;
  if (e.status === "ignored") return `Error ${ref} is marked "ignore" on System health. Reopen it there first.`;
  if (e.status === "fixed") return `Error ${ref} is already marked fixed.`;
  if (!e.alerted_at || now.getTime() - Date.parse(e.alerted_at) > FIX_WINDOW_MS) return `Error ${ref} wasn't sent to you in the last 24 hours, so I won't start a fix from WhatsApp. Start it from the laptop instead.`;
  if (active) return active.error_ref === ref ? `I'm already working on ${ref}. I'll message you when it's done.` : `I'm still working on ${active.error_ref}. Send FIX ${ref} again when that one is done.`;
  if (todayCount >= MAX_JOBS_PER_DAY) return `That's ${MAX_JOBS_PER_DAY} fixes today, the most I'll start in a day. Try again tomorrow.`;
  return null;
}

export function fixStartedText(ref: string): string {
  return `🤖 Working on ${ref}. Claude is reading the code now; I'll message you in about 10–20 minutes with what it changed and the test results.`;
}

export type ReadyJob = { error_ref: string; summary: string; files_changed: number; pr_url: string; touches_money: boolean; ship_code?: string | null };

export function fixReadyText(j: ReadyJob): string {
  const files = `${j.files_changed} file${j.files_changed === 1 ? "" : "s"} changed`;
  const next = j.touches_money
    ? "This touches money code, so it can't go live from WhatsApp: review and merge it on the laptop."
    : j.ship_code
      ? `Reply SHIP ${j.ship_code} to put it live (the code works for 24 hours).`
      : "It isn't live yet: merge it on GitHub to put it live.";
  return `🤖 Fix ready for ${j.error_ref}: ${oneLine(j.summary, 300)} ${files}. Type check, lint and unit tests passed. Look: ${j.pr_url} ${next}`;
}

export function fixFailedText(ref: string, reason: string): string {
  return `🤖 No fix for ${ref}: ${oneLine(reason, 300)} Nothing was changed.`;
}

export function shipStartedText(ref: string, prNumber: number): string {
  return `🚀 Shipping ${ref}: pull request #${prNumber} is merged. Vercel is putting it live now, in about 3 minutes. Reply UNDO within 24 hours to take it back.`;
}

export function undoneText(ref: string, prNumber: number): string {
  return `↩️ Undoing ${ref}: the change from pull request #${prNumber} is taken out. Vercel is putting the earlier version back, in about 3 minutes.`;
}
