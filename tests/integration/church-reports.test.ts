/**
 * TapIn for Churches, phase 6 (reports, follow-up, hall screen), against a real Supabase project: a throwaway church,
 * cleaned up. Service days are far in the future, the phone is an impossible number, and queued messages are deleted at once.
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/church-reports.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { churchFollowups } from "@/lib/church-alerts-server";
import { churchReport } from "@/lib/church-reports-server";
import { callParent, hallReady } from "@/lib/church-room-server";
import { answer } from "@/lib/whatsapp-assistant-server";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!service && !!anon;

const DAY = "2040-03-04"; // a Sunday
const at = (d: string, hm: string) => new Date(`${d}T${hm}:00+01:00`);
const MONDAY = at("2040-03-05", "09:02");
const PARENT = "+2347000009611", LINK = `test-${randomUUID().slice(0, 18)}`;
let db: SupabaseClient;
let church = "", family = "", checkin = "";

async function ins(table: string, row: Record<string, unknown>) {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}

describe.skipIf(!enabled)("TapIn for Churches: reports, follow-up and the hall screen", () => {
  beforeAll(async () => {
    db = createClient(url!, service!, { auth: { persistSession: false } });
    church = await ins("schools", { name: `reports-${Date.now()}`, kind: "church", plan: "standard" });
    const { data, error } = await db.rpc("church_register_family", {
      p_school: church, p_source: "desk", p_actor: null, p_signup: null,
      p_family: { family_name: "Cole", first_timer: true, parents: [{ name: "Ngozi Cole", phone: PARENT, relationship: "Mother" }], children: [{ first_name: "Ada", last_name: "Cole", date_of_birth: "2022-01-05", photo_ok: false }] },
    });
    if (error) throw new Error(error.message);
    family = data as string;
    const child = (await db.from("students").select("id").eq("family_id", family).single()).data!.id as string;
    const session = await ins("service_sessions", { school_id: church, name: "First service", date: DAY, opens_at: at(DAY, "07:30"), starts_at: at(DAY, "08:00"), ends_at: at(DAY, "10:00") });
    await db.from("church_family_codes").insert({ session_id: session, code: "A12", family_id: family, school_id: church });
    checkin = await ins("church_checkins", { school_id: church, session_id: session, child_id: child, family_id: family, code: "A12", checked_in_at: at(DAY, "08:05"), client_id: randomUUID() });
  }, 60_000);
  afterAll(async () => {
    if (church) await db.from("schools").delete().eq("id", church);
    await db.from("whatsapp_pending").delete().eq("phone", PARENT);
  }, 60_000);

  it("the Monday message goes once, and only when it is switched on", async () => {
    expect(await churchFollowups(db as never, MONDAY, church)).toBe(0);
    expect((await db.from("church_alert_settings").insert({ school_id: church, followup_enabled: true, followup_message: "Please come again." })).error).toBeNull();
    expect(await churchFollowups(db as never, MONDAY, church)).toBe(1);
    expect(await churchFollowups(db as never, MONDAY, church)).toBe(0);
    const { data } = await db.from("sms_logs").delete().eq("school_id", church).select("phone, type, message");
    expect(data).toHaveLength(1);
    expect(data![0]).toMatchObject({ phone: PARENT, type: "church_welcome" });
    expect(data![0]!.message).toMatch(/^Thank you for worshipping with reports-\d+\. Please come again\. Reply STOP to turn these off\.$/);
  });

  it("their answer reaches the welcome team, then STOP", async () => {
    const later = at("2040-03-05", "12:00");
    const r = await answer(db as never, PARENT, "Thanks, we loved it", later);
    expect(r).toMatchObject({ command: "church_reply", schoolId: church });
    expect((await answer(db as never, PARENT, "STOP", later)).reply).toContain("won't send you these messages again");
    expect((await answer(db as never, PARENT, "hello", later)).command).toBe("menu");
    const [f] = (await churchReport(db as never, church, later)).first_timers;
    expect(f).toMatchObject({ family_id: family, family: "Cole", days: 1, marked: true });
    expect(f!.parents[0]).toMatchObject({ phone: PARENT, reply: "Thanks, we loved it", stopped: true });
  });

  it("a call shows the code on the hall screen, and clears when the parent comes", async () => {
    expect(await hallReady(db as never, church)).toBe(false);
    expect((await db.from("church_hall_settings").insert({ school_id: church, code: LINK })).error).toBeNull();
    expect(await hallReady(db as never, church)).toBe(true);
    expect(await callParent(db as never, church, null as never, null, checkin, "crying", true)).toBe("ok");
    await db.from("sms_logs").delete().eq("school_id", church);
    const hall = async () => (await db.rpc("church_hall", { p_code: LINK })).data as { codes: { code: string }[] };
    const shown = await hall();
    expect(shown.codes.map((c) => c.code)).toEqual(["A12"]);
    expect(JSON.stringify(shown)).not.toMatch(/Ada|Cole|Ngozi/);
    await db.from("parent_calls").update({ arrived_at: new Date().toISOString() }).eq("checkin_id", checkin);
    expect((await hall()).codes).toEqual([]);
  });

  it("nobody without the server's key can read any of it", async () => {
    const out = createClient(url!, anon!, { auth: { persistSession: false } });
    for (const [fn, args] of [["church_report", { p_school: church }], ["church_hall", { p_code: LINK }], ["church_followups_due", {}]] as const) expect((await out.rpc(fn, args)).error, fn).toBeTruthy();
    for (const t of ["church_followups", "church_hall_settings"]) expect((await out.from(t).select("*")).data ?? [], t).toEqual([]);
  });
});
