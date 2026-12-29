/**
 * Agent jobs, server side (owner alerts, part 3b).
 *  - ownerCommandReply: the owner's "FIX E7K2Q" WhatsApp reply starts the Claude fix workflow on GitHub.
 *  - applyAgentCallback: the workflow reports back (running, ready with a pull request, or failed) and
 *    the owner hears the result on WhatsApp.
 *  - expireStaleJobs: a job GitHub never reported back on counts as failed after 35 minutes.
 * Env: GITHUB_AGENT_TOKEN (fine-grained token for the TAPIN repo: actions write), GITHUB_AGENT_REPO
 * (defaults to ojemenosedestiny-png/TAPIN) and AGENT_CALLBACK_SECRET (shared with the GitHub workflow).
 */
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { scrub } from "@/lib/app-errors";
import { sendToOwner, type OwnerSend } from "@/lib/owner-alerts-server";
import {
  JOB_TIMEOUT_MS, blockedFiles, fixBlocked, fixFailedText, fixReadyText, fixStartedText, oneLine, parseOwnerCommand, touchesMoney,
} from "@/lib/agent-jobs";

type Db = SupabaseClient;
const ACTIVE = ["requested", "running"];

export function agentConfig(): { token: string; repo: string } | null {
  const token = process.env.GITHUB_AGENT_TOKEN?.trim();
  const repo = process.env.GITHUB_AGENT_REPO?.trim() || "ojemenosedestiny-png/TAPIN";
  if (!token || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return null;
  return { token, repo };
}

export function callbackSecret(): string | null {
  const s = process.env.AGENT_CALLBACK_SECRET?.trim();
  return s && s.length >= 32 ? s : null;
}

/** The FIX reply only works once both the GitHub token and the shared secret are set. */
export function agentReady(): boolean {
  return !!agentConfig() && !!callbackSecret();
}

export type FixInputs = { job_id: string; error_ref: string; route: string; message: string; stack: string };
export type Dispatch = (inputs: FixInputs) => Promise<{ ok: true } | { ok: false; error: string }>;

/** Starts .github/workflows/claude-fix.yml on main. */
export const dispatchFix: Dispatch = async (inputs) => {
  const cfg = agentConfig();
  if (!cfg) return { ok: false, error: "the agent isn't set up (GITHUB_AGENT_TOKEN)" };
  try {
    const res = await fetch(`https://api.github.com/repos/${cfg.repo}/actions/workflows/claude-fix.yml/dispatches`, {
      method: "POST",
      headers: { Authorization: `Bearer ${cfg.token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "Content-Type": "application/json" },
      body: JSON.stringify({ ref: "main", inputs }),
      signal: AbortSignal.timeout(15_000),
    });
    if (res.ok) return { ok: true };
    const body = (await res.json().catch(() => ({}))) as { message?: string };
    return { ok: false, error: `GitHub ${res.status}: ${body.message ?? "couldn't start the workflow"}`.slice(0, 200) };
  } catch (e) {
    return { ok: false, error: `couldn't reach GitHub (${(e as Error).message})`.slice(0, 200) };
  }
};

async function ownerPhone(db: Db): Promise<string | null> {
  const { data } = await db.from("owner_alert_settings").select("phone").eq("id", true).maybeSingle();
  return (data?.phone as string | undefined) ?? null;
}

/**
 * The reply to an owner command, or null when the message isn't one (or isn't from the owner's number):
 * then the normal WhatsApp assistant answers as before.
 */
export async function ownerCommandReply(db: Db, phone: string, text: string, { now = new Date(), dispatch = dispatchFix, send = sendToOwner, ownerOverride }: { now?: Date; dispatch?: Dispatch; send?: OwnerSend; ownerOverride?: string } = {}): Promise<string | null> {
  const cmd = parseOwnerCommand(text);
  if (!cmd) return null;
  const owner = ownerOverride ?? await ownerPhone(db); // the override is for tests, which must not touch the real number
  if (!owner || owner !== phone) return null;
  if (!agentReady()) return "The fix agent isn't set up yet (GITHUB_AGENT_TOKEN and AGENT_CALLBACK_SECRET in Vercel).";

  await expireStaleJobs(db, now, (t) => send(owner, t));
  const since24 = new Date(now.getTime() - 86_400_000).toISOString();
  const [{ data: e }, { data: active }, { count: today }] = await Promise.all([
    db.from("app_errors").select("ref, route, message, stack, status, alerted_at").eq("ref", cmd.ref).maybeSingle(),
    db.from("agent_jobs").select("error_ref").in("status", ACTIVE).limit(1).maybeSingle(),
    db.from("agent_jobs").select("id", { count: "exact", head: true }).gte("requested_at", since24),
  ]);
  const why = fixBlocked(e, cmd.ref, now, active, today ?? 0);
  if (why || !e) return why;

  const { data: job, error } = await db.from("agent_jobs").insert({ error_ref: cmd.ref }).select("id").single();
  if (error || !job) return error?.code === "23505" ? "I'm already working on another fix. Send it again when that one is done." : "I couldn't start the fix: the database didn't save it. Try again in a minute.";
  const r = await dispatch({ job_id: String(job.id), error_ref: cmd.ref, route: e.route as string, message: e.message as string, stack: (e.stack as string | null) ?? "" });
  if (!r.ok) {
    await db.from("agent_jobs").update({ status: "failed", failure: r.error }).eq("id", job.id);
    return `I couldn't start the fix: ${r.error}.`;
  }
  return fixStartedText(cmd.ref);
}

/** What the GitHub workflow sends back. */
export const CallbackSchema = z.object({
  job_id: z.number().int().positive(),
  status: z.enum(["running", "ready", "failed"]),
  branch: z.string().max(120).optional(),
  pr_number: z.number().int().positive().optional(),
  pr_url: z.string().max(300).optional(),
  summary: z.string().max(4000).optional(),
  files: z.array(z.string().max(300)).max(500).optional(),
  failure: z.string().max(4000).optional(),
});
export type Callback = z.infer<typeof CallbackSchema>;

/** Records the workflow's report and tells the owner. Returns an HTTP status and a short note for the workflow log. */
export async function applyAgentCallback(db: Db, cb: Callback, { now = new Date(), send = sendToOwner, repo = agentConfig()?.repo ?? "ojemenosedestiny-png/TAPIN", ownerOverride }: { now?: Date; send?: OwnerSend; repo?: string; ownerOverride?: string } = {}): Promise<{ status: number; note: string }> {
  const at = now.toISOString();
  if (cb.status === "running") {
    const { data } = await db.from("agent_jobs").update({ status: "running", started_at: at }).eq("id", cb.job_id).eq("status", "requested").select("id").maybeSingle();
    return data ? { status: 200, note: "running" } : { status: 409, note: "job isn't waiting to start" };
  }

  let failure = cb.status === "failed" ? oneLine(scrub(cb.failure || "the workflow stopped without saying why."), 300) : null;
  const files = cb.files ?? [];
  if (!failure) {
    const blocked = blockedFiles(files);
    const prOk = !!cb.pr_url && cb.pr_url.startsWith(`https://github.com/${repo}/pull/`) && !!cb.pr_number;
    if (!prOk || !cb.summary?.trim() || !files.length) failure = "the workflow's report was incomplete (no pull request, summary or changed files).";
    else if (blocked.length) failure = `it changed files it isn't allowed to (${blocked.slice(0, 3).join(", ")}). Close pull request #${cb.pr_number} on GitHub.`;
  }

  const update = failure
    ? { status: "failed", failure, branch: cb.branch ?? null, pr_number: cb.pr_number ?? null, pr_url: cb.pr_url ?? null }
    : {
        status: "ready", ready_at: at, branch: cb.branch ?? null, pr_number: cb.pr_number, pr_url: cb.pr_url,
        summary: oneLine(scrub(cb.summary ?? ""), 300), files_changed: files.length, tests_passed: true, touches_money: touchesMoney(files),
      };
  const { data: job } = await db.from("agent_jobs").update(update).eq("id", cb.job_id).in("status", ACTIVE)
    .select("error_ref, summary, files_changed, pr_url, touches_money").maybeSingle();
  if (!job) return { status: 409, note: "job isn't running (finished, or timed out)" };

  const phone = ownerOverride ?? await ownerPhone(db);
  if (phone) {
    const text = failure
      ? fixFailedText(job.error_ref as string, failure)
      : fixReadyText({ error_ref: job.error_ref as string, summary: job.summary as string, files_changed: job.files_changed as number, pr_url: job.pr_url as string, touches_money: !!job.touches_money });
    await send(phone, text);
  }
  return { status: 200, note: failure ? "failed" : "ready" };
}

/** Jobs GitHub never reported back on count as failed; fixes nobody merged in 24 hours expire. */
export async function expireStaleJobs(db: Db, now: Date, say: (text: string) => Promise<unknown>): Promise<number> {
  const cutoff = new Date(now.getTime() - JOB_TIMEOUT_MS).toISOString();
  const failure = "GitHub didn't report back within 35 minutes. Check the Claude fix run under Actions on GitHub.";
  const { data: stale } = await db.from("agent_jobs").update({ status: "failed", failure }).in("status", ACTIVE).lt("requested_at", cutoff).select("error_ref");
  await db.from("agent_jobs").update({ status: "expired" }).eq("status", "ready").lt("expires_at", now.toISOString());
  const rows = (stale ?? []) as { error_ref: string }[];
  for (const r of rows) await say(fixFailedText(r.error_ref, failure));
  return rows.length;
}
