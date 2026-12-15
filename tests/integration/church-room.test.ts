/**
 * TapIn for Churches, phase 4 (the leader's room page), against a real Supabase project: throwaway churches, cleaned up.
 * The phones are impossible numbers and every message goes to a pretend sender or is marked skipped.
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/church-room.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { PROFILE_COLUMNS } from "@/lib/auth/roles";
import { checkIn } from "@/lib/church-desk-server";
import { callParent, roomsFor, roomView } from "@/lib/church-room-server";
import { markCollected, startEmergency } from "@/lib/emergency-server";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;

const tag = `room-${Date.now()}`;
const pw = `Ch-${randomUUID()}A1`;
const logins: Record<string, string> = {};
const schools: string[] = [];
const as: Record<string, SupabaseClient> = {};
let db: SupabaseClient;
let church: { id: string; name: string; timezone: string };
const room: Record<string, string> = {};
const kid: Record<string, string> = {};
const hex = Date.now().toString(16).toUpperCase().slice(-8);

async function ins(table: string, row: Record<string, unknown>) {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}
const quiet = () => db.from("sms_logs").update({ status: "skipped" }).eq("school_id", schools[0]!).eq("status", "queued");
const see = (r: string) => roomView(db as never, church, room[r]!);
const who = (login: string, role: "teacher" | "school_admin" = "teacher") => roomsFor(db as never, { id: logins[login]!, role, schoolId: schools[0]! });
const checkin = async (name: string) => (await db.from("church_checkins").select("id").eq("child_id", kid[name]!).is("released_at", null).single()).data!.id as string;

describe.skipIf(!enabled)("TapIn for Churches: the leader's room page", () => {
  beforeAll(async () => {
    db = createClient(url!, service!, { auth: { persistSession: false } });
    for (const n of ["", "-other"]) schools.push(await ins("schools", { name: `${tag}${n}`, kind: "church", plan: "standard" }));
    church = { id: schools[0]!, name: tag, timezone: "Africa/Lagos" };
    for (const [name, role, school] of [["admin", "school_admin", 0], ["lead", "teacher", 0], ["stranger", "school_admin", 1]] as const) {
      const email = `${tag}-${name}@example.com`;
      const { data } = await db.auth.admin.createUser({ email, password: pw, email_confirm: true });
      logins[name] = data.user!.id;
      await db.from("users").insert({ id: data.user!.id, email, name, role, school_id: schools[school] });
      as[name] = createClient(url!, anonKey!, { auth: { persistSession: false } });
      const { error } = await as[name]!.auth.signInWithPassword({ email, password: pw });
      if (error) throw new Error(error.message);
    }
    for (const [name, from, to] of [["Babies", 0, 35], ["Juniors", 36, 143]] as const) room[name] = await ins("rooms", { school_id: schools[0], name, min_age_months: from, max_age_months: to, capacity: 2 });
    await ins("room_leaders", { school_id: schools[0], room_id: room.Juniors, user_id: logins.lead });

    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());
    const svc = await ins("services", { school_id: schools[0], name: "Test service", on_date: today, checkin_opens_at: "00:00", starts_at: "00:01", ends_at: "23:59" });
    const h = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();
    await ins("service_sessions", { school_id: schools[0], service_id: svc, name: "Test service", date: today, opens_at: h(-2), starts_at: h(-1), ends_at: h(2) });
    const device = await ins("devices", { school_id: schools[0], name: "Desk", token_hash: `${tag}-desk` });
    const families = [["Okoro", 1, "Ada", "2019-01-05", "Peanuts", "Asthma inhaler in bag"], ["Bello", 2, "Musa", `${Number(today.slice(0, 4)) - 1}-01-05`, "Milk", null], ["Eze", 3, "Old", "2005-01-05", null, null]] as const;
    for (const [name, n, child, dob, allergy, medical] of families) {
      const { data: family, error } = await db.rpc("church_register_family", {
        p_school: schools[0], p_source: "desk", p_actor: null, p_signup: null,
        p_family: { family_name: name, parents: [{ name: `Ngozi ${name}`, phone: `+234700000${9100 + n}`, relationship: "Mother" }], children: [{ first_name: child, last_name: name, date_of_birth: dob, allergy_note: allergy, medical_note: medical, photo_ok: false }] },
      });
      if (error) throw new Error(error.message);
      const uid = `04${hex}${String(n).padStart(4, "0")}`;
      const { data: g } = await db.from("guardians").select("id").eq("family_id", family).single();
      await db.from("pickup_people").update({ card_uid: uid }).eq("guardian_id", g!.id);
      kid[child] = (await db.from("students").select("id").eq("family_id", family).single()).data!.id as string;
      const out = await checkIn(db as never, church, device, { service_id: svc, date: today, uid, at: new Date().toISOString(), printed: false, items: [{ child_id: kid[child]!, client_id: randomUUID(), code: `A1${n}` }] }, new Date());
      await quiet();
      if (out.result !== "ok") throw new Error(out.result);
    }
  }, 120_000);

  afterAll(async () => {
    if (!db) return;
    await quiet();
    for (const s of schools) await db.from("schools").delete().eq("id", s);
    for (const u of Object.values(logins)) await db.auth.admin.deleteUser(u);
  }, 60_000);

  it("a leader's login loads, and can read no family records directly", async () => {
    const { data, error } = await as.lead!.from("users").select(PROFILE_COLUMNS).eq("id", logins.lead!).single();
    expect(error).toBeNull();
    expect(data).toMatchObject({ role: "teacher" });
    for (const t of ["students", "guardians", "families", "church_checkins", "parent_calls", "room_leaders", "church_audit", "pickup_people"]) {
      expect((await as.lead!.from(t).select("*").limit(5)).data ?? [], t).toEqual([]);
    }
  });

  it("only their rooms; an admin has them all", async () => {
    expect(await who("lead")).toMatchObject({ only: [room.Juniors], rooms: [{ name: "Juniors" }] });
    const admin = await who("admin", "school_admin");
    expect([admin.only, admin.rooms.length]).toEqual([null, 2]);
  });

  it("the room: notes for its own children only, and the child no room fits by first name", async () => {
    const v = await see("Juniors");
    expect(v.children).toHaveLength(1);
    expect(v.children[0]).toMatchObject({ first: "Ada", code: "A11", allergy: "Peanuts", medical: "Asthma inhaler in bag", state: "in", call: null });
    expect(JSON.stringify(v)).not.toContain("Milk");
    expect(JSON.stringify(v)).not.toContain("Okoro");
    expect(v.unplaced).toMatchObject([{ first: "Old" }]);
    expect(v.rooms).toMatchObject([{ name: "Babies", inside: 1 }, { name: "Juniors", inside: 1 }]);
  });

  it("calls a parent: sent, then seen; not twice; not from another room", async () => {
    const only = (await who("lead")).only;
    const id = await checkin("Ada");
    expect(await callParent(db as never, church.id, logins.lead!, only, await checkin("Musa"), "unwell")).toBe("gone");
    expect(await callParent(db as never, church.id, logins.lead!, only, id, "toilet")).toBe("ok");
    expect(await callParent(db as never, church.id, logins.lead!, only, id, "toilet")).toBe("wait");
    const { data: msg } = await db.from("sms_logs").select("id, message, vars").eq("school_id", church.id).eq("type", "church_call").single();
    expect(msg!.message).toBe("Tapin: please come to Juniors. Ada needs you (toilet help).");
    const wamid = `wamid.${tag}`;
    await db.from("sms_logs").update({ status: "sent", provider_message_id: wamid }).eq("id", msg!.id);
    expect((await see("Juniors")).children[0]!.call).toMatchObject({ reason: "toilet", sent_at: expect.any(String), seen_at: null });
    expect((await db.rpc("church_call_receipts", { p_read: [wamid, "wamid.unknown"], p_failed: [] })).error).toBeNull();
    const { call } = (await see("Juniors")).children[0]!;
    expect(call!.seen_at).toBeTruthy();
    expect((await db.rpc("church_parent_arrived", { p_school: church.id, p_call: call!.id, p_user: logins.lead, p_rooms: only })).data).toBe("ok");
    expect((await see("Juniors")).children[0]!.call).toBeNull();
    const { data: audit } = await db.from("church_audit").select("action, actor_id").eq("school_id", church.id).like("action", "call.%").order("id");
    expect(audit).toEqual([{ action: "call.toilet", actor_id: logins.lead }, { action: "call.arrived", actor_id: logins.lead }]);
  });

  it("moves a child for the day, notes and all", async () => {
    const only = (await who("lead")).only;
    const move = async (name: string, to: string) => (await db.rpc("church_move_child", { p_school: church.id, p_checkin: await checkin(name), p_room: room[to], p_user: logins.lead, p_rooms: only })).data;
    expect(await move("Musa", "Juniors")).toBe("gone");
    expect(await move("Old", "Juniors")).toBe("ok");
    expect((await see("Juniors")).children.map((c) => c.first)).toEqual(["Ada", "Old"]);
    expect(await move("Ada", "Babies")).toBe("ok");
    expect((await see("Juniors")).children.map((c) => c.first)).toEqual(["Old"]);
    expect((await see("Babies")).children.map((c) => c.allergy).sort()).toEqual(["Milk", "Peanuts"]);
  });

  it("the roll call is everyone checked in, by room; a child collected is safe", async () => {
    const started = await startEmergency(db as never, church, { kind: "drill" });
    await markCollected(db as never, church.id, [kid.Musa!], new Date());
    const { data } = await as.lead!.from("emergency_people").select("name, group_name, safe_at, marked_by").eq("emergency_id", started!.id).order("name");
    expect(data!.map((p) => [p.name, p.group_name, p.marked_by])).toEqual([["Ada Okoro", "Babies", null], ["Musa Bello", "Babies", "Collected at the desk"], ["Old Eze", "Juniors", null]]);
    await db.from("emergencies").update({ ended_at: new Date().toISOString() }).eq("id", started!.id);
  });

  it("only the server writes; another church sees nothing", async () => {
    expect((await as.admin!.from("parent_calls").select("id")).data).toHaveLength(1);
    expect((await as.stranger!.from("parent_calls").select("id")).data).toEqual([]);
    expect((await as.admin!.from("room_leaders").insert({ school_id: schools[0], room_id: room.Babies, user_id: logins.lead })).error).toBeTruthy();
    expect((await as.lead!.rpc("church_call_parent", { p_school: schools[0], p_checkin: await checkin("Ada"), p_reason: "crying", p_user: logins.lead, p_rooms: null })).error).toBeTruthy();
  });
});
