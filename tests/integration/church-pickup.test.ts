/**
 * TapIn for Churches, phase 3 (pickup), against a real Supabase project: throwaway churches, cleaned up.
 * The phones are impossible numbers, sign-in codes go to a pretend sender, and every queued message is marked skipped.
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/church-pickup.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { PROFILE_COLUMNS } from "@/lib/auth/roles";
import { askPickup, releaseChildren, signInWorker, signOutWorker, type Ask } from "@/lib/church-pickup-server";
import { checkIn, deskStatus } from "@/lib/church-desk-server";
import type { PickupOffer } from "@/lib/church-pickup";
import type { KioskDevice } from "@/lib/kiosk-auth";
import { hashPin } from "@/lib/emergency";
import { QR_PASS_PREFIX, hashPickupCode, hashQrToken, newQrToken } from "@/lib/pickup";
import { issuePass } from "@/lib/church-pass-server";
import { deskData } from "@/lib/church-desk-server";
import { hashLimitKey } from "@/lib/rate-limit-shared";
import { answer } from "@/lib/whatsapp-assistant-server";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;

const tag = `pickup-${Date.now()}`;
const pw = `Ch-${randomUUID()}A1`;
const logins: string[] = [];
const schools: string[] = [];
const as: Record<string, SupabaseClient> = {};
let db: SupabaseClient;
let device: KioskDevice, device2: KioskDevice;
let svc = "", date = "", worker = "", staff = "", usher = "";
const hex = Date.now().toString(16).toUpperCase().slice(-8);
const uid = (n: number) => `04${hex}${String(n).padStart(4, "0")}`;
// Impossible numbers, but shaped like real ones, because the desk checks the shape.
const typed = (n: number) => `0700000${String(n).padStart(4, "0")}`;
const phone = (n: number) => `+234${typed(n).slice(1)}`;
const fam: Record<string, { id: string; person: string; n: number; kids: Record<string, string> }> = {};

async function ins(table: string, row: Record<string, unknown>) {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}
const quiet = () => db.from("sms_logs").update({ status: "skipped" }).eq("school_id", schools[0]!).eq("status", "queued");
async function addFamily(name: string, n: number, kids: string[]) {
  const { data, error } = await db.rpc("church_register_family", {
    p_school: schools[0], p_source: "desk", p_actor: null, p_signup: null,
    p_family: { family_name: name, first_timer: false, parents: [{ name: `Ngozi ${name}`, phone: phone(n), relationship: "Mother" }], children: kids.map((k) => ({ first_name: k, last_name: name, date_of_birth: "2019-01-05", photo_ok: false })) },
  });
  if (error) throw new Error(error.message);
  const { data: g } = await db.from("guardians").select("id").eq("family_id", data).single();
  const { data: p } = await db.from("pickup_people").update({ card_uid: uid(n) }).eq("guardian_id", g!.id).select("id").single();
  const { data: s } = await db.from("students").select("id, first_name").eq("family_id", data);
  fam[name] = { id: data as string, person: p!.id, n, kids: Object.fromEntries(s!.map((x) => [x.first_name, x.id])) };
}
async function bring(name: string, kids: string[], code: string) {
  const out = await checkIn(db, device.school, device.id, {
    service_id: svc, date, uid: uid(fam[name]!.n), at: new Date().toISOString(), printed: false,
    items: kids.map((k) => ({ child_id: fam[name]!.kids[k]!, client_id: randomUUID(), code })),
  }, new Date());
  await quiet();
  if (out.result !== "ok") throw new Error(out.result);
  return out.children[0]!.code!;
}
const sent: { phone: string; otp: string }[] = [];
const ask = (a: Ask, d = device, w = worker) => askPickup(db as never, d, w, a, async (p, otp) => { sent.push({ phone: p, otp }); return true; });
const card = (name: string) => ask({ by: "card", uid: uid(fam[name]!.n) });
async function offer(p: ReturnType<typeof ask>): Promise<PickupOffer> {
  const a = await p;
  if (a.result !== "offer") throw new Error(JSON.stringify(a));
  return a.offer;
}
async function release(o: PickupOffer, over: { offline?: boolean; code?: string; uid?: string; pickup?: string | null; worker?: string; kids?: string[] } = {}) {
  const items = o.children.filter((c) => !over.kids || over.kids.includes(c.first)).map((c) => ({ child_id: c.id, code: over.code ?? c.code }));
  return releaseChildren(db as never, device, { worker: over.worker ?? worker, pickup: over.pickup === undefined ? o.id : over.pickup, uid: over.uid ?? null, at: new Date().toISOString(), offline: over.offline ?? false, items }, new Date());
}
const states = (r: Awaited<ReturnType<typeof release>>) => (r.result === "ok" ? r.children.map((c) => c.state) : r.result);
const inside = async (name: string) => (await db.from("church_checkins").select("child_id").eq("family_id", fam[name]!.id).is("released_at", null)).data!.length;

describe.skipIf(!enabled)("TapIn for Churches: pickup", () => {
  beforeAll(async () => {
    db = createClient(url!, service!, { auth: { persistSession: false } });
    for (const n of ["", "-other"]) schools.push(await ins("schools", { name: `${tag}${n}`, kind: "church", plan: "basic" }));
    for (const [who, school] of [["admin", schools[0]], ["stranger", schools[1]]] as const) {
      const email = `${tag}-${who}@example.com`;
      const { data } = await db.auth.admin.createUser({ email, password: pw, email_confirm: true });
      logins.push(data.user!.id);
      await db.from("users").insert({ id: data.user!.id, email, name: who, role: "school_admin", school_id: school });
      as[who] = createClient(url!, anonKey!, { auth: { persistSession: false } });
      const { error } = await as[who]!.auth.signInWithPassword({ email, password: pw });
      if (error) throw new Error(error.message);
    }
    date = new Date(Date.now() + 3600_000).toISOString().slice(0, 10); // Lagos
    svc = await ins("services", { school_id: schools[0], name: "First service", on_date: date, checkin_opens_at: "00:00", starts_at: "00:01", ends_at: "23:59" });
    const h = (n: number) => new Date(Date.now() + n * 3600_000).toISOString();
    await ins("service_sessions", { school_id: schools[0], service_id: svc, name: "First service", date, opens_at: h(-1), starts_at: h(-0.5), ends_at: h(2) });
    const dev = async (name: string): Promise<KioskDevice> => ({
      id: await ins("devices", { school_id: schools[0], name, token_hash: randomUUID() }), name, vendorId: null, classId: null, sharedRoom: false, classroomId: null, boardChannel: null,
      school: { id: schools[0]!, name: tag, logo_url: null, timezone: "Africa/Lagos", resumption_time: "08:00", closing_time: "14:00", kind: "church" },
    });
    [device, device2] = [await dev("Desk 1"), await dev("Desk 2")];
    staff = await ins("staff", { school_id: schools[0], name: "Grace Worker" });
    usher = await ins("staff", { school_id: schools[0], name: "Paul Usher" });
    for (const [s, n] of [[staff, 91], [usher, 92]] as const) {
      await ins("cards", { school_id: schools[0], uid: uid(n), holder_type: "staff", holder_id: s, status: "active" });
      await db.from("staff_pins").insert({ staff_id: s, school_id: schools[0], pin_hash: hashPin("4826") });
    }
    const { error } = await db.from("church_workers").insert({ staff_id: staff, school_id: schools[0] });
    if (error) throw new Error(error.message);
    await addFamily("Okafor", 1, ["Ada", "Tobi"]);
    await addFamily("Bello", 2, ["Musa"]);
  });
  afterAll(async () => {
    if (!db) return;
    await db.from("whatsapp_pending").delete().eq("phone", phone(1));
    for (const id of schools) await db.from("schools").delete().eq("id", id);
    for (const id of logins) await db.auth.admin.deleteUser(id);
  });

  it("logins still find their church (a new link between staff and schools must not confuse them)", async () => {
    const { data, error } = await as.admin!.from("users").select(PROFILE_COLUMNS).eq("id", logins[0]!).single();
    expect([error, (data as unknown as { school_id: string }).school_id]).toEqual([null, schools[0]]);
  });

  it("only a children's church worker, with their own PIN, can sign in", async () => {
    expect((await signInWorker(db as never, device, uid(92), "4826")).result).toBe("no"); // an usher
    expect((await signInWorker(db as never, device, uid(1), undefined)).result).toBe("no"); // a parent's card
    expect((await signInWorker(db as never, device, uid(91), undefined)).result).toBe("pin");
    const wrong = await signInWorker(db as never, device, uid(91), "1111");
    expect(wrong).toMatchObject({ result: "pin", error: "Wrong PIN. 4 tries left." });
    const ok = await signInWorker(db as never, device, uid(91), "4826");
    if (ok.result !== "ok") throw new Error(JSON.stringify(ok));
    worker = ok.worker.id;
    expect(ok.worker.first).toBe("Grace");
  });

  it("a card shows its own children with today's code; a wrong band isn't released; a right one is, and the parent is told", async () => {
    const code = await bring("Okafor", ["Ada", "Tobi"], "A12");
    const o = await offer(card("Okafor"));
    expect(o.children.map((c) => [c.first, c.code])).toEqual([["Ada", code], ["Tobi", code]]);
    expect(states(await release(o, { code: code === "A99" ? "A98" : "A99" }))).toEqual(["wrong_code", "wrong_code"]);
    expect(await inside("Okafor")).toBe(2);
    expect(states(await release(o, { kids: ["Ada"] }))).toEqual(["released"]);
    const { data: sms } = await db.from("sms_logs").select("type, vars, phone").eq("school_id", schools[0]!).eq("type", "church_pickup");
    await quiet();
    expect(sms).toEqual([{ type: "church_pickup", phone: phone(1), vars: { "1": "Ada", "2": "Ngozi Okafor", "3": expect.stringMatching(/\d/) } }]);
    expect(states(await release(o, { kids: ["Ada"] }))).toEqual(["again"]);
    const st = await deskStatus(db, device.school);
    expect(st.in.map((r) => r.child)).toEqual([fam.Okafor!.kids.Tobi]);
  });

  it("another family, an unknown card and a blocked card get Do not release, and the church is told", async () => {
    expect(await card("Bello")).toEqual({ result: "refused", reason: "not_linked" });
    expect(await ask({ by: "card", uid: uid(77) })).toEqual({ result: "refused", reason: "unknown" });
    await db.from("pickup_people").update({ card_blocked: true }).eq("id", fam.Okafor!.person);
    expect(await card("Okafor")).toEqual({ result: "refused", reason: "blocked" });
    await db.from("pickup_people").update({ card_blocked: false }).eq("id", fam.Okafor!.person);
    const o = await offer(card("Okafor"));
    expect(await ask({ by: "mismatch", pickup: o.id, uid: null })).toEqual({ result: "refused", reason: "mismatch" });
    expect(states(await release(o))).toBe("expired"); // that pickup is over
    const { data: notes } = await db.from("notifications").select("message").eq("school_id", schools[0]!).eq("kind", "pickup_denied");
    expect(notes).toHaveLength(4);
    const { data: audit } = await db.from("church_audit").select("action").eq("school_id", schools[0]!).like("action", "refused.%").order("id");
    expect(audit!.map((a) => a.action)).toEqual(["refused.not_linked", "refused.unknown", "refused.blocked", "refused.mismatch"]);
    expect(await inside("Okafor")).toBe(1);
  });

  it("forgot their card: a code to the phone on their own record, and nobody else's", async () => {
    expect(await ask({ by: "phone", phone: typed(55) })).toMatchObject({ result: "invalid" });
    const a = await ask({ by: "phone", phone: typed(1) });
    if (a.result !== "sent") throw new Error(JSON.stringify(a));
    expect(sent.at(-1)!.phone).toBe(phone(1));
    const otp = sent.at(-1)!.otp;
    expect(await ask({ by: "otp", pickup: a.pickup, otp: otp === "000000" ? "000001" : "000000" })).toMatchObject({ result: "invalid" });
    const o = await offer(ask({ by: "otp", pickup: a.pickup, otp }));
    expect(o.children.map((c) => c.first)).toEqual(["Tobi"]);
    expect(states(await release(o))).toEqual(["released"]);
    await quiet();
    expect(await card("Okafor")).toMatchObject({ result: "collected", by: "Ngozi Okafor" });
    const { data: rows } = await db.from("church_pickups").select("otp_hash").eq("id", a.pickup).single();
    expect(rows!.otp_hash).toBeNull();
  });

  it("an approved collector's QR pass reaches only the children linked to them", async () => {
    await bring("Okafor", ["Ada", "Tobi"], "A13");
    const token = newQrToken();
    const aunt = await ins("pickup_people", { school_id: schools[0], name: "Aunt Bisi", status: "active", qr_token_hash: hashQrToken(token) });
    await db.from("pickup_people_students").insert({ person_id: aunt, student_id: fam.Okafor!.kids.Ada, school_id: schools[0] });
    const o = await offer(ask({ by: "qr", text: `${QR_PASS_PREFIX}${token}` }));
    expect([o.name, o.children.map((c) => c.first)]).toEqual(["Aunt Bisi", ["Ada"]]);
    expect(await ask({ by: "qr", text: `${QR_PASS_PREFIX}${newQrToken()}` })).toEqual({ result: "refused", reason: "unknown" });
    await db.from("pickup_people").update({ status: "revoked" }).eq("id", aunt);
    expect(states(await release(o))).toBe("refused"); // stopped between the scan and Release
    expect(await ask({ by: "qr", text: `${QR_PASS_PREFIX}${token}` })).toEqual({ result: "refused", reason: "stopped" });
  });

  it("someone else: the parent replies 6 on WhatsApp, and the code works once", async () => {
    await db.from("rate_limits").delete().eq("key", hashLimitKey(`wa-code:${phone(1)}`)); // three a day, and tests run more often
    expect((await answer(db, phone(1), "hello")).reply).toMatch(/Reply 6/);
    const q = await answer(db, phone(1), "6");
    expect(q.reply).toMatch(/Which child/);
    const r = await answer(db, phone(1), "1"); // Ada
    expect([r.command, r.schoolId]).toEqual(["code", schools[0]]);
    const code = r.reply!.match(/\*(\d{3}) (\d{3})\*/)!.slice(1).join("");
    expect(r.reply).toMatch(/children's church pickup desk/);
    const o = await offer(ask({ by: "code", code }));
    expect([o.method, o.children.map((c) => c.first)]).toEqual(["code", ["Ada"]]);
    expect(states(await release(o))).toEqual(["released"]);
    const { data: sms } = await db.from("sms_logs").select("vars").eq("school_id", schools[0]!).eq("type", "church_pickup").order("created_at", { ascending: false }).limit(1).single();
    await quiet();
    expect((sms!.vars as Record<string, string>)["2"]).toBe("someone with your one-day code");
    expect(await ask({ by: "code", code })).toMatchObject({ result: "invalid" });
  });

  it("a parent at a school and a church gets two separate chats: the school menu never lists church children", async () => {
    const school = await ins("schools", { name: `${tag}-school`, kind: "school", plan: "basic" });
    schools.push(school);
    const kid = await ins("students", { school_id: school, admission_no: "S-1", first_name: "Kemi", last_name: "Okafor" });
    const g = await ins("guardians", { school_id: school, name: "Ngozi Okafor", phone: phone(1) });
    await db.from("student_guardians").insert({ school_id: school, student_id: kid, guardian_id: g });
    await db.from("whatsapp_pending").delete().eq("phone", phone(1));
    await db.from("rate_limits").delete().eq("key", hashLimitKey(`wa-code:${phone(1)}`));
    const menu = (await answer(db, phone(1), "hello")).reply!;
    expect(menu).toMatch(/1 Today's attendance/);
    expect(menu).toContain(`For ${tag}, reply *CHURCH*.`);
    // The school's code question lists only the school child: no question at all, one child.
    const s = await answer(db, phone(1), "6");
    expect([s.command, s.schoolId]).toEqual(["code", school]);
    expect(s.reply).not.toMatch(/Ada|Tobi/);
    await db.from("sms_logs").update({ status: "skipped" }).eq("school_id", school).eq("status", "queued");
    // The church's chat lists only church children.
    const c = await answer(db, phone(1), "church");
    expect(c.reply).toMatch(/CHURCH 6/);
    expect(c.reply).toMatch(/For school, reply 0/);
    const q = await answer(db, phone(1), "church 6");
    expect(q.reply).toMatch(/Which child/);
    expect(q.reply).not.toMatch(/Kemi/);
    // Back to school with 0 leaves the church question.
    expect((await answer(db, phone(1), "0")).reply).toMatch(/1 Today's attendance/);
    expect((await answer(db, phone(1), "church 6")).reply).toMatch(/Which child/);
    const r = await answer(db, phone(1), "2"); // Tobi
    expect([r.command, r.schoolId]).toEqual(["code", schools[0]]);
    await quiet();
    await db.from("schools").delete().eq("id", school);
    schools.pop();
  });

  it("five wrong one-day codes lock code entry on that tablet", async () => {
    await db.from("devices").update({ code_failures: 4 }).eq("id", device.id);
    expect(await ask({ by: "code", code: "000000" })).toMatchObject({ result: "invalid", error: expect.stringMatching(/locked/) });
    await ins("pickup_codes", { school_id: schools[0], code_hash: hashPickupCode(schools[0]!, "123456"), person_name: "Uncle", valid_date: date });
    expect(await ask({ by: "code", code: "123456" })).toMatchObject({ error: expect.stringMatching(/locked/) });
  });

  it("a release made with no internet is kept, once", async () => {
    const o = await offer(card("Okafor")); // Tobi
    expect(states(await release(o, { offline: true, pickup: null, uid: uid(1) }))).toEqual(["released"]);
    expect(states(await release(o, { offline: true, pickup: null, uid: uid(1) }))).not.toEqual(["released"]);
    await quiet();
    expect(await inside("Okafor")).toBe(0);
  });

  it("another tablet, a worker taken off the list, and one who has finished can't release", async () => {
    expect(await ask({ by: "card", uid: uid(1) }, device2)).toEqual({ result: "signed_out" });
    await db.from("church_workers").delete().eq("staff_id", staff);
    expect(await card("Okafor")).toEqual({ result: "signed_out" });
    await db.from("church_workers").insert({ staff_id: staff, school_id: schools[0] });
    expect((await card("Okafor")).result).not.toBe("signed_out");
    await signOutWorker(db as never, device, worker);
    expect(await card("Okafor")).toEqual({ result: "signed_out" });
  });

  it("a church sees only its own, and no login can release a child or read a pickup", async () => {
    expect((await as.admin!.from("church_workers").select("staff_id")).data).toHaveLength(1);
    expect((await as.stranger!.from("church_workers").select("staff_id")).data).toHaveLength(0);
    for (const t of ["church_worker_sessions", "church_pickups"]) expect((await as.admin!.from(t).select("id")).error, t).toBeTruthy();
    expect((await as.admin!.from("church_workers").insert({ staff_id: usher, school_id: schools[0] })).error).toBeTruthy();
    expect((await as.admin!.rpc("church_release", { p_school: schools[0], p_device: device.id, p_worker: worker, p_pickup: null, p_uid: uid(1), p_at: new Date().toISOString(), p_offline: true, p_items: [] })).error).toBeTruthy();
    const { data } = await as.admin!.from("church_audit").select("action").like("action", "release.%");
    expect(data!.length).toBeGreaterThan(3);
    expect((await db.from("church_audit").delete().eq("school_id", schools[0]!)).error).toBeTruthy();
  });

  it("a first-timer's pass checks in and collects, only their own child, until it ends", async () => {
    await addFamily("Guest", 77, ["Zuri"]);
    const { data: g } = await db.from("guardians").select("id").eq("family_id", fam.Guest!.id).single();
    const give = (schoolId: string) => issuePass(db as never, { schoolId, schoolName: tag, guardianId: g!.id, actorId: logins[0]! });
    expect(await give(schools[1]!)).toBeNull();
    const pass = (await give(schools[0]!))!;
    const { data: sms } = await db.from("sms_logs").select("phone, vars, message").eq("school_id", schools[0]!).eq("type", "church_pass");
    await quiet();
    expect.soft(sms).toMatchObject([{ phone: phone(77), vars: { "1": tag, "2": pass.link } }]);

    const token = pass.link.split("/").at(-1)!;
    const hash = hashQrToken(token);
    expect((await deskData(db, device.school, device.id, false)).people.filter((p) => p.uid === hash)).toMatchObject([{ first: "Ngozi", children: [fam.Guest!.kids.Zuri], until: expect.any(String) }]);
    const come = (child: string) => checkIn(db, device.school, device.id, { service_id: svc, date, uid: hash, at: new Date().toISOString(), printed: false, items: [{ child_id: child, client_id: randomUUID(), code: "Z99" }] }, new Date());
    const other = Object.entries(fam).find(([name]) => name !== "Guest")![1];
    expect(await come(Object.values(other.kids)[0]!)).toMatchObject({ result: "ok", children: [{ state: "not_linked" }] });
    expect(await come(fam.Guest!.kids.Zuri!)).toMatchObject({ result: "ok", children: [{ state: "new" }] });
    await quiet();

    const { data: shift } = await db.from("church_worker_sessions").insert({ school_id: schools[0], device_id: device.id, staff_id: staff }).select("id").single();
    const scan = (text: string) => ask({ by: "qr", text }, device, shift!.id);
    const o = await offer(scan(pass.link));
    expect([o.method, o.children.map((c) => c.first)]).toEqual(["qr", ["Zuri"]]);
    expect(states(await release(o, { worker: shift!.id }))).toEqual(["released"]);
    await quiet();

    await db.from("pickup_people").update({ qr_until: new Date(Date.now() - 1000).toISOString() }).eq("id", fam.Guest!.person);
    expect(await scan(pass.link)).toMatchObject({ result: "invalid" });
    expect(await come(fam.Guest!.kids.Zuri!)).toEqual({ result: "ended" });
    expect((await deskData(db, device.school, device.id, false)).people.some((p) => p.uid === hash)).toBe(false);
  });

});
