/**
 * Agent jobs, server side (owner alerts, parts 3b and 3c).
 *  - ownerCommandReply: the owner's WhatsApp replies. "FIX E1A2B3" starts the Claude fix workflow on GitHub;
 *    "SHIP 482193" merges a ready fix (never money code, only when GitHub's checks passed);
 *    "UNDO" takes the last shipped fix back out of main (within 24 hours, only if nothing went live after it).
 *  - applyAgentCallback: the workflow reports back (running, ready with a pull request, or failed) and
 *    the owner hears the result on WhatsApp.
 *  - expireStaleJobs: a job GitHub never reported back on counts as failed after 35 minutes.
 * Env: GITHUB_AGENT_TOKEN (fine-grained token for the TAPIN repo: actions, contents, pull requests and
 * commit statuses, all read and write), GITHUB_AGENT_REPO
 * (defaults to ojemenosedestiny-png/TAPIN) and AGENT_CALLBACK_SECRET (shared with the GitHub workflow).
 */
import { createHmac, randomInt } from "node:crypto";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { scrub } from "@/lib/app-errors";
import { sendToOwner, type OwnerSend } from "@/lib/owner-alerts-server";
import {
  JOB_TIMEOUT_MS, UNDO_WINDOW_MS, blockedFiles, fixBlocked, fixFailedText, fixReadyText, fixStartedText, oneLine, parseOwnerCommand,
  shipStartedText, touchesMoney, undoneText,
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

/** The GitHub calls SHIP and UNDO need (a fake stands in for it in tests). */
export type GitHub = {
  pull(n: number): Promise<{ state: string; merged: boolean; headSha: string; mergeable: boolean | null; mergeSha: string | null }>;
  pullFiles(n: number): Promise<string[]>;
  /** GitHub's combined commit status: our "tests" status plus any others (such as Vercel's preview). */
  checks(sha: string): Promise<"success" | "pending" | "failure">;
  merge(n: number, headSha: string, title: string): Promise<void>;
  mainHead(): Promise<string>;
  /** A new commit on top of `parent` whose files are exactly those of `parent`'s own first parent. */
  revertCommit(parent: string, message: string): Promise<string>;
  setStatus(sha: string, description: string): Promise<void>;
  moveMain(sha: string): Promise<void>;
};

class GitHubError extends Error {}

export function githubClient(cfg = agentConfig()): GitHub | null {
  if (!cfg) return null;
  const api = async <T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> => {
    let res: Response;
    try {
      res = await fetch(`https://api.github.com/repos/${cfg.repo}${path}`, {
        method: init.method ?? "GET",
        headers: { Authorization: `Bearer ${cfg.token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "Content-Type": "application/json" },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (e) {
      throw new GitHubError(`couldn't reach GitHub (${(e as Error).message})`);
    }
    const body = (await res.json().catch(() => ({}))) as T & { message?: string };
    if (!res.ok) throw new GitHubError(`GitHub ${res.status}: ${body.message ?? "request failed"}`.slice(0, 200));
    return body;
  };
  return {
    async pull(n) {
      const p = await api<{ state: string; merged: boolean; head: { sha: string }; mergeable: boolean | null; merge_commit_sha: string | null }>(`/pulls/${n}`);
      return { state: p.state, merged: p.merged, headSha: p.head.sha, mergeable: p.mergeable, mergeSha: p.merge_commit_sha };
    },
    async pullFiles(n) {
      const files = await api<{ filename: string; previous_filename?: string }[]>(`/pulls/${n}/files?per_page=100`);
      return files.flatMap((x) => (x.previous_filename ? [x.filename, x.previous_filename] : [x.filename]));
    },
    async checks(sha) {
      const c = await api<{ state: string }>(`/commits/${sha}/status`);
      return c.state === "success" ? "success" : c.state === "pending" ? "pending" : "failure";
    },
    async merge(n, headSha, title) {
      await api(`/pulls/${n}/merge`, { method: "PUT", body: { merge_method: "squash", sha: headSha, commit_title: title } });
    },
    async mainHead() {
      return (await api<{ object: { sha: string } }>("/git/ref/heads/main")).object.sha;
    },
    async revertCommit(parent, message) {
      const c = await api<{ parents: { sha: string }[] }>(`/git/commits/${parent}`);
      const before = c.parents[0]?.sha;
      if (!before) throw new GitHubError("the shipped commit has no earlier version");
      const tree = (await api<{ tree: { sha: string } }>(`/git/commits/${before}`)).tree.sha;
      return (await api<{ sha: string }>("/git/commits", { method: "POST", body: { message, tree, parents: [parent] } })).sha;
    },
    async setStatus(sha, description) {
      await api(`/statuses/${sha}`, { method: "POST", body: { state: "success", context: "tests", description: description.slice(0, 140) } });
    },
    async moveMain(sha) {
      await api("/git/refs/heads/main", { method: "PATCH", body: { sha, force: false } });
    },
  };
}

/** The ship code is stored only as a keyed hash, so the database never holds a code that works. */
export function shipCodeHash(code: string, secret = callbackSecret() ?? ""): string {
  return createHmac("sha256", secret).update(`ship:${code}`).digest("hex");
}

async function ownerPhone(db: Db): Promise<string | null> {
  const { data } = await db.from("owner_alert_settings").select("phone").eq("id", true).maybeSingle();
  return (data?.phone as string | undefined) ?? null;
}

/**
 * The reply to an owner command, or null when the message isn't one (or isn't from the owner's number):
 * then the normal WhatsApp assistant answers as before.
 */
export async function ownerCommandReply(db: Db, phone: string, text: string, { now = new Date(), dispatch = dispatchFix, send = sendToOwner, ownerOverride, gh = githubClient() }: { now?: Date; dispatch?: Dispatch; send?: OwnerSend; ownerOverride?: string; gh?: GitHub | null } = {}): Promise<string | null> {
  const cmd = parseOwnerCommand(text);
  if (!cmd) return null;
  const owner = ownerOverride ?? await ownerPhone(db); // the override is for tests, which must not touch the real number
  if (!owner || owner !== phone) return null;
  if (!agentReady() || !gh) return "The fix agent isn't set up yet (GITHUB_AGENT_TOKEN and AGENT_CALLBACK_SECRET in Vercel).";

  await expireStaleJobs(db, now, (t) => send(owner, t));
  try {
    if (cmd.kind === "ship") return await ship(db, gh, cmd.code, now);
    if (cmd.kind === "undo") return await undo(db, gh, now);
  } catch (e) {
    return e instanceof GitHubError ? `Nothing was changed: ${e.message}.` : "Nothing was changed: something went wrong. Try again in a minute, or use the laptop.";
  }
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

/** SHIP <code>: merges the ready fix the code belongs to, after checking it again on GitHub. */
async function ship(db: Db, gh: GitHub, code: string, now: Date): Promise<string> {
  const { data: job } = await db.from("agent_jobs").select("id, error_ref, pr_number, summary, touches_money, expires_at")
    .eq("status", "ready").eq("ship_code_hash", shipCodeHash(code)).order("id", { ascending: false }).limit(1).maybeSingle();
  if (!job) return "That code doesn't match a fix waiting to go live. Check the code in the fix message.";
  const ref = job.error_ref as string;
  const n = job.pr_number as number;
  if (Date.parse(job.expires_at as string) < now.getTime()) return `The fix for ${ref} waited more than 24 hours, so its code has expired. Merge it on the laptop, or send FIX ${ref} again.`;
  if (job.touches_money) return `The fix for ${ref} touches money code, so it can't go live from WhatsApp. Review and merge pull request #${n} on the laptop.`;

  const pr = await gh.pull(n);
  if (pr.merged) return `Pull request #${n} is already merged.`;
  if (pr.state !== "open") return `Pull request #${n} was closed on GitHub, so I won't ship it.`;
  const files = await gh.pullFiles(n);
  if (blockedFiles(files).length || touchesMoney(files)) return `Pull request #${n} has changed since Claude made it and now touches files I can't ship from WhatsApp. Check it on the laptop.`;
  const checks = await gh.checks(pr.headSha);
  if (checks === "pending") return `The checks or the preview for pull request #${n} are still running. Send SHIP again in a couple of minutes.`;
  if (checks === "failure") return `A check failed on pull request #${n}, so I won't ship it. Look at it on the laptop.`;
  if (pr.mergeable === false) return `Pull request #${n} clashes with newer changes on main, so it can't be merged from WhatsApp. Fix it on the laptop, or send FIX ${ref} again.`;

  // Claim it first, so two SHIP replies can't both merge.
  const { data: claimed } = await db.from("agent_jobs").update({ status: "shipped", shipped_at: now.toISOString() }).eq("id", job.id).eq("status", "ready").select("id").maybeSingle();
  if (!claimed) return `The fix for ${ref} is already being shipped.`;
  try {
    await gh.merge(n, pr.headSha, `Fix ${ref}: ${oneLine((job.summary as string | null) ?? "", 60)} (#${n})`);
  } catch (e) {
    await db.from("agent_jobs").update({ status: "ready", shipped_at: null }).eq("id", job.id);
    throw e;
  }
  await db.from("app_errors").update({ status: "fixed" }).eq("ref", ref);
  return shipStartedText(ref, n);
}

/** UNDO: puts main back to how it was before the last fix shipped from WhatsApp. */
async function undo(db: Db, gh: GitHub, now: Date): Promise<string> {
  const since = new Date(now.getTime() - UNDO_WINDOW_MS).toISOString();
  const { data: job } = await db.from("agent_jobs").select("id, error_ref, pr_number").eq("status", "shipped").gte("shipped_at", since)
    .order("shipped_at", { ascending: false }).limit(1).maybeSingle();
  if (!job) return "There's no fix shipped from WhatsApp in the last 24 hours to undo.";
  const ref = job.error_ref as string;
  const n = job.pr_number as number;
  const pr = await gh.pull(n);
  if (!pr.merged || !pr.mergeSha) return `Pull request #${n} isn't merged on GitHub, so there's nothing to undo.`;
  if ((await gh.mainHead()) !== pr.mergeSha) return `Other changes went live after the fix for ${ref}, so I won't undo it from WhatsApp: that could take them out too. Revert pull request #${n} on the laptop.`;

  const { data: claimed } = await db.from("agent_jobs").update({ status: "undone" }).eq("id", job.id).eq("status", "shipped").select("id").maybeSingle();
  if (!claimed) return `The fix for ${ref} is already being undone.`;
  try {
    const sha = await gh.revertCommit(pr.mergeSha, `Undo fix ${ref} (#${n})\n\nTaken back by the owner from WhatsApp. The files are exactly as they were before #${n}.`);
    await gh.setStatus(sha, `The version from before #${n}, which passed before`);
    await gh.moveMain(sha);
  } catch (e) {
    await db.from("agent_jobs").update({ status: "shipped" }).eq("id", job.id);
    throw e;
  }
  await db.from("app_errors").update({ status: "open" }).eq("ref", ref);
  return undoneText(ref, n);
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

  const money = touchesMoney(files);
  // A fix that can go live from WhatsApp gets a 6-digit code for SHIP; the code itself is only in the message.
  const shipCode = failure || money ? null : String(randomInt(0, 1_000_000)).padStart(6, "0");
  const update = failure
    ? { status: "failed", failure, branch: cb.branch ?? null, pr_number: cb.pr_number ?? null, pr_url: cb.pr_url ?? null }
    : {
        status: "ready", ready_at: at, expires_at: new Date(now.getTime() + 86_400_000).toISOString(),
        branch: cb.branch ?? null, pr_number: cb.pr_number, pr_url: cb.pr_url,
        summary: oneLine(scrub(cb.summary ?? ""), 300), files_changed: files.length, tests_passed: true, touches_money: money,
        ship_code_hash: shipCode ? shipCodeHash(shipCode) : null,
      };
  const { data: job } = await db.from("agent_jobs").update(update).eq("id", cb.job_id).in("status", ACTIVE)
    .select("error_ref, summary, files_changed, pr_url, touches_money").maybeSingle();
  if (!job) return { status: 409, note: "job isn't running (finished, or timed out)" };

  const phone = ownerOverride ?? await ownerPhone(db);
  if (phone) {
    const text = failure
      ? fixFailedText(job.error_ref as string, failure)
      : fixReadyText({ error_ref: job.error_ref as string, summary: job.summary as string, files_changed: job.files_changed as number, pr_url: job.pr_url as string, touches_money: !!job.touches_money, ship_code: shipCode });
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
