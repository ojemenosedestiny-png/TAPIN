/**
 * Connected portal against a real Supabase project (throwaway schools and users, cleaned up). No request goes to a
 * real portal: sending uses a fake fetch, and everything is limited to the test schools.
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/connected-portal.test.ts
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { processPortalDeliveries, queuePortalTap, requeuePortalDeliveries } from "@/lib/portal-link";
import { verifyStandardWebhook } from "@/lib/standard-webhooks";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anon && !!service;

const tag = `cportal-test-${Date.now()}`;
const password = `T3st-${randomUUID()}`;
const ids: Record<string, string> = {};
const users: string[] = [];
let db: SupabaseClient;
const DAY = "2027-01-13"; // a Wednesday after the test students were added
const lagos = (hhmm: string) => new Date(`${DAY}T${hhmm}:00+01:00`);
type Call = [string, RequestInit];

async function makeUser(email: string, role: "school_admin" | "teacher", schoolId: string) {
  const { data, error } = await db.auth.admin.createUser({ email, password, email_confirm: true });
  if (error || !data.user) throw error ?? new Error("createUser failed");
  users.push(data.user.id);
  const { error: e2 } = await db.from("users").insert({ id: data.user.id, school_id: schoolId, name: email, email, role });
  if (e2) throw e2;
}
async function signIn(email: string) {
  const c = createClient(url!, anon!, { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await c.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return c;
}
const deliveries = async (school: string, event?: string) => {
  let q = db.from("portal_deliveries").select("id, event, event_key, status, payload, student_id").eq("school_id", school).order("id");
  if (event) q = q.eq("event", event);
  return (await q).data ?? [];
};
const setEvents = (school: string, events: string[]) => db.from("portal_links").update({ events }).eq("school_id", school);
const tap = async (school: string, student: string, uid: string, result: "signed_in" | "signed_out") => {
  const { data, error } = await db.from("tap_events").insert({ school_id: school, uid, holder_type: "student", holder_id: student, result, tapped_at: new Date().toISOString() }).select("id").single();
  if (error) throw error;
  return data.id as number;
};
const ok = (result = "recorded") => vi.fn(async () => new Response(JSON.stringify({ ok: true, result, message: null }), { status: 200 })) as unknown as typeof fetch;

describe.skipIf(!enabled)("connected portal", () => {
  let adminA: SupabaseClient;
  let teacherA: SupabaseClient;

  beforeAll(async () => {
    db = createClient(url!, service!, { auth: { persistSession: false } });
    for (const k of ["A", "B"]) {
      const { data, error } = await db.from("schools").insert({ name: `${tag} School ${k}`, plan: "standard" }).select("id").single();
      if (error) throw error;
      ids[k] = data.id as string;
      const { error: e } = await db.from("portal_links").insert({ school_id: data.id, url: `https://portal-${k.toLowerCase()}.example.com/api/kiosk/tap`, api_key: `nwek_secret_${k}_${randomUUID()}`, key_tail: "abcd" });
      if (e) throw e;
      const { data: st, error: se } = await db.from("students").insert([
        { school_id: data.id, admission_no: `${k}-1`, first_name: "Ada", last_name: "Obi" },
        { school_id: data.id, admission_no: `${k}-2`, first_name: "Tobi", last_name: "Ade" },
        { school_id: data.id, admission_no: `${k}-3`, first_name: "Kemi", last_name: "Bello" },
      ]).select("id, admission_no");
      if (se) throw se;
      for (const s of st!) ids[`${k}${(s.admission_no as string).slice(-1)}`] = s.id as string;
      const { error: ce } = await db.from("cards").insert({ school_id: data.id, uid: `04${k}${String(Date.now() % 1e8).padStart(8, "0")}`, holder_type: "student", holder_id: ids[`${k}1`] });
      if (ce) throw ce;
    }
    await makeUser(`${tag}-admin@example.com`, "school_admin", ids.A!);
    await makeUser(`${tag}-teacher@example.com`, "teacher", ids.A!);
    adminA = await signIn(`${tag}-admin@example.com`);
    teacherA = await signIn(`${tag}-teacher@example.com`);
  }, 90_000);

  afterAll(async () => {
    if (!db) return;
    for (const k of ["A", "B"]) if (ids[k]) await db.from("schools").delete().eq("id", ids[k]);
    for (const u of users) await db.auth.admin.deleteUser(u);
  });

  const cardOf = async (student: string) => (await db.from("cards").select("uid").eq("holder_id", student).single()).data!.uid as string;

  it("gives each link a signing secret, readable by the server only", async () => {
    const { data } = await db.from("portal_links").select("events, signing_secret").eq("school_id", ids.A!).single();
    expect(data!.events).toEqual(["arrival"]);
    expect(data!.signing_secret).toMatch(/^whsec_/);
    const mine = await adminA.from("portal_links").select("school_id, events");
    expect(mine.error).toBeNull();
    expect(mine.data).toEqual([{ school_id: ids.A, events: ["arrival"] }]);
    const secret = await adminA.from("portal_links").select("signing_secret");
    expect(secret.data).toBeNull();
    expect(secret.error).not.toBeNull();
    expect((await teacherA.from("portal_links").select("school_id")).data ?? []).toHaveLength(0);
  });

  it("sends only what the school ticked: departures don't queue while only arrivals are on", async () => {
    await tap(ids.A!, ids.A1!, await cardOf(ids.A1!), "signed_out");
    expect(await deliveries(ids.A!, "departure")).toHaveLength(0);
  });

  it("queues a departure once, and sends it signed to the event address", async () => {
    await setEvents(ids.A!, ["arrival", "departure", "absent", "pickup"]);
    const uid = await cardOf(ids.A1!);
    const tapId = await tap(ids.A!, ids.A1!, uid, "signed_out");
    const rows = await deliveries(ids.A!, "departure");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.event_key).toBe(`departure:${tapId}`);
    expect(rows[0]!.payload).toMatchObject({ event: "departure", eventId: `tapin-departure-${tapId}`, cardId: uid, details: {} });
    // A sign-in is not a departure.
    await tap(ids.A!, ids.A1!, uid, "signed_in");
    expect(await deliveries(ids.A!, "departure")).toHaveLength(1);

    const f = ok();
    const r = await processPortalDeliveries(db, { schoolId: ids.A, fetchImpl: f });
    expect(r.sent).toBe(1);
    const [to, init] = (f as unknown as { mock: { calls: Call[] } }).mock.calls[0]!;
    expect(to).toBe("https://portal-a.example.com/api/kiosk/event");
    const h = init.headers as Record<string, string>;
    const { data: link } = await db.from("portal_links").select("signing_secret").eq("school_id", ids.A!).single();
    expect(verifyStandardWebhook({ secret: link!.signing_secret as string, id: h["webhook-id"]!, timestamp: h["webhook-timestamp"]!, signature: h["webhook-signature"]!, body: init.body as string })).toBe(true);
    expect((await deliveries(ids.A!, "departure"))[0]!.status).toBe("sent");
  });

  it("sends a pickup with how and the relationship only, never a name or phone number", async () => {
    const { data: person, error } = await db.from("pickup_people").insert({ school_id: ids.A, name: "Ngozi Obi", phone: "+2348011111111", relationship: "Mother", status: "active" }).select("id").single();
    if (error) throw error;
    const { error: pe } = await db.from("pickup_events").insert({ school_id: ids.A, kind: "picked_up", student_id: ids.A1, person_id: person.id, picker_name: "Ngozi Obi" });
    if (pe) throw pe;
    await db.from("pickup_events").insert({ school_id: ids.A, kind: "not_authorised", student_id: ids.A1, person_id: person.id, picker_name: "Ngozi Obi" });
    const rows = await deliveries(ids.A!, "pickup");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.payload.details).toEqual({ method: "approved_person", relationship: "Mother" });
    const text = JSON.stringify(rows[0]!.payload);
    expect(text).not.toContain("Ngozi");
    expect(text).not.toContain("801111");
  });

  it("queues absences after the cut-off, once each, skipping present and excused children, by admission number", async () => {
    await db.from("portal_links").update({ match_by: "admission" }).eq("school_id", ids.A!);
    await db.from("attendance").insert({ school_id: ids.A, holder_type: "student", holder_id: ids.A1, date: DAY, sign_in_at: lagos("07:40").toISOString() });
    await db.from("excusals").insert({ school_id: ids.A, student_id: ids.A2, date: DAY, reason: "Sick note" });
    const early = await db.rpc("queue_portal_absences", { p_now: lagos("06:30").toISOString(), p_school: ids.A });
    expect(early.error).toBeNull();
    expect(early.data).toBe(0);
    const late = await db.rpc("queue_portal_absences", { p_now: lagos("11:00").toISOString(), p_school: ids.A });
    expect(late.data).toBe(1);
    const again = await db.rpc("queue_portal_absences", { p_now: lagos("11:02").toISOString(), p_school: ids.A });
    expect(again.data).toBe(0);
    const rows = await deliveries(ids.A!, "absent");
    expect(rows.map((r) => r.student_id)).toEqual([ids.A3]);
    expect(rows[0]!.payload).toMatchObject({ event: "absent", studentId: "A-3", details: { date: DAY } });
  });

  it("keeps the schools apart", async () => {
    await setEvents(ids.B!, ["arrival", "departure"]);
    await tap(ids.B!, ids.B1!, await cardOf(ids.B1!), "signed_out");
    expect(await deliveries(ids.B!, "departure")).toHaveLength(1);
    const seen = (await adminA.from("portal_deliveries").select("school_id")).data ?? [];
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((r) => r.school_id === ids.A)).toBe(true);
    expect((await teacherA.from("portal_deliveries").select("id")).data ?? []).toHaveLength(0);
    // A tap in B never lands in A's queue, and A's run never sends B's.
    const f = ok();
    await processPortalDeliveries(db, { schoolId: ids.A, fetchImpl: f });
    for (const [to] of (f as unknown as { mock: { calls: Call[] } }).mock.calls) expect(to).toContain("portal-a.example.com");
  });

  it("sends rejected ones again on request", async () => {
    const reject = vi.fn(async () => new Response(JSON.stringify({ ok: false, result: "unknown_student", message: "No student with that ID." }), { status: 200 })) as unknown as typeof fetch;
    await tap(ids.A!, ids.A3!, "no-card", "signed_out"); // queued by admission number now
    await processPortalDeliveries(db, { schoolId: ids.A, fetchImpl: reject });
    const rejected = (await deliveries(ids.A!)).filter((r) => r.status === "rejected").length;
    expect(rejected).toBeGreaterThan(0);
    expect(await requeuePortalDeliveries(db, ids.A!)).toBe(rejected);
    const r = await processPortalDeliveries(db, { schoolId: ids.A, fetchImpl: ok() });
    expect(r.sent).toBe(rejected);
  });

  it("module off: nothing queued, nothing sent, nothing visible", async () => {
    const { error } = await db.from("school_modules").upsert({ school_id: ids.A, module: "connected_portal", enabled: false });
    expect(error).toBeNull();
    await db.from("portal_links").update({ match_by: "card" }).eq("school_id", ids.A!);
    const before = (await deliveries(ids.A!)).length;
    await tap(ids.A!, ids.A1!, await cardOf(ids.A1!), "signed_out");
    expect(await queuePortalTap(db, { schoolId: ids.A!, studentId: ids.A1!, tapEventId: Math.floor(Math.random() * 1e12) + 3e12, cardUid: "04X", admissionNo: "A-1", tappedAt: new Date() })).toBe(false);
    expect((await deliveries(ids.A!)).length).toBe(before);
    expect((await adminA.from("portal_links").select("school_id")).data ?? []).toHaveLength(0);
    expect((await adminA.from("portal_deliveries").select("id")).data ?? []).toHaveLength(0);
    // Anything still waiting is not sent.
    await db.from("portal_deliveries").update({ status: "pending", next_at: new Date(Date.now() - 1000).toISOString() }).eq("school_id", ids.A!).eq("event", "pickup");
    const f = ok();
    const r = await processPortalDeliveries(db, { schoolId: ids.A, fetchImpl: f });
    expect((f as unknown as { mock: { calls: Call[] } }).mock.calls).toHaveLength(0);
    expect(r.failed).toBeGreaterThan(0);
  });
});
