/**
 * Step 8 part E, transport, against the real database: two throwaway schools, deleted after.
 * Nothing is sent to anyone (messages are only queued, to made-up numbers, and deleted with the schools).
 *
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/transport.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomBytes, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;
const tag = `transport-test-${Date.now()}`;
const pw = `T3st-${randomUUID()}`;
const TZ = "Africa/Lagos";

let db: SupabaseClient;
let ts: typeof import("@/lib/transport-server");
let ka: typeof import("@/lib/kiosk-auth");
const ids: Record<string, string> = {};
const uids: Record<string, string> = {};
const logins: string[] = [];
const clients: Record<string, SupabaseClient> = {};
let token = "";

const hex = () => `04${randomBytes(6).toString("hex").toUpperCase()}`;
const cid = (p: string) => `${p}_${randomBytes(9).toString("base64url")}`;
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(new Date());

async function ins(table: string, row: Record<string, unknown>) {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}
async function login(key: string, row: Record<string, unknown>) {
  const email = `${tag}-${key}@example.com`;
  const { data: u, error: e0 } = await db.auth.admin.createUser({ email, password: pw, email_confirm: true });
  if (e0) throw new Error(e0.message);
  logins.push(u.user!.id);
  const { error: e1 } = await db.from("users").insert({ id: u.user!.id, email, name: key, ...row });
  if (e1) throw new Error(e1.message);
  ids[key] = u.user!.id;
  const c = createClient(url!, anonKey!, { auth: { persistSession: false } });
  const { error } = await c.auth.signInWithPassword({ email, password: pw });
  if (error) throw new Error(error.message);
  clients[key] = c;
}
const count = async (key: string, table: string) => ((await clients[key]!.from(table).select("*")).data ?? []).length;
async function device() {
  const { data } = await db.from("schools").select("id, name, logo_url, timezone, resumption_time, closing_time").eq("id", ids.A!).single();
  return { id: ids.device!, name: "Bus 1 reader", busId: ids.bus!, school: data as never };
}

describe.skipIf(!enabled)("transport", () => {
  beforeAll(async () => {
    ts = await import("@/lib/transport-server");
    ka = await import("@/lib/kiosk-auth");
    const devs = await import("@/lib/devices");
    db = createClient(url!, service!, { auth: { persistSession: false } });
    ids.A = await ins("schools", { name: `${tag} School A`, plan: "premium", timezone: TZ });
    ids.B = await ins("schools", { name: `${tag} School B`, plan: "premium", timezone: TZ });
    ids.cA = await ins("classes", { school_id: ids.A, name: "JSS1" });
    ids.cB = await ins("classes", { school_id: ids.B, name: "JSS1" });
    for (const [k, s, c] of [["ada", "A", "cA"], ["bayo", "A", "cA"], ["chidi", "B", "cB"]] as const) {
      ids[k] = await ins("students", { school_id: ids[s], class_id: ids[c], first_name: k[0]!.toUpperCase() + k.slice(1), last_name: "Test", admission_no: `${k}-${Date.now()}` });
      uids[k] = hex();
      await ins("cards", { school_id: ids[s], uid: uids[k], holder_type: "student", holder_id: ids[k] });
    }
    ids.driver = await ins("staff", { school_id: ids.A, name: "Mr Driver", phone: "+2348000000501" });
    uids.driver = hex();
    await ins("cards", { school_id: ids.A, uid: uids.driver, holder_type: "staff", holder_id: ids.driver });
    ids.mum = await ins("guardians", { school_id: ids.A, name: "Ada's mum", phone: "+2348000000502" });
    const { error: linkError } = await db.from("student_guardians").insert({ school_id: ids.A, student_id: ids.ada, guardian_id: ids.mum });
    if (linkError) throw new Error(`student_guardians: ${linkError.message}`);
    await login("director", { role: "director", school_id: ids.A });
    await login("admin", { role: "school_admin", school_id: ids.A });
    await login("transport", { role: "transport", school_id: ids.A });
    await login("teacher", { role: "teacher", school_id: ids.A });
    await login("directorB", { role: "director", school_id: ids.B });
    token = devs.generateDeviceToken();
    // The device is added once the bus exists (first test).
    ids.tokenHash = devs.hashDeviceToken(token);
  }, 120_000);

  afterAll(async () => {
    if (!db) return;
    for (const id of [ids.A, ids.B]) if (id) await db.from("schools").delete().eq("id", id);
    for (const id of logins) await db.auth.admin.deleteUser(id);
  });

  it("set-up: buses, routes, stops and children per bus", async () => {
    const bus = await ts.saveBus(db, ids.A!, null, { name: "Bus 1", plate: "LAG 1", seats: 30, driver_staff_id: ids.driver!, escort_staff_id: null });
    expect(bus.ok).toBe(true);
    ids.bus = bus.ok ? bus.id : "";
    expect((await ts.saveBus(db, ids.A!, null, { name: "bus 1", plate: null, seats: null, driver_staff_id: null, escort_staff_id: null })).ok).toBe(false);
    const route = await ts.saveRoute(db, ids.A!, null, { name: "Lekki", bus_id: ids.bus! });
    ids.route = route.ok ? route.id : "";
    expect((await ts.saveStop(db, ids.A!, ids.route!, null, { name: "Admiralty Way", morning_time: "07:10", afternoon_time: "16:00" })).ok).toBe(true);
    expect((await ts.saveStop(db, ids.A!, ids.route!, null, { name: "Chevron", morning_time: null, afternoon_time: null })).ok).toBe(true);
    const routes = await ts.routeList(db, ids.A!);
    expect(routes[0]!.stops.map((s) => s.name)).toEqual(["Admiralty Way", "Chevron"]);
    expect(await ts.moveStop(db, ids.A!, routes[0]!.stops[1]!.id, "up")).toBe(true);
    const stops = (await ts.routeList(db, ids.A!))[0]!.stops;
    expect(stops.map((s) => s.name)).toEqual(["Chevron", "Admiralty Way"]);
    ids.stop = stops[1]!.id;
    const placed = await ts.assignStudents(db, { schoolId: ids.A!, actor: ids.admin!, ids: [ids.ada!, ids.bayo!, ids.chidi!], routeId: ids.route!, stopId: ids.stop! });
    expect(placed.ok && placed.count).toBe(2); // the other school's child is ignored
    expect((await db.from("students").select("transport").eq("id", ids.ada!).single()).data?.transport).toBe("bus");
    // Another school's route can't be used.
    expect((await ts.assignStudents(db, { schoolId: ids.B!, actor: ids.admin!, ids: [ids.chidi!], routeId: ids.route!, stopId: null })).ok).toBe(false);
    ids.device = await ins("devices", { school_id: ids.A, name: "Bus 1 reader", token_hash: ids.tokenHash, bus_id: ids.bus });
  });

  it("a bus reader does only its own job", async () => {
    const req = () => new NextRequest("http://localhost/api/bus", { headers: { authorization: `Bearer ${token}` } });
    const asBus = await ka.authenticateKiosk(req(), { bus: true });
    expect(asBus.ok && asBus.device.busId).toBe(ids.bus);
    const asGate = await ka.authenticateKiosk(req());
    expect(asGate.ok).toBe(false);
    expect(!asGate.ok && asGate.status).toBe(403);
    const asReader = await ka.authenticateKiosk(req(), { reader: true });
    expect(asReader.ok).toBe(false);
    const boot = await ts.busBoot(db, await device());
    expect(boot!.students.map((s) => s.first).sort()).toEqual(["Ada", "Bayo"]);
    expect(boot!.crew.map((c) => c.name)).toEqual(["Mr Driver"]);
    expect(JSON.stringify(boot)).not.toContain("+234");
  });

  it("going home: on, off, messages, the register, and the still-on alarm", async () => {
    const d = await device();
    await db.from("attendance").insert({ school_id: ids.A, holder_type: "student", holder_id: ids.ada, date: today(), sign_in_at: new Date(Date.now() - 6 * 3_600_000).toISOString() });
    // A child's card can't start a trip.
    expect((await ts.startTrip(db, d, { clientId: cid("trip"), direction: "home", startedAt: new Date(), staffUid: uids.ada!, offline: false }, { send: false })).ok).toBe(false);
    ids.trip = cid("trip");
    const started = await ts.startTrip(db, d, { clientId: ids.trip, direction: "home", startedAt: new Date(Date.now() - 30 * 60_000), staffUid: uids.driver!, offline: true }, { send: false });
    expect(started.ok && started.trip.startedBy).toBe("Mr Driver");
    // The same start sent twice is the same trip.
    expect((await ts.startTrip(db, d, { clientId: ids.trip, direction: "home", startedAt: new Date(), staffUid: uids.driver!, offline: false }, { send: false })).ok).toBe(true);
    expect((await db.from("bus_trips").select("id").eq("bus_id", ids.bus!)).data?.length).toBe(1);

    const onAt = new Date(Date.now() - 20 * 60_000);
    const tapId = cid("tap");
    const on = await ts.busTap(db, d, { uid: uids.ada!, clientId: tapId, tripClientId: ids.trip, tappedAt: onAt, offline: true }, { send: false });
    expect(on).toMatchObject({ kind: "student", action: "on", onList: true, stop: "Admiralty Way" });
    // Sent twice: one tap.
    expect(await ts.busTap(db, d, { uid: uids.ada!, clientId: tapId, tripClientId: ids.trip, tappedAt: onAt, offline: true }, { send: false })).toMatchObject({ action: "on" });
    expect((await db.from("bus_taps").select("id").eq("student_id", ids.ada!)).data?.length).toBe(1);
    // On the bus going home = out of school, and "left school" uses the gate's key (one message, gate or bus).
    expect((await db.from("attendance").select("sign_out_at").eq("holder_id", ids.ada!).single()).data?.sign_out_at).not.toBeNull();
    const left = (await db.from("sms_logs").select("type, dedupe_key, message").eq("student_id", ids.ada!).eq("type", "bus")).data ?? [];
    expect(left.map((m) => m.dedupe_key)).toEqual([`${ids.ada}:${today()}:bus:${ids.mum}`]);
    expect(left[0]!.message).toContain("left school on the bus");

    // Bayo gets on (no parent on file: nothing queued) and never gets off.
    expect(await ts.busTap(db, d, { uid: uids.bayo!, clientId: cid("tap"), tripClientId: ids.trip, tappedAt: new Date(Date.now() - 19 * 60_000), offline: true }, { send: false })).toMatchObject({ action: "on" });
    // Another school's card isn't known here.
    expect((await ts.busTap(db, d, { uid: uids.chidi!, clientId: cid("tap"), tripClientId: ids.trip, tappedAt: new Date(), offline: false }, { send: false })).kind).toBe("unknown");
    // A trip that doesn't exist.
    expect((await ts.busTap(db, d, { uid: uids.ada!, clientId: cid("tap"), tripClientId: cid("trip"), tappedAt: new Date(), offline: false }, { send: false })).kind).toBe("no_trip");

    const off = await ts.busTap(db, d, { uid: uids.ada!, clientId: cid("tap"), tripClientId: ids.trip, tappedAt: new Date(), offline: false }, { send: false });
    expect(off).toMatchObject({ action: "off" });
    const home = (await db.from("sms_logs").select("message").eq("student_id", ids.ada!).eq("type", "bus_home")).data ?? [];
    expect(home.length).toBe(1);
    expect(home[0]!.message).toContain("(their stop: Admiralty Way)");

    const board = await ts.todayBoard(db, ids.A!, TZ);
    expect(board.buses[0]!.onBoard.map((k) => k.name)).toEqual(["Bayo T."]);

    const ended = await ts.endTrip(db, d, { clientId: ids.trip, endedAt: new Date(), offline: false }, { send: false });
    expect(ended.ok && ended.still.map((s) => s.name)).toEqual(["Bayo T."]);
    expect((await db.from("bus_trips").select("still_on, ended_at").eq("client_id", ids.trip).single()).data?.still_on).toBe(1);
    expect((await db.from("notifications").select("kind").eq("school_id", ids.A!).eq("kind", "bus_still_on")).data?.length).toBe(1);
    // Ending twice changes nothing.
    expect((await ts.endTrip(db, d, { clientId: ids.trip, endedAt: new Date(), offline: false }, { send: false })).ok).toBe(true);
    expect((await db.from("notifications").select("kind").eq("school_id", ids.A!).eq("kind", "bus_still_on")).data?.length).toBe(1);
    // The parent's view: their stop and today's taps.
    const mine = await ts.childBus(db, ids.ada!, ids.A!, TZ);
    expect(mine).toMatchObject({ bus: "Bus 1", stop: "Admiralty Way", morning: "07:10" });
    expect(mine!.today.map((t) => t.kind)).toEqual(["on", "off"]);
  });

  it("late taps: recorded, but parents aren't told old news; very old taps refused", async () => {
    const d = await device();
    await ts.saveTransportSettings(db, ids.A!, ids.admin!, { board_alert: true, left_alert: true, home_alert: true });
    const trip = cid("trip");
    expect((await ts.startTrip(db, d, { clientId: trip, direction: "to_school", startedAt: new Date(Date.now() - 4 * 3_600_000), staffUid: uids.driver!, offline: true }, { send: false })).ok).toBe(true);
    expect(await ts.busTap(db, d, { uid: uids.ada!, clientId: cid("tap"), tripClientId: trip, tappedAt: new Date(Date.now() - 3 * 3_600_000), offline: true }, { send: false })).toMatchObject({ action: "on" });
    expect((await db.from("sms_logs").select("id").eq("student_id", ids.ada!).eq("type", "bus_board")).data?.length).toBe(0);
    expect((await ts.busTap(db, d, { uid: uids.bayo!, clientId: cid("tap"), tripClientId: trip, tappedAt: new Date(Date.now() - 30 * 3_600_000), offline: true }, { send: false })).kind).toBe("too_old");
    // A fresh morning tap is told (Bayo has no parent on file, so check Ada's by a new trip).
    const trip2 = cid("trip");
    expect((await ts.startTrip(db, d, { clientId: trip2, direction: "to_school", startedAt: new Date(), staffUid: uids.driver!, offline: false }, { send: false })).ok).toBe(true);
    // Starting a trip ended the one still open.
    expect((await db.from("bus_trips").select("ended_at").eq("client_id", trip).single()).data?.ended_at).not.toBeNull();
    expect(await ts.busTap(db, d, { uid: uids.ada!, clientId: cid("tap"), tripClientId: trip2, tappedAt: new Date(), offline: false }, { send: false })).toMatchObject({ action: "on" });
    expect((await db.from("sms_logs").select("id").eq("student_id", ids.ada!).eq("type", "bus_board")).data?.length).toBe(1);
  });

  it("walls, roles, and module off", async () => {
    await ins("buses", { school_id: ids.B, name: "B bus" });
    for (const k of ["director", "admin", "transport"]) {
      expect(await count(k, "buses")).toBe(1);
      expect(await count(k, "bus_taps")).toBeGreaterThan(0);
      expect(await count(k, "student_transport")).toBe(2);
    }
    expect(await count("teacher", "buses")).toBe(0);
    expect(await count("teacher", "bus_taps")).toBe(0);
    expect(await count("directorB", "buses")).toBe(1);
    expect(await count("directorB", "bus_taps")).toBe(0);
    expect(await count("directorB", "student_transport")).toBe(0);
    // The Transport officer reads class names (to find children by class).
    expect(await count("transport", "classes")).toBe(1);
    // No writes from the browser.
    const { data: changed } = await clients.transport!.from("buses").update({ name: "X" }).eq("id", ids.bus!).select("id");
    expect(changed ?? []).toEqual([]);
    const { error } = await clients.director!.from("bus_taps").insert({ school_id: ids.A, trip_id: ids.bus, student_id: ids.ada, kind: "on", tapped_at: new Date().toISOString(), client_id: cid("tap") });
    expect(error).not.toBeNull();
    // Module off hides everything, and the bus reader stops.
    await db.from("school_modules").upsert({ school_id: ids.A, module: "transport", enabled: false });
    expect(await count("director", "buses")).toBe(0);
    expect(await count("transport", "bus_taps")).toBe(0);
    const plans = await import("@/lib/plans");
    expect(await plans.schoolHas(db, ids.A!, "transport")).toBe(false);
    await db.from("school_modules").delete().eq("school_id", ids.A!).eq("module", "transport");
    expect(await count("director", "buses")).toBe(1);
  });

  it("taking children off the bus and removing a route", async () => {
    expect(await ts.unassignStudents(db, ids.A!, [ids.bayo!])).toBe(1);
    expect((await db.from("students").select("transport").eq("id", ids.bayo!).single()).data?.transport).toBe("parent");
    expect(await ts.removeRoute(db, ids.A!, ids.route!)).toBe(1);
    expect(await ts.removeBus(db, ids.A!, ids.bus!)).toBe(true);
    expect((await db.from("devices").select("revoked_at").eq("id", ids.device!).single()).data?.revoked_at).not.toBeNull();
    // Past trips are kept.
    expect((await db.from("bus_trips").select("id").eq("bus_id", ids.bus!)).data?.length).toBe(3);
  });
});
