/**
 * Pattern alerts against a real Supabase project (throwaway school, cleaned up). Messages are only queued.
 * The nightly job runs for a fixed Friday morning, so it looks at Thursday 14 January 2027.
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/pattern-alerts.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;

const PHONE = `+234700007${String(Math.floor(Math.random() * 1e4)).padStart(4, "0")}`;
const RUN = new Date("2027-01-15T06:00:00+01:00").toISOString();
const ids: Record<string, string> = {};
let db: SupabaseClient;

// School days from Monday 28 December to Thursday 14 January (no holidays set for the test school).
const DAYS: string[] = [];
for (let d = new Date("2026-12-28T12:00:00Z"); d <= new Date("2027-01-14T12:00:00Z"); d.setUTCDate(d.getUTCDate() + 1)) {
  if (d.getUTCDay() > 0 && d.getUTCDay() < 6) DAYS.push(d.toISOString().slice(0, 10));
}

async function ins(table: string, row: Record<string, unknown>) {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}
const job = async () => {
  const { data, error } = await db.rpc("queue_pattern_alerts", { p_now: RUN, p_school: ids.school });
  if (error) throw new Error(error.message);
  return data as number;
};

describe.skipIf(!enabled)("pattern alerts", () => {
  beforeAll(async () => {
    db = createClient(url!, service!, { auth: { persistSession: false } });
    ids.school = await ins("schools", { name: `pattern-test-${Date.now()}`, resumption_time: "07:45", absence_cutoff_time: "09:00", closing_time: "14:00" });
    await db.from("school_features").insert({ school_id: ids.school, feature: "pattern_alerts", enabled: false });
    ids.jss1 = await ins("classes", { school_id: ids.school, name: "JSS1" });
    const kids = { ada: "Ada", late: "Tunde", away: "Bisi" } as const;
    for (const [k, first] of Object.entries(kids)) {
      ids[k] = await ins("students", { school_id: ids.school, admission_no: `P-${k}`, first_name: first, last_name: "Obi", class_id: ids.jss1, created_at: "2026-12-01T00:00:00Z" });
    }
    ids.mum = await ins("guardians", { school_id: ids.school, name: "Ngozi Obi", phone: PHONE });
    await db.from("student_guardians").insert(["ada", "late", "away"].map((k) => ({ school_id: ids.school, student_id: ids[k], guardian_id: ids.mum })));
    const rows = [];
    for (const [i, day] of DAYS.entries()) {
      const thursday = new Date(`${day}T12:00:00Z`).getUTCDay() === 4;
      rows.push({ school_id: ids.school, holder_type: "student", holder_id: ids.ada, date: day, sign_in_at: `${day}T07:30:00+01:00` });
      rows.push({ school_id: ids.school, holder_type: "student", holder_id: ids.late, date: day, sign_in_at: `${day}T${thursday ? "08:05" : "07:30"}:00+01:00` });
      if (i % 5 !== 2) rows.push({ school_id: ids.school, holder_type: "student", holder_id: ids.away, date: day, sign_in_at: `${day}T07:30:00+01:00` });
    }
    const { error } = await db.from("attendance").insert(rows);
    if (error) throw new Error(error.message);
  }, 90_000);

  afterAll(async () => {
    if (db && ids.school) await db.from("schools").delete().eq("id", ids.school);
  });

  it("does nothing when the school doesn't have pattern alerts", async () => {
    expect(await job()).toBe(0);
  });

  it("finds lateness on the same weekday and low attendance this term", async () => {
    await db.from("school_features").update({ enabled: true }).eq("school_id", ids.school).eq("feature", "pattern_alerts");
    expect(await job()).toBe(2);
    const { data } = await db.from("pattern_alerts").select("student_id, rule, period, detail").eq("school_id", ids.school).order("rule");
    expect(data).toEqual([
      { student_id: ids.late, rule: "late_weekday", period: "2027-W02", detail: "has been late the last 3 Thursdays (most recently at 8:05 AM)" },
      // Counted from the guessed term start (1 January): 10 school days, 2 missed.
      { student_id: ids.away, rule: "low_attendance", period: "term:2027-01-01", detail: "has been in school 8 of 10 days this term (80%)" },
    ].sort((a, b) => a.rule.localeCompare(b.rule)));
  });

  it("sends one calm message per parent and a note for the class teacher", async () => {
    const { data: sms } = await db.from("sms_logs").select("student_id, phone, type, message, vars, status").eq("school_id", ids.school).eq("type", "pattern");
    expect(sms).toHaveLength(2);
    const late = sms!.find((s) => s.student_id === ids.late)!;
    expect(late.phone).toBe(PHONE);
    expect(late.message).toMatch(/^Hello from pattern-test-\d+\. We noticed that Tunde has been late the last 3 Thursdays \(most recently at 8:05 AM\)\. Is everything all right\?/);
    expect(late.vars).toEqual({ 1: expect.stringMatching(/^pattern-test-/), 2: "Tunde", 3: "has been late the last 3 Thursdays (most recently at 8:05 AM)" });
    const { data: notes } = await db.from("notifications").select("kind, message, class_id").eq("school_id", ids.school).eq("kind", "pattern");
    expect(notes).toHaveLength(2);
    expect(notes!.every((n) => n.class_id === ids.jss1)).toBe(true);
    expect(notes!.map((n) => n.message)).toContain("Bisi Obi (JSS1) has been in school 8 of 10 days this term (80%). We have let the parents know.");
  });

  it("doesn't repeat, and uses the school's own term start and wording", async () => {
    expect(await job()).toBe(0);
    await db.from("alert_settings").update({ term_start: "2026-12-28", pattern_template: "{school}: {first_name} {detail}." }).eq("school_id", ids.school);
    expect(await job()).toBe(1);
    const { data } = await db.from("pattern_alerts").select("detail").eq("school_id", ids.school).eq("period", "term:2026-12-28").single();
    expect(data!.detail).toBe("has been in school 11 of 14 days this term (78%)");
    const { data: sms } = await db.from("sms_logs").select("message").eq("school_id", ids.school).like("dedupe_key", "%term:2026-12-28%").single();
    expect(sms!.message).toMatch(/^pattern-test-\d+: Bisi has been in school 11 of 14 days this term \(78%\)\.$/);
  });

  it("respects the switches", async () => {
    await db.from("pattern_alerts").delete().eq("school_id", ids.school);
    await db.from("notifications").delete().eq("school_id", ids.school).eq("kind", "pattern");
    await db.from("alert_settings").update({ pattern_late_enabled: false, pattern_attendance_percent: 75 }).eq("school_id", ids.school);
    expect(await job()).toBe(0);
  });
});
