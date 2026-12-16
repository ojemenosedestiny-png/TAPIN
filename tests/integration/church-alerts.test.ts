/**
 * TapIn for Churches, phase 5 (children not collected, and the pastor's summary), against a real Supabase project: a
 * throwaway church, cleaned up. It runs at a made-up time far in the future, the phones are impossible numbers, and
 * every queued message is marked skipped.
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/church-alerts.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { churchAfterServices, churchAlertSettings, lastServiceDay, queueSummary } from "@/lib/church-alerts-server";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!service;

const DAY = "2040-03-04"; // a Sunday
const at = (hm: string) => new Date(`${DAY}T${hm}:00+01:00`);
const HEAD = "+2347000009301", PASTOR = "+2347000009302", PARENT = "+2347000009303";
let db: SupabaseClient;
let church = "", session = "", checkin = "";

async function ins(table: string, row: Record<string, unknown>) {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}
async function sent() {
  const { data } = await db.from("sms_logs").select("phone, type, message").eq("school_id", church).order("phone");
  await db.from("sms_logs").delete().eq("school_id", church);
  return data!;
}

describe.skipIf(!enabled)("TapIn for Churches: after the service", () => {
  beforeAll(async () => {
    db = createClient(url!, service!, { auth: { persistSession: false } });
    church = await ins("schools", { name: `after-${Date.now()}`, kind: "church", plan: "standard" });
    const room = await ins("rooms", { school_id: church, name: "Toddlers", min_age_months: 0, max_age_months: 143, capacity: 9 });
    const { data: family, error } = await db.rpc("church_register_family", {
      p_school: church, p_source: "desk", p_actor: null, p_signup: null,
      p_family: { family_name: "Okoro", first_timer: true, parents: [{ name: "Ngozi Okoro", phone: PARENT, relationship: "Mother" }], children: [{ first_name: "Ada", last_name: "Okoro", date_of_birth: "2022-01-05", photo_ok: false }] },
    });
    if (error) throw new Error(error.message);
    const child = (await db.from("students").select("id").eq("family_id", family).single()).data!.id as string;
    session = await ins("service_sessions", { school_id: church, name: "First service", date: DAY, opens_at: at("07:30"), starts_at: at("08:00"), ends_at: at("10:00") });
    await db.from("church_family_codes").insert({ session_id: session, code: "A12", family_id: family, school_id: church });
    checkin = await ins("church_checkins", { school_id: church, session_id: session, child_id: child, family_id: family, room_id: room, code: "A12", checked_in_at: at("08:05"), client_id: randomUUID() });
    await db.from("sms_logs").delete().eq("school_id", church);
  }, 60_000);
  afterAll(async () => { if (church) await db.from("schools").delete().eq("id", church); }, 60_000);

  it("the settings start empty, with the summary on", async () => {
    expect(await churchAlertSettings(db as never, church)).toEqual({ headPhone: null, tellParents: false, pastorPhone: null, summaryEnabled: true, followupEnabled: false, followupMessage: null });
    expect((await db.from("church_alert_settings").insert({ school_id: church, head_phone: HEAD, pastor_phone: PASTOR, tell_parents: true })).error).toBeNull();
  });

  it("15 minutes after the service: the head and the parent, once", async () => {
    expect((await churchAfterServices(db as never, at("10:10"), church)).waiting).toBe(0);
    expect(await churchAfterServices(db as never, at("10:16"), church)).toEqual({ waiting: 1, summaries: 0 });
    const message = "Tapin: Ada is still waiting at Toddlers. Please come now.";
    expect(await sent()).toEqual([{ phone: HEAD, type: "church_uncollected", message }, { phone: PARENT, type: "church_uncollected", message }]);
    expect((await churchAfterServices(db as never, at("10:18"), church)).waiting).toBe(0);
    expect((await db.from("notifications").select("message").eq("school_id", church).eq("kind", "church_waiting")).data).toHaveLength(1);
  });

  it("half an hour after: the pastor's summary, once, with no names", async () => {
    await db.from("church_checkins").update({ released_at: at("10:20").toISOString() }).eq("id", checkin);
    expect((await churchAfterServices(db as never, at("10:31"), church)).summaries).toBe(1);
    const out = await sent();
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ phone: PASTOR, type: "briefing" });
    expect(out[0]!.message).toContain("Sunday 4 March: 1 child from 1 family. 1 family was a first-timer. Every child was collected.");
    expect(out[0]!.message).not.toContain("Ada");
    expect((await churchAfterServices(db as never, at("10:33"), church)).summaries).toBe(0);
  });

  it("a test summary is the last service day's", async () => {
    expect(await lastServiceDay(db as never, church)).toBe(DAY);
    expect(await queueSummary(db as never, church, DAY, new Date(), true)).toBe(true);
    expect(await sent()).toHaveLength(1);
  });
});
