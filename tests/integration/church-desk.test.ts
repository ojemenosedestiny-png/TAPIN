/**
 * TapIn for Churches, phase 2 (the check-in desk), against a real Supabase project: throwaway churches, cleaned up.
 * The phones are impossible numbers, and every queued message is marked skipped before the sender can pick it up.
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/church-desk.test.ts
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { PROFILE_COLUMNS } from "@/lib/auth/roles";
import { FAMILY_CODE, type CheckinRequest } from "@/lib/church-desk";
import { checkIn, deskData, deskStatus } from "@/lib/church-desk-server";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;

const tag = `desk-${Date.now()}`;
const pw = `Ch-${randomUUID()}A1`;
const logins: string[] = [];
const schools: string[] = [];
const as: Record<string, SupabaseClient> = {};
let db: SupabaseClient;
let church: { id: string; name: string; timezone: string };
let other: { id: string; name: string; timezone: string };
let svc = "", desk1 = "", desk2 = "", creche = "", date = "";
/** Family name → ids. */
const fam: Record<string, { id: string; uid: string; kids: Record<string, string> }> = {};
const phone = (n: number) => `+23400000004${String(n).padStart(2, "0")}`;

async function ins(table: string, row: Record<string, unknown>) {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}
async function addFamily(school: string, name: string, n: number, kids: { first: string; dob: string; allergy?: string }[], uid: string) {
  const { data, error } = await db.rpc("church_register_family", {
    p_school: school, p_source: "desk", p_actor: null, p_signup: null,
    p_family: {
      family_name: name, first_timer: false, parents: [{ name: `Ngozi ${name}`, phone: phone(n), relationship: null }],
      children: kids.map((k) => ({ first_name: k.first, last_name: name, date_of_birth: k.dob, allergy_note: k.allergy ?? "", medical_note: null, photo_ok: false })),
    },
  });
  if (error) throw new Error(error.message);
  const { data: g } = await db.from("guardians").select("id").eq("family_id", data).single();
  const { error: e } = await db.from("pickup_people").update({ card_uid: uid }).eq("guardian_id", g!.id);
  if (e) throw new Error(e.message);
  const { data: s } = await db.from("students").select("id, first_name").eq("family_id", data);
  fam[name] = { id: data as string, uid, kids: Object.fromEntries(s!.map((x) => [x.first_name, x.id])) };
}
const req = (name: string, kids: string[], code: string, over: Partial<CheckinRequest> = {}): CheckinRequest => ({
  service_id: svc, date, uid: fam[name]!.uid, at: new Date().toISOString(), printed: false,
  items: kids.map((k) => ({ child_id: fam[name]!.kids[k]!, client_id: randomUUID(), code })), ...over,
});
const go = async (r: CheckinRequest, device = desk1, at = new Date()) => {
  const out = await checkIn(db, church, device, r, at);
  await db.from("sms_logs").update({ status: "skipped" }).eq("school_id", church.id).eq("status", "queued");
  return out;
};
const kids = (out: Awaited<ReturnType<typeof go>>) => (out.result === "ok" ? out.children : []);
const rows = async (filter: Record<string, string> = {}) => (await db.from("church_checkins").select("*").match({ school_id: church.id, ...filter }).order("created_at")).data!;

describe.skipIf(!enabled)("TapIn for Churches: the check-in desk", () => {
  beforeAll(async () => {
    db = createClient(url!, service!, { auth: { persistSession: false } });
    for (const n of ["", "-other"]) schools.push(await ins("schools", { name: `${tag}${n}`, kind: "church", plan: "basic" }));
    church = { id: schools[0]!, name: tag, timezone: "Africa/Lagos" };
    other = { id: schools[1]!, name: `${tag}-other`, timezone: "Africa/Lagos" };
    for (const [who, school] of [["admin", church.id], ["stranger", other.id]] as const) {
      const email = `${tag}-${who}@example.com`;
      const { data } = await db.auth.admin.createUser({ email, password: pw, email_confirm: true });
      logins.push(data.user!.id);
      await db.from("users").insert({ id: data.user!.id, email, name: who, role: "school_admin", school_id: school });
      as[who] = createClient(url!, anonKey!, { auth: { persistSession: false } });
      const { error } = await as[who]!.auth.signInWithPassword({ email, password: pw });
      if (error) throw new Error(error.message);
    }
    // A service that is on now, whatever time the test runs: a session made by hand around this minute.
    date = new Date(Date.now() + 3600_000).toISOString().slice(0, 10);
    svc = await ins("services", { school_id: church.id, name: "First service", on_date: date, checkin_opens_at: "00:00", starts_at: "00:01", ends_at: "23:59" });
    const h = (n: number) => new Date(Date.now() + n * 3600_000).toISOString();
    await ins("service_sessions", { school_id: church.id, service_id: svc, name: "First service", date, opens_at: h(-1), starts_at: h(-0.5), ends_at: h(2) });
    creche = await ins("rooms", { school_id: church.id, name: "Creche", min_age_months: 0, max_age_months: 35, capacity: 5 });
    await ins("rooms", { school_id: church.id, name: "Juniors", min_age_months: 72, max_age_months: 119, capacity: 20 });
    desk1 = await ins("devices", { school_id: church.id, name: "Desk 1", token_hash: randomUUID() });
    desk2 = await ins("devices", { school_id: church.id, name: "Desk 2", token_hash: randomUUID() });
    const year = new Date().getUTCFullYear();
    await addFamily(church.id, "Okafor", 1, [{ first: "Ada", dob: `${year - 1}-01-05`, allergy: "Peanuts" }, { first: "Tobi", dob: `${year - 8}-01-05` }], "04A1B2C3D4E501");
    await addFamily(church.id, "Bello", 2, [{ first: "Musa", dob: `${year - 8}-02-05` }], "04A1B2C3D4E502");
    await addFamily(church.id, "Eze", 3, [{ first: "Kene", dob: `${year - 15}-02-05` }], "04A1B2C3D4E503");
    await addFamily(other.id, "Other", 4, [{ first: "Sam", dob: `${year - 8}-02-05` }], "04A1B2C3D4E504");
  });

  afterEach(async () => { if (db && church) await db.from("sms_logs").update({ status: "skipped" }).eq("school_id", church.id).eq("status", "queued"); });

  afterAll(async () => {
    if (!db) return;
    for (const id of schools) await db.from("schools").delete().eq("id", id);
    for (const id of logins) await db.auth.admin.deleteUser(id);
    expect((await db.from("schools").select("id").in("id", schools)).data).toEqual([]);
  });

  it("sign-in still works with the new tables", async () => {
    const { data, error } = await as.admin!.from("users").select(PROFILE_COLUMNS).eq("id", logins[0]!).maybeSingle();
    expect(error).toBeNull();
    expect(data).toMatchObject({ school_id: church.id, schools: { kind: "church" } });
  });

  it("the tablet gets what it needs and nothing more: no surnames, phones or allergy notes", async () => {
    const [one, two] = [await deskData(db, church, desk1, true), await deskData(db, church, desk2, true)];
    expect([one.desk, two.desk, (await deskData(db, church, desk1, true)).desk]).toEqual([1, 2, 1]);
    expect(one.people).toHaveLength(3);
    expect(one.people.find((p) => p.uid === fam.Okafor!.uid)).toMatchObject({ first: "Ngozi", children: expect.arrayContaining(Object.values(fam.Okafor!.kids)) });
    expect(one.children.find((c) => c.first === "Ada")).toMatchObject({ allergy: true, photo: null });
    const text = JSON.stringify(one);
    for (const secret of ["Okafor", "Bello", "Peanuts", "+234", "Sam"]) expect(text).not.toContain(secret);
  });

  it("brothers and sisters share a code; each child goes to the room for their age", async () => {
    const out = kids(await go(req("Okafor", ["Ada", "Tobi"], "A11")));
    expect(out.map((c) => [c.state, c.code])).toEqual([["new", "A11"], ["new", "A11"]]);
    expect(out.find((c) => c.child_id === fam.Okafor!.kids.Ada)?.room_id).toBe(creche);
    const status = await deskStatus(db, church);
    expect(status.in).toHaveLength(2);
    expect(status.sessions).toHaveLength(1);
  });

  it("queues one message per parent, with the code, and only once", async () => {
    const { data } = await db.from("sms_logs").select("type, vars, message, phone").eq("school_id", church.id);
    expect(data).toHaveLength(1);
    expect(data![0]).toMatchObject({ type: "church_checkin", phone: phone(1), vars: { "4": "A11" } });
    expect(data![0]!.message).toMatch(/^Tapin: .*Your pickup code is A11\.$/);
  });

  it("a code another family has is never given again", async () => {
    const [musa] = kids(await go(req("Bello", ["Musa"], "A11"), desk2));
    expect(musa!.code).toMatch(FAMILY_CODE);
    expect(musa!.code).not.toBe("A11");
    expect(musa!.code![0]).toBe("B"); // the second tablet's letter
  });

  it("sending the same check-in twice, or from two tablets at once, checks the child in once", async () => {
    await db.from("church_checkins").delete().eq("child_id", fam.Eze!.kids.Kene!);
    const r = req("Eze", ["Kene"], "A20");
    const both = await Promise.all([go(r), go(r), go(req("Eze", ["Kene"], "B20"), desk2)]);
    const codes = both.flatMap(kids).map((c) => c.code);
    expect(new Set(codes).size).toBe(1);
    const saved = await rows({ child_id: fam.Eze!.kids.Kene! });
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ room_id: null, offline: false }); // no room for a 15-year-old: still checked in
  });

  it("a saved offline check-in is always kept; a clash is put right and the church is told", async () => {
    await db.from("church_checkins").delete().eq("child_id", fam.Bello!.kids.Musa!);
    const [musa] = kids(await go(req("Bello", ["Musa"], "A11", { printed: true })));
    expect(musa!.state).toBe("code_changed");
    expect(musa!.code).not.toBe("A11");
    const { data } = await db.from("notifications").select("message").eq("school_id", church.id).eq("kind", "church_code");
    expect(data).toHaveLength(1);
    expect(data![0]!.message).toContain("A11");
    expect(data![0]!.message).not.toContain("Musa");
  });

  it("refuses other churches' children, blocked cards, unknown cards and closed services", async () => {
    const wrong = req("Bello", ["Musa"], "A30");
    wrong.items = [{ child_id: fam.Other!.kids.Sam!, client_id: randomUUID(), code: "A30" }, { child_id: fam.Okafor!.kids.Tobi!, client_id: randomUUID(), code: "A30" }];
    expect(kids(await go(wrong)).map((c) => c.state)).toEqual(["not_linked", "not_linked"]);
    expect((await go({ ...wrong, uid: "04FFFFFFFFFF99" })).result).toBe("unknown");
    expect((await go({ ...wrong, uid: fam.Other!.uid })).result).toBe("unknown");
    await db.from("pickup_people").update({ card_blocked: true }).eq("school_id", church.id).eq("card_uid", fam.Eze!.uid);
    expect((await go(req("Eze", ["Kene"], "A31"))).result).toBe("blocked");
    expect((await deskData(db, church, desk1, true)).people.some((p) => p.uid === fam.Eze!.uid)).toBe(false);
    expect((await db.from("service_sessions").update({ status: "closed", closed_at: new Date().toISOString() }).eq("service_id", svc)).error).toBeNull();
    expect((await go(req("Bello", ["Musa"], "A32"))).result).toBe("closed");
    expect((await db.from("service_sessions").update({ status: "open", closed_at: null }).eq("service_id", svc)).error).toBeNull();
  });

  it("a family with a child in a room can't be deleted", async () => {
    const { error } = await db.rpc("church_delete_family", { p_school: church.id, p_family: fam.Okafor!.id });
    expect(error?.message).toContain("checked_in");
  });

  it("the audit can't be changed or deleted, even by the server, and holds no names", async () => {
    const { data } = await db.from("church_audit").select("*").eq("school_id", church.id);
    expect(data!.length).toBeGreaterThanOrEqual(5);
    for (const name of ["Ada", "Musa", "Okafor"]) expect(JSON.stringify(data)).not.toContain(name);
    expect((await db.from("church_audit").update({ action: "x.y" }).eq("id", data![0]!.id)).error).not.toBeNull();
    expect((await db.from("church_audit").delete().eq("id", data![0]!.id)).error).not.toBeNull();
    expect((await db.from("church_audit").select("id").eq("school_id", church.id)).data).toHaveLength(data!.length);
  });

  it("each church's admin reads only their own, and can't write", async () => {
    await db.from("church_desk_settings").upsert({ school_id: church.id, parent_tag: true });
    const anon = createClient(url!, anonKey!, { auth: { persistSession: false } });
    for (const t of ["church_checkins", "church_family_codes", "church_audit", "church_desk_settings"]) {
      expect((await as.admin!.from(t).select("*")).data?.length, t).toBeGreaterThan(0);
      expect((await as.stranger!.from(t).select("*")).data ?? [], t).toEqual([]);
      expect((await anon.from(t).select("*")).data ?? [], t).toEqual([]);
    }
    const [row] = await rows();
    expect((await as.admin!.from("church_checkins").update({ released_at: new Date().toISOString() }).eq("id", row!.id)).error).not.toBeNull();
    expect((await as.admin!.from("church_checkins").delete().eq("id", row!.id)).error).not.toBeNull();
    for (const fn of ["church_check_in", "church_desk_no", "church_free_code"]) {
      const args = fn === "church_desk_no" ? { p_device: desk1 } : fn === "church_free_code" ? { p_session: row!.session_id, p_desk: 1 }
        : { p_school: church.id, p_device: desk1, p_service: svc, p_date: date, p_uid: fam.Okafor!.uid, p_at: new Date().toISOString(), p_printed: false, p_items: [] };
      expect((await as.admin!.rpc(fn, args)).error, fn).not.toBeNull();
    }
  });
});
