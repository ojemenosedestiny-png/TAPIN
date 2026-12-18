/**
 * Absence chase and daily wrap-up against a real Supabase project (throwaway school, cleaned up).
 * Messages are only queued, never sent. The jobs run for a fixed Friday so the times are predictable.
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/absence-chase.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;

const rnd = () => String(Math.floor(Math.random() * 1e4)).padStart(4, "0");
const PHONE = `+234700008${rnd()}`;
const PHONE2 = `+234700009${rnd()}`;
const PHONE3 = `+234700005${rnd()}`;
const DAY = "2027-01-08"; // a Friday
const at = (hm: string) => new Date(`${DAY}T${hm}:00+01:00`);
const ids: Record<string, string> = {};
let db: SupabaseClient;
let answer: typeof import("@/lib/whatsapp-assistant-server").answer;

async function ins(table: string, row: Record<string, unknown>) {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}
const rpc = async (fn: string, hm: string) => {
  const { data, error } = await db.rpc(fn, { p_now: at(hm).toISOString(), p_school: ids.school });
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as number;
};
const reply = async (student: string) =>
  (await db.from("absence_replies").select("status, reason, note, guardian_id").eq("student_id", student).eq("date", DAY).single()).data!;
const excusal = async (student: string) =>
  (await db.from("excusals").select("reason").eq("student_id", student).eq("date", DAY).maybeSingle()).data?.reason as string | undefined;

describe.skipIf(!enabled)("absence chase and wrap-up", () => {
  beforeAll(async () => {
    ({ answer } = await import("@/lib/whatsapp-assistant-server"));
    db = createClient(url!, service!, { auth: { persistSession: false } });
    ids.school = await ins("schools", { name: `chase-test-${Date.now()}`, resumption_time: "07:45", absence_cutoff_time: "09:00", closing_time: "14:00" });
    await db.from("school_features").insert(["absence_chase", "wrapup", "whatsapp_assistant"].map((feature) => ({ school_id: ids.school, feature, enabled: true })));
    // The plain wrap-up (class updates add a lessons line and a link; that's tested in timeline.test.ts).
    await db.from("school_features").insert({ school_id: ids.school, feature: "class_updates", enabled: false });
    const kid = (first: string, n: number) => ins("students", { school_id: ids.school, admission_no: `C-${n}`, first_name: first, last_name: "Obi" });
    ids.ada = await kid("Ada", 1);
    ids.tobi = await kid("Tobi", 2);
    ids.chidi = await kid("Chidi", 3);
    ids.dayo = await kid("Dayo", 4);
    ids.mum = await ins("guardians", { school_id: ids.school, name: "Ngozi Obi", phone: PHONE });
    ids.dad = await ins("guardians", { school_id: ids.school, name: "Emeka Obi", phone: PHONE2 });
    ids.aunt = await ins("guardians", { school_id: ids.school, name: "Bisi Ade", phone: PHONE3 });
    await db.from("student_guardians").insert([
      { school_id: ids.school, student_id: ids.ada, guardian_id: ids.mum },
      { school_id: ids.school, student_id: ids.tobi, guardian_id: ids.mum },
      { school_id: ids.school, student_id: ids.chidi, guardian_id: ids.dad },
      { school_id: ids.school, student_id: ids.dayo, guardian_id: ids.aunt },
    ]);
  }, 90_000);

  afterAll(async () => {
    if (!db) return;
    await db.from("whatsapp_pending").delete().in("phone", [PHONE, PHONE2, PHONE3]);
    if (ids.school) await db.from("schools").delete().eq("id", ids.school);
  });

  it("asks parents at the chase time, once, instead of the plain absence alert", async () => {
    expect(await rpc("queue_absence_chase", "08:10")).toBe(0);
    expect(await rpc("queue_absence_chase", "08:15")).toBe(4);
    expect(await rpc("queue_absence_chase", "08:30")).toBe(0);
    const { data: msgs } = await db.from("sms_logs").select("message, vars, phone").eq("school_id", ids.school).eq("type", "absence_chase");
    expect(msgs).toHaveLength(4);
    const ada = msgs!.find((m) => (m.vars as Record<string, string>)["1"] === "Ada")!;
    expect(ada.phone).toBe(PHONE);
    expect(ada.message).toMatch(/Is Ada coming to school today\? Please reply 1 Sick, 2 Running late, 3 Travelling or 4 Other\./);
    expect((await reply(ids.ada)).status).toBe("asked");
    expect(await rpc("queue_absence_alerts", "09:30")).toBe(0);
  });

  it("logs a named reply for that child only, and running late is not an excused day", async () => {
    const r = await answer(db, PHONE, "Tobi is running late, traffic", at("08:40"));
    expect(r.command).toBe("chase");
    expect(r.reply).toContain("expect Tobi a little later");
    expect(await reply(ids.tobi)).toMatchObject({ status: "answered", reason: "late", guardian_id: ids.mum });
    expect(await excusal(ids.tobi)).toBeUndefined();
    expect((await reply(ids.ada)).status).toBe("asked");
  });

  it("a bare 1 answers the rest: sick, excused on the register", async () => {
    const r = await answer(db, PHONE, "1", at("08:45"));
    expect(r.reply).toContain("Ada is sick today");
    expect(await reply(ids.ada)).toMatchObject({ status: "answered", reason: "sick" });
    expect(await excusal(ids.ada)).toBe("Sick (parent replied to the absence check)");
    // Answered: the next "1" is the menu's attendance again.
    expect((await answer(db, PHONE, "1", at("08:50"))).command).toBe("attendance");
  });

  it("4 Other asks why and keeps the next message as the note", async () => {
    const r = await answer(db, PHONE3, "4", at("08:50"));
    expect(r.reply).toContain("reply with a few words");
    const r2 = await answer(db, PHONE3, "Family wedding in Enugu", at("08:52"));
    expect(r2.reply).toContain("passed that on");
    expect(await reply(ids.dayo)).toMatchObject({ status: "answered", reason: "other", note: "Family wedding in Enugu" });
    expect(await excusal(ids.dayo)).toBe("Other (parent replied to the absence check): Family wedding in Enugu");
  });

  it("no reply by the flag time goes to the office, once", async () => {
    expect(await rpc("flag_absence_chase", "09:59")).toBe(0);
    expect(await rpc("flag_absence_chase", "10:00")).toBe(1);
    expect(await rpc("flag_absence_chase", "10:15")).toBe(0);
    expect((await reply(ids.chidi)).status).toBe("no_reply");
    const { data: notes } = await db.from("notifications").select("message").eq("school_id", ids.school).eq("kind", "absence_chase");
    expect(notes).toHaveLength(1);
    expect(notes![0]!.message).toMatch(/^1 parent hasn't answered the absence check/);
    // A late reply still counts.
    await answer(db, PHONE2, "Chidi has a fever", at("10:30"));
    expect(await reply(ids.chidi)).toMatchObject({ status: "answered", reason: "sick" });
  });

  it("sends the wrap-up at the wrap-up time; WEEKLY and STOP change it", async () => {
    await db.from("attendance").insert({
      school_id: ids.school, holder_type: "student", holder_id: ids.tobi, date: DAY,
      sign_in_at: at("09:10").toISOString(), sign_out_at: at("14:10").toISOString(), picked_up_by: "Aunty Bisi",
    });
    await db.from("alert_settings").update({ wrapup_enabled: true }).eq("school_id", ids.school);
    expect(await rpc("flag_absence_chase", "14:30")).toBe(0);
    expect((await reply(ids.tobi)).status).toBe("answered"); // replied before arriving: stays answered
    expect(await rpc("queue_wrapups", "15:59")).toBe(0);
    expect(await rpc("queue_wrapups", "16:00")).toBe(1);
    expect(await rpc("queue_wrapups", "16:15")).toBe(0);
    const { data: w } = await db.from("sms_logs").select("message, vars").eq("school_id", ids.school).eq("type", "wrapup").single();
    expect(w!.message).toBe(`Tobi at ${(await db.from("schools").select("name").eq("id", ids.school).single()).data!.name} today: arrived 9:10 AM (late), picked up by Aunty Bisi at 2:10 PM.`);

    const weekly = await answer(db, PHONE, "WEEKLY", at("16:20"));
    expect(weekly.command).toBe("wrapup");
    expect((await db.from("guardians").select("wrapup").eq("id", ids.mum).single()).data!.wrapup).toBe("weekly");
    expect(await rpc("queue_wrapups", "16:30")).toBe(1); // Friday: the week for Tobi
    const { data: wk } = await db.from("sms_logs").select("message").eq("school_id", ids.school).eq("type", "wrapup").like("message", "%this week%").single();
    expect(wk!.message).toMatch(/this week: in school 1 of 5 days, late 1 time\.$/);

    expect((await answer(db, PHONE, "STOP", at("16:40"))).reply).toContain("won't get the end-of-day wrap-up");
    expect((await db.from("guardians").select("wrapup").eq("id", ids.mum).single()).data!.wrapup).toBe("off");
  });

  it("staff only: parents and the public can't read the chase", async () => {
    const anon = createClient(url!, anonKey!, { auth: { persistSession: false } });
    const { data } = await anon.from("absence_replies").select("id").eq("school_id", ids.school);
    expect(data ?? []).toHaveLength(0);
  });
});
