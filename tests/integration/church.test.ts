/**
 * TapIn for Churches, phase 1, against a real Supabase project (throwaway churches and a school, cleaned up).
 * No messages are sent: the phones are impossible numbers and nothing here writes to the outbox.
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/church.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { PROFILE_COLUMNS } from "@/lib/auth/roles";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;

const tag = `church-${Date.now()}`;
const pw = `Ch-${randomUUID()}A1`;
const ids: Record<string, string> = {};
const logins: string[] = [];
let db: SupabaseClient;
const as: Record<string, SupabaseClient> = {};
const phone = (n: number) => `+23400000003${String(n).padStart(2, "0")}`;

async function ins(table: string, row: Record<string, unknown>) {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}
const family = (name: string, phones: number[], kids: string[]) => ({
  family_name: name, first_timer: false,
  parents: phones.map((n, i) => ({ name: `${name} Parent${i + 1}`, phone: phone(n), relationship: null })),
  children: kids.map((k) => ({ first_name: k, last_name: name, date_of_birth: "2022-05-01", allergy_note: "", medical_note: null, photo_ok: false })),
});
const register = (f: unknown, school = ids.church, signup: string | null = null) =>
  db.rpc("church_register_family", { p_school: school, p_family: f, p_source: "desk", p_actor: null, p_signup: signup });
const count = async (table: string, col: string, v: string) => (await db.from(table).select("*", { count: "exact", head: true }).eq(col, v)).count;

describe.skipIf(!enabled)("TapIn for Churches: phase 1", () => {
  beforeAll(async () => {
    db = createClient(url!, service!, { auth: { persistSession: false } });
    ids.church = await ins("schools", { name: tag, kind: "church", plan: "basic" });
    ids.other = await ins("schools", { name: `${tag}-other`, kind: "church", plan: "basic" });
    ids.school = await ins("schools", { name: `${tag}-school`, plan: "premium" });
    for (const [who, school] of [["admin", ids.church], ["stranger", ids.other]] as const) {
      const email = `${tag}-${who}@example.com`;
      const { data } = await db.auth.admin.createUser({ email, password: pw, email_confirm: true });
      logins.push(data.user!.id);
      await db.from("users").insert({ id: data.user!.id, email, name: who, role: "school_admin", school_id: school });
      as[who] = createClient(url!, anonKey!, { auth: { persistSession: false } });
      const { error } = await as[who]!.auth.signInWithPassword({ email, password: pw });
      if (error) throw new Error(error.message);
    }
  });

  afterAll(async () => {
    if (!db) return;
    for (const k of ["church", "other", "school"]) if (ids[k]) await db.from("schools").delete().eq("id", ids[k]);
    for (const id of logins) await db.auth.admin.deleteUser(id);
  });

  it("sign-in: the lookup every signed-in page makes still works", async () => {
    // A table joining users to schools once made this ambiguous, and locked out all staff.
    const { data, error } = await as.admin!.from("users").select(PROFILE_COLUMNS).eq("id", logins[0]!).maybeSingle();
    expect(error).toBeNull();
    expect(data).toMatchObject({ role: "school_admin", school_id: ids.church, schools: { name: tag, kind: "church" } });
  });

  it("features follow the type: no school feature for a church even when switched on, no church feature for a school", async () => {
    await db.from("school_features").upsert({ school_id: ids.church, feature: "wallet", enabled: true });
    await db.from("school_features").upsert({ school_id: ids.school, feature: "church_checkin", enabled: true });
    const { data: c } = await db.rpc("school_access", { p_school: ids.church });
    const { data: s } = await db.rpc("school_access", { p_school: ids.school });
    expect(c.features).toMatchObject({ church_checkin: true, attendance: true, wallet: false, pickup: false, missing_child: false, child_safety: false });
    expect(s.features).toMatchObject({ church_checkin: false, wallet: true, pickup: true, attendance: true });
  });

  it("registers a family in one go: children linked to every parent, and a place for each parent's card", async () => {
    const { data, error } = await register(family("Okafor", [1, 2], ["Ada", "Tobi"]));
    expect(error).toBeNull();
    ids.okafor = data as string;
    const { data: kids } = await db.from("students").select("id, admission_no, allergy_note, consent_at, student_guardians(guardian_id), pickup_people_students(person_id)").eq("family_id", ids.okafor);
    expect(kids).toHaveLength(2);
    for (const k of kids!) {
      expect(k.admission_no).toMatch(/^CH-[0-9A-F]{10}$/);
      expect([k.allergy_note, k.consent_at]).toEqual([null, null]);
      expect(k.student_guardians).toHaveLength(2);
      expect(k.pickup_people_students).toHaveLength(2);
    }
    // A new child and a new parent are linked to everyone already there.
    const child = await db.rpc("church_add_child", { p_family: ids.okafor, p_child: family("Okafor", [], ["Zee"]).children[0], p_consent_note: "x", p_actor: null });
    const parent = await db.rpc("church_add_parent", { p_family: ids.okafor, p_name: "Gran Okafor", p_phone: phone(3), p_relationship: "Grandmother" });
    expect([child.error, parent.error]).toEqual([null, null]);
    expect(await count("student_guardians", "guardian_id", parent.data as string)).toBe(3);
    expect(await count("student_guardians", "student_id", child.data as string)).toBe(3);
  });

  it("a family is never half saved: a number already in use leaves nothing behind", async () => {
    const { error } = await register(family("Bello", [10, 1], ["Musa"]));
    expect(error?.code).toBe("23505");
    const { data } = await db.from("families").select("id").eq("school_id", ids.church).eq("family_name", "Bello");
    expect(data).toEqual([]);
    expect((await register(family("Nobody", [11], []))).error).not.toBeNull();
    expect((await register(family("Pupil", [12], ["Kid"]), ids.school)).error?.message).toContain("not a church");
  });

  it("a poster form is registered once, even if two people approve it", async () => {
    const f = family("Eze", [20], ["Kene"]);
    const signup = await ins("family_signups", { school_id: ids.church, family: f });
    // Another church's admin can't use it.
    expect((await register(f, ids.other, signup)).error?.message).toContain("signup_gone");
    const both = await Promise.all([register(f, ids.church, signup), register(f, ids.church, signup)]);
    expect(both.filter((r) => !r.error)).toHaveLength(1);
    expect(await count("family_signups", "id", signup)).toBe(0);
  });

  it("each church's admin reads only their own church, and can't write to these tables directly", async () => {
    ids.room = await ins("rooms", { school_id: ids.church, name: "Toddlers", min_age_months: 36, max_age_months: 71, capacity: 20 });
    expect((await as.admin!.from("families").select("id").eq("id", ids.okafor!)).data).toHaveLength(1);
    expect((await as.admin!.from("rooms").select("id")).data).toHaveLength(1);
    for (const t of ["families", "rooms", "services", "service_sessions", "family_signups", "church_settings"]) {
      expect((await as.stranger!.from(t).select("*")).data ?? []).toEqual([]);
      const anon = createClient(url!, anonKey!, { auth: { persistSession: false } });
      expect((await anon.from(t).select("*")).data ?? []).toEqual([]);
    }
    expect((await as.stranger!.from("students").select("id").eq("family_id", ids.okafor!)).data).toEqual([]);
    expect((await as.admin!.from("rooms").update({ capacity: 999 }).eq("id", ids.room)).error).not.toBeNull();
    expect((await as.admin!.rpc("church_delete_family", { p_school: ids.church, p_family: ids.okafor })).error).not.toBeNull();
    // Nothing from one church can hang off another's family.
    const wrong = await db.from("guardians").insert({ school_id: ids.other, family_id: ids.okafor, name: "X Y", phone: phone(30) });
    expect(wrong.error?.message).toContain("another church");
  });

  it("the type can't be changed by an admin, nor at all once there are children", async () => {
    expect((await as.stranger!.from("schools").update({ kind: "school" }).eq("id", ids.other!)).error).not.toBeNull();
    expect((await db.from("schools").update({ kind: "school" }).eq("id", ids.church!)).error?.message).toContain("has_children");
    expect((await db.from("schools").update({ kind: "bank" }).eq("id", ids.other!)).error).not.toBeNull();
  });

  it("no school job ever touches church children", async () => {
    // A Monday at 10:00 in Lagos, with the children added a month before.
    await db.from("students").update({ created_at: "2027-01-01T00:00:00Z" }).eq("school_id", ids.church!);
    for (const day of ["2027-02-01", "2027-02-02"]) expect((await db.rpc("is_school_day", { p_school: ids.church, p_date: day })).data).toBe(false);
    expect((await db.rpc("is_school_day", { p_school: ids.school, p_date: "2027-02-01" })).data).toBe(true);
    const at = { p_now: "2027-02-01T09:00:00Z", p_school: ids.church };
    for (const job of ["queue_absence_alerts", "queue_absence_chase", "check_missing_children", "queue_wrapups", "queue_pattern_alerts", "queue_watch_notifications"]) {
      const { error } = await db.rpc(job, at);
      expect([job, error]).toEqual([job, null]);
    }
    expect(await count("sms_logs", "school_id", ids.church!)).toBe(0);
    expect(await count("notifications", "school_id", ids.church!)).toBe(0);
  });

  describe("services", () => {
    const sync = async (now: string) => { const { data, error } = await db.rpc("sync_service_sessions", { p_now: now, p_school: ids.church }); if (error) throw new Error(error.message); return data; };
    const held = async (svc: string) => (await db.from("service_sessions").select("date, status, starts_at, ends_at, closed_by").eq("service_id", svc).order("date")).data!;

    it("opens when check-in opens, once, follows edited times, and closes two hours after the end", async () => {
      // 2027-02-07 is a Sunday; Lagos is an hour ahead of UTC.
      const svc = await ins("services", { school_id: ids.church, name: "First service", weekday: 7, checkin_opens_at: "07:30", starts_at: "08:00", ends_at: "10:00" });
      ids.svc = svc;
      expect(await sync("2027-02-07T06:29:00Z")).toBe(0);
      expect(await sync("2027-02-07T06:30:00Z")).toBe(1);
      expect(await sync("2027-02-07T06:35:00Z")).toBe(0);
      await db.from("services").update({ ends_at: "10:30" }).eq("id", svc);
      await sync("2027-02-07T06:40:00Z");
      expect((await held(svc))[0]).toMatchObject({ date: "2027-02-07", status: "open", ends_at: "2027-02-07T09:30:00+00:00" });
      await sync("2027-02-07T11:29:00Z");
      expect((await held(svc))[0]!.status).toBe("open");
      await sync("2027-02-07T11:30:00Z");
      expect(await held(svc)).toMatchObject([{ status: "closed", closed_by: null }]);
    });

    it("a vigil runs past midnight as one service", async () => {
      const svc = await ins("services", { school_id: ids.church, name: "Vigil", weekday: 5, checkin_opens_at: "21:00", starts_at: "22:00", ends_at: "04:00" });
      expect(await sync("2027-02-05T20:30:00Z")).toBe(1); // Friday 21:30
      expect(await sync("2027-02-06T02:00:00Z")).toBe(0); // Saturday 03:00, still Friday's vigil
      expect(await held(svc)).toMatchObject([{ date: "2027-02-05", status: "open", ends_at: "2027-02-06T03:00:00+00:00" }]);
    });

    it("a one-off opens on its date only; a paused service and another type's never open", async () => {
      const once = await ins("services", { school_id: ids.church, name: "Harvest", on_date: "2027-02-10", checkin_opens_at: "09:00", starts_at: "10:00", ends_at: "12:00" });
      await ins("services", { school_id: ids.church, name: "Paused", weekday: 3, active: false, checkin_opens_at: "09:00", starts_at: "10:00", ends_at: "12:00" });
      expect(await sync("2027-02-03T09:00:00Z")).toBe(0);
      expect(await sync("2027-02-10T09:00:00Z")).toBe(1);
      expect(await held(once)).toHaveLength(1);
    });

    it("closed by hand stays closed; opening by hand works on another day, but not after its time", async () => {
      const svc = ids.svc!;
      await sync("2027-02-14T07:00:00Z");
      await db.from("service_sessions").update({ status: "closed", closed_at: "2027-02-14T07:05:00Z" }).eq("service_id", svc).eq("date", "2027-02-14");
      expect(await sync("2027-02-14T07:10:00Z")).toBe(0);
      expect((await held(svc)).at(-1)!.status).toBe("closed");
      const open = (now: string, school = ids.church) => db.rpc("open_service_session", { p_school: school, p_service: svc, p_actor: null, p_now: now }).then((r) => r.data);
      expect(await open("2027-02-14T07:20:00Z")).toBe("opened");
      expect((await held(svc)).at(-1)!.status).toBe("open");
      expect(await open("2027-02-16T06:00:00Z")).toBe("opened"); // a Tuesday
      expect(await open("2027-02-17T18:00:00Z")).toBe("ended");
      expect(await open("2027-02-16T06:00:00Z", ids.other)).toBe("not_found");
    });

    it("unanswered poster forms go after 60 days", async () => {
      const old = await ins("family_signups", { school_id: ids.church, family: family("Old", [40], ["A"]), created_at: "2026-12-01T00:00:00Z" });
      const recent = await ins("family_signups", { school_id: ids.church, family: family("New", [41], ["B"]), created_at: "2027-02-01T00:00:00Z" });
      await sync("2027-02-15T00:00:00Z");
      expect([await count("family_signups", "id", old), await count("family_signups", "id", recent)]).toEqual([0, 1]);
    });
  });

  it("a family keeps at least one parent; deleting it removes the children, cards and their own collectors only", async () => {
    const f = (await register(family("Ade", [50, 51], ["Sade"]))).data as string;
    const { data: g } = await db.from("guardians").select("id").eq("family_id", f);
    const remove = (id: string) => db.rpc("church_remove_parent", { p_school: ids.church, p_guardian: id }).then((r) => r.data);
    expect((await Promise.all(g!.map((x) => remove(x.id)))).sort()).toEqual(["last_parent", "removed"]);

    const { data: sade } = await db.from("students").select("id").eq("family_id", f).single();
    const { data: ada } = await db.from("students").select("id").eq("family_id", ids.okafor!).eq("first_name", "Ada").single();
    const own = await ins("pickup_people", { school_id: ids.church, name: "Only Sade's driver" });
    const shared = await ins("pickup_people", { school_id: ids.church, name: "Shared driver" });
    await db.from("pickup_people_students").insert([{ school_id: ids.church, person_id: own, student_id: sade!.id }, { school_id: ids.church, person_id: shared, student_id: sade!.id }, { school_id: ids.church, person_id: shared, student_id: ada!.id }]);

    expect((await db.rpc("church_delete_family", { p_school: ids.other, p_family: f })).data).toBe(false);
    expect((await db.rpc("church_delete_family", { p_school: ids.church, p_family: f })).data).toBe(true);
    expect([await count("families", "id", f), await count("students", "id", sade!.id), await count("guardians", "phone", phone(50)), await count("guardians", "phone", phone(51))]).toEqual([0, 0, 0, 0]);
    expect([await count("pickup_people", "id", own), await count("pickup_people", "id", shared), await count("students", "id", ada!.id)]).toEqual([0, 1, 1]);
  });
});
