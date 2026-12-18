/**
 * Morning briefing against a real Supabase project: a throwaway school, cleaned up afterwards.
 * Its message allowance is 0, so the outbox never sends what the test queues.
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/briefing.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;

const rnd = () => String(Math.floor(Math.random() * 1e4)).padStart(4, "0");
const DIRECTOR = `+234700003${rnd()}`;
const EXTRA = `+234700005${rnd()}`;
const ids: Record<string, string> = {};
let db: SupabaseClient;
let mod: typeof import("@/lib/briefing-server");

// Monday 18 January 2027 in Lagos (UTC+1); the last school day before it is Friday 15th.
const at = (d: string, t: string) => new Date(`${d}T${t}:00+01:00`);
const MONDAY = "2027-01-18";

async function ins(table: string, row: Record<string, unknown>) {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}
const queued = async () => {
  const { data } = await db.from("sms_logs").select("phone, message, vars, dedupe_key").eq("school_id", ids.school).eq("type", "briefing");
  return data ?? [];
};

describe.skipIf(!enabled)("morning briefing", () => {
  beforeAll(async () => {
    mod = await import("@/lib/briefing-server");
    db = createClient(url!, service!, { auth: { persistSession: false } });
    ids.school = await ins("schools", { name: `briefing-test-${Date.now()}`, timezone: "Africa/Lagos", resumption_time: "07:30" });
    await db.from("alert_settings").upsert({ school_id: ids.school, monthly_allowance: 0 }, { onConflict: "school_id" });
    for (const feature of ["briefing", "fees", "wallet", "missing_child", "teacher_notes", "absence_chase"]) {
      await db.from("school_features").insert({ school_id: ids.school, feature, enabled: true });
    }
    const { error } = await db.from("lesson_settings").upsert({ school_id: ids.school, director_phone: DIRECTOR }, { onConflict: "school_id" });
    if (error) throw new Error(error.message);

    const kid = (n: number) => ins("students", { school_id: ids.school, admission_no: `B-${n}`, first_name: `Kid${n}`, last_name: "Test", created_at: "2027-01-01T08:00:00+01:00" });
    const kids = [await kid(1), await kid(2), await kid(3), await kid(4)];
    await ins("attendance", { school_id: ids.school, holder_type: "student", holder_id: kids[0], date: MONDAY, sign_in_at: at(MONDAY, "07:20").toISOString() });
    await ins("attendance", { school_id: ids.school, holder_type: "student", holder_id: kids[1], date: MONDAY, sign_in_at: at(MONDAY, "07:50").toISOString() });
    await ins("excusals", { school_id: ids.school, student_id: kids[2], date: MONDAY, reason: "Sick" });
    const staff = [await ins("staff", { school_id: ids.school, name: "Mr Okafor" }), await ins("staff", { school_id: ids.school, name: "Mrs Bello" })];
    await ins("attendance", { school_id: ids.school, holder_type: "staff", holder_id: staff[0], date: MONDAY, sign_in_at: at(MONDAY, "07:10").toISOString() });

    for (const [i, when] of [at("2027-01-15", "10:00"), at("2027-01-16", "09:00"), at("2027-01-14", "09:00")].entries()) {
      await db.from("notifications").insert({ school_id: ids.school, kind: "unknown_card", message: "Unknown card", dedupe_key: `briefing-test:${ids.school}:${i}`, created_at: when.toISOString() });
    }

    ids.term = await ins("fee_terms", { school_id: ids.school, name: "Second Term", due_on: "2027-02-01" });
    await ins("fee_items", { school_id: ids.school, term_id: ids.term, class_id: null, kind: "tuition", label: "Tuition", amount_kobo: 10_000_000 });
    await db.rpc("fee_issue_bills", { p_term: ids.term, p_actor: null });
    const { data: bill } = await db.from("fee_bills").select("id, student_id").eq("student_id", kids[0]).single();
    await ins("fee_payments", { school_id: ids.school, bill_id: bill!.id, student_id: bill!.student_id, method: "cash", reference: `cash-briefing-${Date.now()}`,
      amount_kobo: 2_500_000, status: "paid", paid_at: at("2027-01-15", "11:00").toISOString() });
  }, 120_000);

  afterAll(async () => {
    if (db && ids.school) await db.from("schools").delete().eq("id", ids.school);
  }, 90_000);

  it("counts today's attendance and everything since the last school day", async () => {
    const { data, error } = await db.rpc("briefing_numbers", { p_school: ids.school, p_now: at(MONDAY, "08:31").toISOString() });
    if (error) throw new Error(error.message);
    expect(data).toMatchObject({
      today: MONDAY, since: "2027-01-15",
      attendance: { students: 4, in: 2, late: 1, excused: 1, staff: 2, staff_in: 1 },
      issues: { kinds: { unknown_card: 2 } }, // Friday and Saturday count; Thursday's doesn't
      money: { fees_office: 2_500_000, fees_online: 0, fees_owing: 37_500_000 },
    });
  });

  it("queues once at the time, to the director and the extra number, never before or twice", async () => {
    await db.from("briefing_settings").upsert({ school_id: ids.school, extra_phones: [EXTRA] }, { onConflict: "school_id" });
    expect(await mod.queueDueBriefings(db, at(MONDAY, "08:29"), ids.school)).toEqual({ schools: 0, messages: 0 });
    expect(await mod.queueDueBriefings(db, at(MONDAY, "08:31"), ids.school)).toEqual({ schools: 1, messages: 2 });
    expect(await mod.queueDueBriefings(db, at(MONDAY, "08:33"), ids.school)).toEqual({ schools: 0, messages: 0 });
    const rows = await queued();
    expect(rows.map((r) => r.phone).sort()).toEqual([DIRECTOR, EXTRA].sort());
    const v = rows[0]!.vars as Record<string, string>;
    expect(v["2"]).toBe("Monday 18 January");
    expect(v["3"]).toBe("2 of 4 children in, 1 late, 1 reported absent, 1 not in yet; staff 1 of 2 in.");
    expect(v["4"]).toContain("Since Friday: 2 unknown cards tapped.");
    expect(v["4"]).toContain("fees received ₦25,000");
    expect(rows[0]!.message).not.toMatch(/Kid\d/); // counts only, no names
  });

  it("skips holidays and weekends unless asked, and schools without the feature", async () => {
    await db.from("school_calendar").insert({ school_id: ids.school, date: "2027-01-19", is_holiday: true, note: "Test holiday" });
    expect((await mod.queueDueBriefings(db, at("2027-01-19", "08:31"), ids.school)).messages).toBe(0);
    expect((await mod.queueDueBriefings(db, at("2027-01-23", "08:31"), ids.school)).messages).toBe(0); // Saturday
    await db.from("briefing_settings").update({ weekends: true }).eq("school_id", ids.school);
    expect((await mod.queueDueBriefings(db, at("2027-01-23", "08:31"), ids.school)).messages).toBe(2);
    await db.from("school_features").update({ enabled: false }).eq("school_id", ids.school).eq("feature", "briefing");
    expect((await mod.queueDueBriefings(db, at("2027-01-20", "08:31"), ids.school)).messages).toBe(0);
  });

  it("a test briefing goes now, without stopping the day's real one", async () => {
    expect(await mod.queueBriefing(db, ids.school, { test: true, now: at("2027-01-20", "07:00") })).toBe(2);
    const { data } = await db.from("briefing_settings").select("last_sent_on").eq("school_id", ids.school).single();
    expect(data?.last_sent_on).toBe("2027-01-23");
  });

  it("signed-out visitors can't read the settings", async () => {
    const anon = createClient(url!, anonKey!, { auth: { persistSession: false } });
    expect((await anon.from("briefing_settings").select("school_id").eq("school_id", ids.school)).data ?? []).toEqual([]);
    expect((await anon.rpc("briefing_numbers", { p_school: ids.school })).error).not.toBeNull();
  });
});
