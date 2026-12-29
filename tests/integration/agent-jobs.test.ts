/**
 * Agent jobs against a real Supabase project: FIX from the owner's number, the GitHub workflow's reports,
 * and the 35-minute timeout. GitHub and WhatsApp are fakes; the real owner number is never read or messaged.
 * Its own rows only, deleted afterwards.
 *   RUN_RLS_TESTS=1 npm run test:rls -- tests/integration/agent-jobs.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { applyAgentCallback, expireStaleJobs, ownerCommandReply, type FixInputs } from "@/lib/agent-jobs-server";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!service;
let db: SupabaseClient;
let ref = "";
const owner = "+2347000000002";
const repo = "test-owner/test-repo";
const fp = `background|agent-test|Agent test error ${Date.now()}`;
const sent: string[] = [];
const send = async (_phone: string, text: string) => { sent.push(text); return { ok: true as const, messageId: null }; };
const dispatched: FixInputs[] = [];
const dispatch = async (i: FixInputs) => { dispatched.push(i); return { ok: true as const }; };
const env = { ...process.env };

async function latestJob() {
  const { data } = await db.from("agent_jobs").select("*").eq("error_ref", ref).order("id", { ascending: false }).limit(1).single();
  return data!;
}

describe.skipIf(!enabled)("agent jobs", () => {
  beforeAll(async () => {
    db = createClient(url!, service!, { auth: { persistSession: false } });
    process.env.GITHUB_AGENT_TOKEN = "test-token";
    process.env.GITHUB_AGENT_REPO = repo;
    process.env.AGENT_CALLBACK_SECRET = "x".repeat(40);
    await db.rpc("record_app_error", { p_fingerprint: fp, p_source: "background", p_route: "agent-test", p_method: null, p_message: "Agent test error", p_stack: "at lib/x.ts:1" });
    const { data } = await db.from("app_errors").update({ alerted_at: new Date().toISOString(), alerted_count: 1 }).eq("fingerprint", fp).select("ref").single();
    ref = data!.ref as string;
  });
  afterAll(async () => {
    await db.from("agent_jobs").delete().eq("error_ref", ref);
    await db.from("app_errors").delete().eq("fingerprint", fp);
    process.env = env;
  });

  it("FIX from another number is left to the normal assistant", async () => {
    expect(await ownerCommandReply(db, "+2347000000003", `FIX ${ref}`, { dispatch, send, ownerOverride: owner })).toBeNull();
    expect(await ownerCommandReply(db, owner, "BALANCE", { dispatch, send, ownerOverride: owner })).toBeNull();
    expect(dispatched).toHaveLength(0);
  });

  it("FIX from the owner starts one job on GitHub, and only one", async () => {
    expect(await ownerCommandReply(db, owner, `fix ${ref.toLowerCase()}`, { dispatch, send, ownerOverride: owner })).toMatch(/Working on/);
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]).toMatchObject({ error_ref: ref, route: "agent-test", message: "Agent test error", stack: "at lib/x.ts:1" });
    expect((await latestJob()).status).toBe("requested");
    expect(await ownerCommandReply(db, owner, `FIX ${ref}`, { dispatch, send, ownerOverride: owner })).toMatch(/already working/);
    expect(dispatched).toHaveLength(1);
  });

  it("a fix that changed database files is refused, and the owner is told", async () => {
    const job = await latestJob();
    expect((await applyAgentCallback(db, { job_id: job.id, status: "running" }, { send, repo, ownerOverride: owner })).status).toBe(200);
    const r = await applyAgentCallback(db, {
      job_id: job.id, status: "ready", branch: "agent/x", pr_number: 9, pr_url: `https://github.com/${repo}/pull/9`,
      summary: "Changed the table.", files: ["supabase/migrations/1.sql", "lib/x.ts"],
    }, { send, repo, ownerOverride: owner });
    expect(r).toEqual({ status: 200, note: "failed" });
    expect(await latestJob()).toMatchObject({ status: "failed", pr_number: 9 });
    expect(sent.at(-1)).toMatch(/isn't allowed to \(supabase\/migrations\/1\.sql\)/);
  });

  it("a good fix is ready, money code is flagged, and a second report is refused", async () => {
    await ownerCommandReply(db, owner, `FIX ${ref}`, { dispatch, send, ownerOverride: owner });
    const job = await latestJob();
    const report = {
      job_id: job.id, status: "ready" as const, branch: `agent/fix-${ref.toLowerCase()}-${job.id}`, pr_number: 10,
      pr_url: `https://github.com/${repo}/pull/10`, summary: "The wallet page crashed for a parent with no wallet; it now shows ₦0.",
      files: ["app/(dashboard)/wallet/page.tsx", "tests/unit/wallet.test.ts"],
    };
    expect(await applyAgentCallback(db, report, { send, repo, ownerOverride: owner })).toEqual({ status: 200, note: "ready" });
    expect(await latestJob()).toMatchObject({ status: "ready", files_changed: 2, touches_money: true, tests_passed: true });
    expect(sent.at(-1)).toMatch(/Fix ready.*2 files changed.*money code/);
    expect((await applyAgentCallback(db, report, { send, repo, ownerOverride: owner })).status).toBe(409);
  });

  it("a pull request link from another repository is refused", async () => {
    await ownerCommandReply(db, owner, `FIX ${ref}`, { dispatch, send, ownerOverride: owner });
    const job = await latestJob();
    await applyAgentCallback(db, { job_id: job.id, status: "ready", pr_number: 1, pr_url: "https://github.com/someone/else/pull/1", summary: "x", files: ["lib/x.ts"] }, { send, repo, ownerOverride: owner });
    expect((await latestJob()).status).toBe("failed");
  });

  it("a job GitHub never reports back on fails after 35 minutes", async () => {
    await ownerCommandReply(db, owner, `FIX ${ref}`, { dispatch, send, ownerOverride: owner });
    const job = await latestJob();
    const later = new Date(Date.parse(job.requested_at as string) + 36 * 60_000);
    const said: string[] = [];
    expect(await expireStaleJobs(db, later, async (t) => { said.push(t); })).toBeGreaterThanOrEqual(1);
    expect((await latestJob()).status).toBe("failed");
    expect(said.some((t) => t.includes(ref) && t.includes("35 minutes"))).toBe(true);
  });

  it("someone not signed in can't read the jobs", async () => {
    const anon = createClient(url!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "", { auth: { persistSession: false } });
    expect((await anon.from("agent_jobs").select("id")).data ?? []).toEqual([]);
  });
});
