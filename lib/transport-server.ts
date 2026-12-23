/**
 * Transport (server only): set-up, the bus reader, today's board and the parent's view.
 * Callers check the role, the module and the school first; every query here is scoped to that school.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { normaliseUid } from "@/lib/nfc";
import { tillCardUid } from "@/lib/pos-server";
import { friendlyTime, localDate, localHour } from "@/lib/time";
import { busDepartureMessage } from "@/lib/handover";
import { directorPhones } from "@/lib/payroll-server";
import { processOutbox } from "@/lib/alerts";
import {
  MAX_OFFLINE_MS, busBoardMessage, busHomeMessage, messageFor, nextTap, shortName, stillOn, stillOnMessage, suggestedDirection, worthTelling,
  type Direction, type TapKind,
} from "@/lib/transport";
import type { KioskDevice } from "@/lib/kiosk-auth";

type Db = SupabaseClient;
export type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string };

export type TransportSettings = { board_alert: boolean; left_alert: boolean; home_alert: boolean };
export const DEFAULT_TRANSPORT_SETTINGS: TransportSettings = { board_alert: false, left_alert: true, home_alert: true };

const one = <T>(v: unknown): T | null => (Array.isArray(v) ? (v[0] ?? null) : (v ?? null)) as T | null;

// ------------------------------------------------------------------ settings

export async function transportSettings(db: Db, schoolId: string): Promise<TransportSettings> {
  const { data } = await db.from("transport_settings").select("board_alert, left_alert, home_alert").eq("school_id", schoolId).maybeSingle();
  return data ? (data as TransportSettings) : DEFAULT_TRANSPORT_SETTINGS;
}

export async function saveTransportSettings(db: Db, schoolId: string, actor: string, s: TransportSettings): Promise<boolean> {
  const { error } = await db.from("transport_settings").upsert({ school_id: schoolId, ...s, updated_by: actor, updated_at: new Date().toISOString() });
  if (error) console.error("transport settings", error.code);
  return !error;
}

// ------------------------------------------------------------------ set-up: buses, routes, stops

export type StaffOption = { id: string; name: string };
export async function staffOptions(db: Db, schoolId: string): Promise<StaffOption[]> {
  const { data } = await db.from("staff").select("id, name").eq("school_id", schoolId).eq("status", "active").order("name").limit(500);
  return (data ?? []) as StaffOption[];
}

export type BusRow = {
  id: string; name: string; plate: string | null; seats: number | null;
  driver: StaffOption | null; escort: StaffOption | null; routes: { id: string; name: string }[]; children: number; readers: number;
};

export async function busList(db: Db, schoolId: string): Promise<BusRow[]> {
  const [{ data: buses }, { data: routes }, { data: kids }, { data: devices }] = await Promise.all([
    db.from("buses").select("id, name, plate, seats, driver:driver_staff_id(id, name), escort:escort_staff_id(id, name)").eq("school_id", schoolId).eq("active", true).order("name"),
    db.from("bus_routes").select("id, name, bus_id").eq("school_id", schoolId).eq("active", true).order("name"),
    db.from("student_transport").select("route_id, students!inner(status)").eq("school_id", schoolId).eq("students.status", "active").limit(20000),
    db.from("devices").select("bus_id").eq("school_id", schoolId).is("revoked_at", null).not("bus_id", "is", null),
  ]);
  const perRoute = new Map<string, number>();
  for (const k of kids ?? []) perRoute.set(k.route_id as string, (perRoute.get(k.route_id as string) ?? 0) + 1);
  return (buses ?? []).map((b) => {
    const rs = (routes ?? []).filter((r) => r.bus_id === b.id).map((r) => ({ id: r.id as string, name: r.name as string }));
    return {
      id: b.id as string, name: b.name as string, plate: (b.plate as string | null) ?? null, seats: (b.seats as number | null) ?? null,
      driver: one<StaffOption>(b.driver), escort: one<StaffOption>(b.escort), routes: rs,
      children: rs.reduce((n, r) => n + (perRoute.get(r.id) ?? 0), 0),
      readers: (devices ?? []).filter((d) => d.bus_id === b.id).length,
    };
  });
}

export type BusInput = { name: string; plate: string | null; seats: number | null; driver_staff_id: string | null; escort_staff_id: string | null };

const DUPLICATE = "23505";
export async function saveBus(db: Db, schoolId: string, id: string | null, input: BusInput): Promise<Result<{ id: string }>> {
  const q = id
    ? db.from("buses").update(input).eq("id", id).eq("school_id", schoolId).eq("active", true).select("id").maybeSingle()
    : db.from("buses").insert({ school_id: schoolId, ...input }).select("id").single();
  const { data, error } = await q;
  if (error?.code === DUPLICATE) return { ok: false, error: "There's already a bus with that name." };
  if (error?.message?.includes("cross_school")) return { ok: false, error: "Choose staff from your school." };
  if (error || !data) { if (error) console.error("save bus", error.code); return { ok: false, error: "Couldn't save the bus. Try again." }; }
  return { ok: true, id: data.id as string };
}

/** A bus taken out of service: its routes keep their children but have no bus; its readers stop working. */
export async function removeBus(db: Db, schoolId: string, id: string): Promise<boolean> {
  const { data } = await db.from("buses").update({ active: false }).eq("id", id).eq("school_id", schoolId).eq("active", true).select("id").maybeSingle();
  if (!data) return false;
  await Promise.all([
    db.from("bus_routes").update({ bus_id: null }).eq("bus_id", id).eq("school_id", schoolId),
    db.from("devices").update({ revoked_at: new Date().toISOString() }).eq("bus_id", id).eq("school_id", schoolId).is("revoked_at", null),
  ]);
  return true;
}

export type StopRow = { id: string; name: string; position: number; morning_time: string | null; afternoon_time: string | null; children: number };
export type RouteRow = { id: string; name: string; bus: { id: string; name: string } | null; stops: StopRow[]; children: number };

export async function routeList(db: Db, schoolId: string): Promise<RouteRow[]> {
  const [{ data: routes }, { data: stops }, { data: kids }] = await Promise.all([
    db.from("bus_routes").select("id, name, buses(id, name, active)").eq("school_id", schoolId).eq("active", true).order("name"),
    db.from("bus_stops").select("id, route_id, name, position, morning_time, afternoon_time").eq("school_id", schoolId).order("position"),
    db.from("student_transport").select("route_id, stop_id, students!inner(status)").eq("school_id", schoolId).eq("students.status", "active").limit(20000),
  ]);
  return (routes ?? []).map((r) => {
    const bus = one<{ id: string; name: string; active: boolean }>(r.buses);
    const mine = (kids ?? []).filter((k) => k.route_id === r.id);
    return {
      id: r.id as string, name: r.name as string, bus: bus?.active ? { id: bus.id, name: bus.name } : null, children: mine.length,
      stops: (stops ?? []).filter((s) => s.route_id === r.id).map((s) => ({
        id: s.id as string, name: s.name as string, position: s.position as number,
        morning_time: (s.morning_time as string | null)?.slice(0, 5) ?? null, afternoon_time: (s.afternoon_time as string | null)?.slice(0, 5) ?? null,
        children: mine.filter((k) => k.stop_id === s.id).length,
      })),
    };
  });
}

async function busInSchool(db: Db, schoolId: string, busId: string | null): Promise<boolean> {
  if (!busId) return true;
  const { data } = await db.from("buses").select("id").eq("id", busId).eq("school_id", schoolId).eq("active", true).maybeSingle();
  return !!data;
}

export async function saveRoute(db: Db, schoolId: string, id: string | null, input: { name: string; bus_id: string | null }): Promise<Result<{ id: string }>> {
  if (!(await busInSchool(db, schoolId, input.bus_id))) return { ok: false, error: "Choose one of your buses." };
  const q = id
    ? db.from("bus_routes").update(input).eq("id", id).eq("school_id", schoolId).eq("active", true).select("id").maybeSingle()
    : db.from("bus_routes").insert({ school_id: schoolId, ...input }).select("id").single();
  const { data, error } = await q;
  if (error?.code === DUPLICATE) return { ok: false, error: "There's already a route with that name." };
  if (error || !data) { if (error) console.error("save route", error.code); return { ok: false, error: "Couldn't save the route. Try again." }; }
  return { ok: true, id: data.id as string };
}

/** A route taken out of use: its children come off the bus list (their "Going home" setting stays as it is). */
export async function removeRoute(db: Db, schoolId: string, id: string): Promise<number | null> {
  const { data } = await db.from("bus_routes").update({ active: false }).eq("id", id).eq("school_id", schoolId).eq("active", true).select("id").maybeSingle();
  if (!data) return null;
  const { data: gone } = await db.from("student_transport").delete().eq("route_id", id).eq("school_id", schoolId).select("student_id");
  return gone?.length ?? 0;
}

async function routeInSchool(db: Db, schoolId: string, routeId: string): Promise<boolean> {
  const { data } = await db.from("bus_routes").select("id").eq("id", routeId).eq("school_id", schoolId).eq("active", true).maybeSingle();
  return !!data;
}

export async function saveStop(db: Db, schoolId: string, routeId: string, id: string | null, input: { name: string; morning_time: string | null; afternoon_time: string | null }): Promise<Result> {
  if (!(await routeInSchool(db, schoolId, routeId))) return { ok: false, error: "That route no longer exists." };
  if (id) {
    const { data, error } = await db.from("bus_stops").update(input).eq("id", id).eq("route_id", routeId).eq("school_id", schoolId).select("id").maybeSingle();
    if (error || !data) return { ok: false, error: "Couldn't save the stop. Try again." };
    return { ok: true };
  }
  const { data: last } = await db.from("bus_stops").select("position").eq("route_id", routeId).order("position", { ascending: false }).limit(1).maybeSingle();
  const position = last ? (last.position as number) + 1 : 0;
  if (position > 200) return { ok: false, error: "A route can have up to 200 stops." };
  const { error } = await db.from("bus_stops").insert({ school_id: schoolId, route_id: routeId, position, ...input });
  if (error) { console.error("add stop", error.code); return { ok: false, error: "Couldn't add the stop. Try again." }; }
  return { ok: true };
}

export async function removeStop(db: Db, schoolId: string, id: string): Promise<boolean> {
  const { data } = await db.from("bus_stops").delete().eq("id", id).eq("school_id", schoolId).select("id").maybeSingle();
  return !!data;
}

/** Moves a stop one place earlier or later on its route. */
export async function moveStop(db: Db, schoolId: string, id: string, dir: "up" | "down"): Promise<boolean> {
  const { data: s } = await db.from("bus_stops").select("id, route_id, position").eq("id", id).eq("school_id", schoolId).maybeSingle();
  if (!s) return false;
  const { data: all } = await db.from("bus_stops").select("id, position").eq("route_id", s.route_id).order("position").order("created_at");
  const list = (all ?? []).map((x) => x.id as string);
  const i = list.indexOf(id);
  const j = dir === "up" ? i - 1 : i + 1;
  if (i < 0 || j < 0 || j >= list.length) return false;
  [list[i], list[j]] = [list[j]!, list[i]!];
  await Promise.all(list.map((sid, pos) => db.from("bus_stops").update({ position: pos }).eq("id", sid).eq("school_id", schoolId)));
  return true;
}

// ------------------------------------------------------------------ children per bus

export type TransportStudent = {
  id: string; name: string; className: string | null; classId: string | null; transport: string;
  route: { id: string; name: string } | null; stop: { id: string; name: string } | null; bus: string | null;
};

export async function transportStudents(db: Db, schoolId: string, f: { classId?: string | null; routeId?: string | null; onlyBus?: boolean }): Promise<TransportStudent[]> {
  let sq = db.from("students").select("id, first_name, last_name, class_id, transport, classes(name)").eq("school_id", schoolId).eq("status", "active")
    .order("first_name").order("last_name").limit(1000);
  if (f.classId) sq = sq.eq("class_id", f.classId);
  const [{ data: students }, { data: links }] = await Promise.all([
    sq,
    db.from("student_transport").select("student_id, route_id, stop_id, bus_routes(name, buses(name, active)), bus_stops(name)").eq("school_id", schoolId).limit(20000),
  ]);
  const linkOf = new Map((links ?? []).map((l) => [l.student_id as string, l]));
  return (students ?? []).flatMap((s) => {
    const l = linkOf.get(s.id as string);
    if (f.routeId && l?.route_id !== f.routeId) return [];
    if (f.onlyBus && !l) return [];
    const route = one<{ name: string; buses: unknown }>(l?.bus_routes);
    const bus = one<{ name: string; active: boolean }>(route?.buses);
    const stop = one<{ name: string }>(l?.bus_stops);
    return [{
      id: s.id as string, name: `${s.first_name} ${s.last_name}`, classId: (s.class_id as string | null) ?? null,
      className: one<{ name: string }>(s.classes)?.name ?? null, transport: (s.transport as string) ?? "parent",
      route: l && route ? { id: l.route_id as string, name: route.name } : null,
      stop: l?.stop_id && stop ? { id: l.stop_id as string, name: stop.name } : null,
      bus: bus?.active ? bus.name : null,
    }];
  });
}

/** Puts children on a route (and stop). They're marked "School bus" for the gate too. */
export async function assignStudents(db: Db, o: { schoolId: string; actor: string; ids: string[]; routeId: string; stopId: string | null }): Promise<Result<{ count: number }>> {
  if (!o.ids.length) return { ok: false, error: "Choose at least one child." };
  if (!(await routeInSchool(db, o.schoolId, o.routeId))) return { ok: false, error: "Choose one of your routes." };
  if (o.stopId) {
    const { data: stop } = await db.from("bus_stops").select("id").eq("id", o.stopId).eq("route_id", o.routeId).maybeSingle();
    if (!stop) return { ok: false, error: "Choose a stop on that route." };
  }
  const { data: kids } = await db.from("students").select("id").eq("school_id", o.schoolId).eq("status", "active").in("id", o.ids);
  const ids = (kids ?? []).map((k) => k.id as string);
  if (!ids.length) return { ok: false, error: "Those children aren't in your school." };
  const now = new Date().toISOString();
  const { error } = await db.from("student_transport").upsert(ids.map((id) => ({ student_id: id, school_id: o.schoolId, route_id: o.routeId, stop_id: o.stopId, updated_by: o.actor, updated_at: now })));
  if (error) { console.error("assign bus", error.code); return { ok: false, error: "Couldn't save. Try again." }; }
  await db.from("students").update({ transport: "bus" }).eq("school_id", o.schoolId).in("id", ids).neq("transport", "bus");
  return { ok: true, count: ids.length };
}

/** Takes children off the bus list. Their "Going home" setting goes back to "Parent pickup". */
export async function unassignStudents(db: Db, schoolId: string, ids: string[]): Promise<number> {
  if (!ids.length) return 0;
  const { data } = await db.from("student_transport").delete().eq("school_id", schoolId).in("student_id", ids).select("student_id");
  const gone = (data ?? []).map((d) => d.student_id as string);
  if (gone.length) await db.from("students").update({ transport: "parent" }).eq("school_id", schoolId).in("id", gone);
  return gone.length;
}

// ------------------------------------------------------------------ the bus reader

type Device = Pick<KioskDevice, "id" | "name" | "school"> & { busId?: string | null };

export type BusStudent = { id: string; first: string; initial: string; uids: string[]; stop: string | null; stopPos: number | null; route: string };
export type BusTripState = {
  clientId: string; direction: Direction; startedAt: string; startedBy: string | null;
  /** Each child's last tap on this trip. */
  taps: Record<string, { kind: TapKind; at: string }>;
};
export type BusBoot = {
  school: { name: string; logo_url: string | null };
  bus: { id: string; name: string; plate: string | null };
  routes: { id: string; name: string }[];
  students: BusStudent[];
  /** The driver's and escort's cards, so a trip can start without signal. */
  crew: { id: string; name: string; uids: string[] }[];
  trip: BusTripState | null;
  suggested: Direction;
  now: string;
};

async function busOf(db: Db, device: Device) {
  if (!device.busId) return null;
  const { data } = await db.from("buses").select("id, name, plate, driver_staff_id, escort_staff_id").eq("id", device.busId).eq("school_id", device.school.id).eq("active", true).maybeSingle();
  return data;
}

async function openTrip(db: Db, busId: string, date: string) {
  const { data } = await db.from("bus_trips").select("id, client_id, direction, started_at, ended_at, staff:started_by(name)")
    .eq("bus_id", busId).eq("date", date).is("ended_at", null).order("started_at", { ascending: false }).limit(1).maybeSingle();
  return data;
}

export async function busBoot(db: Db, device: Device): Promise<BusBoot | null> {
  const school = device.school;
  const bus = await busOf(db, device);
  if (!bus) return null;
  const now = new Date();
  const date = localDate(now, school.timezone);
  const { data: routes } = await db.from("bus_routes").select("id, name").eq("bus_id", bus.id).eq("active", true).order("name");
  const routeIds = (routes ?? []).map((r) => r.id as string);
  const { data: links } = routeIds.length
    ? await db.from("student_transport").select("student_id, route_id, bus_stops(name, position), students!inner(first_name, last_name, status)").in("route_id", routeIds).eq("students.status", "active").limit(2000)
    : { data: [] };
  const ids = (links ?? []).map((l) => l.student_id as string);
  const crewIds = [bus.driver_staff_id, bus.escort_staff_id].filter((x): x is string => !!x);
  const [{ data: cards }, { data: crew }, trip] = await Promise.all([
    ids.length || crewIds.length ? db.from("cards").select("uid, holder_id").eq("school_id", school.id).eq("status", "active").in("holder_id", [...ids, ...crewIds]) : Promise.resolve({ data: [] }),
    crewIds.length ? db.from("staff").select("id, name").in("id", crewIds).eq("status", "active") : Promise.resolve({ data: [] }),
    openTrip(db, bus.id as string, date),
  ]);
  const uidsOf = new Map<string, string[]>();
  for (const c of cards ?? []) uidsOf.set(c.holder_id as string, [...(uidsOf.get(c.holder_id as string) ?? []), c.uid as string]);
  const routeName = new Map((routes ?? []).map((r) => [r.id as string, r.name as string]));
  let tripState: BusTripState | null = null;
  if (trip) {
    const { data: taps } = await db.from("bus_taps").select("student_id, kind, tapped_at").eq("trip_id", trip.id).order("tapped_at");
    const last: BusTripState["taps"] = {};
    for (const t of taps ?? []) last[t.student_id as string] = { kind: t.kind as TapKind, at: t.tapped_at as string };
    tripState = { clientId: trip.client_id as string, direction: trip.direction as Direction, startedAt: trip.started_at as string, startedBy: one<{ name: string }>(trip.staff)?.name ?? null, taps: last };
  }
  return {
    school: { name: school.name, logo_url: school.logo_url },
    bus: { id: bus.id as string, name: bus.name as string, plate: (bus.plate as string | null) ?? null },
    routes: (routes ?? []).map((r) => ({ id: r.id as string, name: r.name as string })),
    students: (links ?? []).map((l) => {
      const s = one<{ first_name: string; last_name: string }>(l.students)!;
      const stop = one<{ name: string; position: number }>(l.bus_stops);
      return {
        id: l.student_id as string, first: s.first_name, initial: (s.last_name ?? "").trim().slice(0, 1).toUpperCase(), uids: uidsOf.get(l.student_id as string) ?? [],
        stop: stop?.name ?? null, stopPos: stop?.position ?? null, route: routeName.get(l.route_id as string) ?? "",
      };
    }).sort((a, b) => (a.stopPos ?? 999) - (b.stopPos ?? 999) || a.first.localeCompare(b.first)),
    crew: (crew ?? []).map((c) => ({ id: c.id as string, name: c.name as string, uids: uidsOf.get(c.id as string) ?? [] })),
    trip: tripState,
    suggested: suggestedDirection(localHour(now, school.timezone)),
    now: now.toISOString(),
  };
}

/** The time a reader says a tap or trip happened: kept when it was saved offline and is believable, else now. */
function whenMade(at: Date, offline: boolean, now: Date): Date | null {
  if (!offline) return now;
  if (at > now) return now;
  return now.getTime() - at.getTime() <= MAX_OFFLINE_MS ? at : null;
}

async function cardHolder(db: Db, schoolId: string, rawUid: string) {
  const raw = normaliseUid(rawUid);
  if (!raw) return null;
  const uid = await tillCardUid(db, schoolId, raw);
  const { data } = await db.from("cards").select("holder_type, holder_id, status").eq("school_id", schoolId).eq("uid", uid).maybeSingle();
  return data;
}

export type StartTripResult = Result<{ trip: BusTripState; ended: number }>;

/** The escort's card starts a trip (the same client id twice is the same trip). A trip still open on this bus ends first. */
export async function startTrip(db: Db, device: Device, input: { clientId: string; direction: Direction; startedAt: Date; staffUid: string; offline: boolean }, opts: { send?: boolean } = {}): Promise<StartTripResult> {
  const school = device.school;
  const bus = await busOf(db, device);
  if (!bus) return { ok: false, error: "This reader's bus no longer exists. Ask the school admin." };
  const { data: same } = await db.from("bus_trips").select("client_id, direction, started_at, bus_id, staff:started_by(name)").eq("client_id", input.clientId).maybeSingle();
  if (same) {
    if (same.bus_id !== bus.id) return { ok: false, error: "That trip belongs to another bus." };
    return { ok: true, ended: 0, trip: { clientId: same.client_id as string, direction: same.direction as Direction, startedAt: same.started_at as string, startedBy: one<{ name: string }>(same.staff)?.name ?? null, taps: {} } };
  }
  const now = new Date();
  const startedAt = whenMade(input.startedAt, input.offline, now);
  if (!startedAt) return { ok: false, error: "That trip is too old to record." };
  const card = await cardHolder(db, school.id, input.staffUid);
  if (!card || card.holder_type !== "staff" || card.status !== "active") return { ok: false, error: "Tap a staff card to start the trip." };
  const { data: staff } = await db.from("staff").select("id, name, status").eq("id", card.holder_id).eq("school_id", school.id).maybeSingle();
  if (!staff || staff.status !== "active") return { ok: false, error: "This staff card isn't active." };

  // Any trip still open on this bus ends now (the still-on check runs for it).
  const { data: open } = await db.from("bus_trips").select("client_id").eq("bus_id", bus.id).is("ended_at", null).lte("started_at", startedAt.toISOString());
  let ended = 0;
  for (const t of open ?? []) { const r = await endTrip(db, device, { clientId: t.client_id as string, endedAt: startedAt, offline: false }, opts); if (r.ok) ended++; }

  const { error } = await db.from("bus_trips").insert({
    school_id: school.id, bus_id: bus.id, device_id: device.id, client_id: input.clientId, direction: input.direction,
    date: localDate(startedAt, school.timezone), started_at: startedAt.toISOString(), started_by: staff.id,
  });
  if (error && error.code !== DUPLICATE) { console.error("start trip", error.code); return { ok: false, error: "Couldn't start the trip. Try again." }; }
  return { ok: true, ended, trip: { clientId: input.clientId, direction: input.direction, startedAt: startedAt.toISOString(), startedBy: staff.name as string, taps: {} } };
}

export type BusTapResult =
  | { kind: "student"; id: string; first: string; initial: string; action: TapKind | "same"; onList: boolean; stop: string | null }
  | { kind: "staff"; name: string }
  | { kind: "no_trip" }
  | { kind: "unknown" }
  | { kind: "inactive" }
  | { kind: "too_old" };

type Guardian = { id: string; phone: string };

async function guardiansOf(db: Db, studentId: string): Promise<Guardian[]> {
  const { data } = await db.from("student_guardians").select("guardians(id, phone)").eq("student_id", studentId);
  return (data ?? []).map((l) => one<Guardian>(l.guardians)).filter((g): g is Guardian => !!g?.phone);
}

/** A child's tap on the bus: on or off, then the register (going home) and the parents' messages. */
export async function busTap(db: Db, device: Device, input: { uid: string; clientId: string; tripClientId: string; tappedAt: Date; offline: boolean }, opts: { send?: boolean } = {}): Promise<BusTapResult> {
  const school = device.school;
  const bus = await busOf(db, device);
  if (!bus) return { kind: "no_trip" };
  const { data: trip } = await db.from("bus_trips").select("id, direction, date, bus_id, ended_at").eq("client_id", input.tripClientId).maybeSingle();
  if (!trip || trip.bus_id !== bus.id) return { kind: "no_trip" };
  const now = new Date();
  const tappedAt = whenMade(input.tappedAt, input.offline, now);
  if (!tappedAt) return { kind: "too_old" };

  const card = await cardHolder(db, school.id, input.uid);
  if (!card) return { kind: "unknown" };
  if (card.status !== "active") return { kind: "inactive" };
  if (card.holder_type === "staff") {
    const { data: staff } = await db.from("staff").select("name").eq("id", card.holder_id).eq("school_id", school.id).maybeSingle();
    return staff ? { kind: "staff", name: staff.name as string } : { kind: "unknown" };
  }
  const { data: st } = await db.from("students").select("id, first_name, last_name, status").eq("id", card.holder_id).eq("school_id", school.id).maybeSingle();
  if (!st || st.status !== "active") return { kind: "inactive" };
  const base = { kind: "student" as const, id: st.id as string, first: st.first_name as string, initial: ((st.last_name as string) ?? "").trim().slice(0, 1).toUpperCase() };

  // A repeat of a tap already saved (an offline tap sent twice): answer as before.
  const { data: dup } = await db.from("bus_taps").select("kind, on_list, bus_stops(name)").eq("client_id", input.clientId).maybeSingle();
  if (dup) return { ...base, action: dup.kind as TapKind, onList: dup.on_list as boolean, stop: one<{ name: string }>(dup.bus_stops)?.name ?? null };

  const [{ data: link }, { data: last }] = await Promise.all([
    db.from("student_transport").select("route_id, stop_id, bus_routes(bus_id, active), bus_stops(name)").eq("student_id", st.id).maybeSingle(),
    db.from("bus_taps").select("kind, tapped_at").eq("trip_id", trip.id).eq("student_id", st.id).lte("tapped_at", tappedAt.toISOString()).order("tapped_at", { ascending: false }).limit(1).maybeSingle(),
  ]);
  const route = one<{ bus_id: string | null; active: boolean }>(link?.bus_routes);
  const onList = !!route?.active && route.bus_id === bus.id;
  const stopName = one<{ name: string }>(link?.bus_stops)?.name ?? null;
  const action = nextTap(last ? { kind: last.kind as TapKind, at: last.tapped_at as string } : null, tappedAt);
  if (action === "same") return { ...base, action, onList, stop: stopName };

  const { error } = await db.from("bus_taps").insert({
    school_id: school.id, trip_id: trip.id, student_id: st.id, kind: action, tapped_at: tappedAt.toISOString(),
    client_id: input.clientId, offline: input.offline, on_list: onList, stop_id: (link?.stop_id as string | null) ?? null,
  });
  if (error?.code === DUPLICATE) return { ...base, action, onList, stop: stopName };
  if (error) throw new Error(`bus tap failed: ${error.code}`);

  const direction = trip.direction as Direction;
  const date = localDate(tappedAt, school.timezone);
  // Going home: on the bus means out of school (unless they already tapped out at the gate).
  if (direction === "home" && action === "on") {
    await db.from("attendance").update({ sign_out_at: tappedAt.toISOString() })
      .eq("school_id", school.id).eq("holder_type", "student").eq("holder_id", st.id).eq("date", date)
      .not("sign_in_at", "is", null).is("sign_out_at", null);
  }

  const settings = await transportSettings(db, school.id);
  const type = messageFor(direction, action, settings);
  if (type && worthTelling(tappedAt, now)) {
    const guardians = await guardiansOf(db, st.id as string);
    if (guardians.length) {
      const child = `${st.first_name} ${st.last_name}`;
      const time = friendlyTime(tappedAt, school.timezone);
      const message = type === "bus" ? busDepartureMessage({ child, time, school: school.name })
        : type === "bus_home" ? busHomeMessage({ school: school.name, child, bus: bus.name as string, time, stop: stopName })
        : busBoardMessage({ school: school.name, child, bus: bus.name as string, time });
      // "Left school" shares the gate's key: a child who taps out at the gate and on the bus gets one message.
      const key = (g: Guardian) => (type === "bus" ? `${st.id}:${date}:bus:${g.id}` : `${type}:${trip.id}:${st.id}:${g.id}`);
      const vars = type === "bus" ? { "1": child, "2": school.name, "3": time } : { "1": child, "2": school.name, "3": time, "4": bus.name as string, ...(type === "bus_home" ? { "5": stopName ?? "" } : {}) };
      const { error: e2 } = await db.from("sms_logs").upsert(
        guardians.map((g) => ({ school_id: school.id, student_id: st.id, guardian_id: g.id, phone: g.phone, message, type, vars, dedupe_key: key(g) })),
        { onConflict: "dedupe_key", ignoreDuplicates: true },
      );
      if (e2) console.error("bus message", e2.code);
      else if (opts.send !== false) await processOutbox(db, { limit: 20, schoolId: school.id });
    }
  }
  return { ...base, action, onList, stop: stopName };
}

export type EndTripResult = Result<{ still: { id: string; name: string }[] }>;

/** Ends a trip. Children still tapped on raise the alarm: a dashboard notice and a WhatsApp to the Director. */
export async function endTrip(db: Db, device: Device, input: { clientId: string; endedAt: Date; offline: boolean }, opts: { send?: boolean } = {}): Promise<EndTripResult> {
  const school = device.school;
  const bus = await busOf(db, device);
  const { data: trip } = await db.from("bus_trips").select("id, bus_id, started_at, ended_at, still_on").eq("client_id", input.clientId).eq("school_id", school.id).maybeSingle();
  if (!trip || !bus || trip.bus_id !== bus.id) return { ok: false, error: "That trip isn't on this bus." };
  const { data: taps } = await db.from("bus_taps").select("student_id, kind, tapped_at").eq("trip_id", trip.id);
  const ids = stillOn((taps ?? []) as { student_id: string; kind: TapKind; tapped_at: string }[]);
  const { data: kids } = ids.length ? await db.from("students").select("id, first_name, last_name").in("id", ids) : { data: [] };
  const still = (kids ?? []).map((k) => ({ id: k.id as string, name: shortName(k.first_name as string, k.last_name as string) }));
  if (trip.ended_at) return { ok: true, still };

  const now = new Date();
  let endedAt = whenMade(input.endedAt, input.offline, now) ?? now;
  if (endedAt < new Date(trip.started_at as string)) endedAt = new Date(trip.started_at as string);
  const { data: done } = await db.from("bus_trips").update({ ended_at: endedAt.toISOString(), still_on: still.length }).eq("id", trip.id).is("ended_at", null).select("id").maybeSingle();
  if (!done || !still.length) return { ok: true, still };

  const time = friendlyTime(endedAt, school.timezone);
  const message = stillOnMessage({ school: school.name, bus: bus.name as string, time, names: still.map((s) => s.name) });
  await db.from("notifications").insert({ school_id: school.id, kind: "bus_still_on", message, dedupe_key: `bus_still_on:${trip.id}` })
    .then(({ error }) => error && error.code !== DUPLICATE && console.error("bus notice", error.code));
  const phones = await directorPhones(db, school.id);
  if (phones.length) {
    const { error } = await db.from("sms_logs").upsert(
      phones.map((phone) => ({ school_id: school.id, phone, type: "bus_alert", message, vars: { "1": bus.name as string, "2": String(still.length), "3": time, "4": still.map((s) => s.name).join(", ") }, dedupe_key: `bus_alert:${trip.id}:${phone}` })),
      { onConflict: "dedupe_key", ignoreDuplicates: true },
    );
    if (error) console.error("bus alert", error.code);
    else if (opts.send !== false) await processOutbox(db, { limit: 10, schoolId: school.id });
  }
  return { ok: true, still };
}

// ------------------------------------------------------------------ today's board and trip history

export type BoardBus = {
  id: string; name: string; plate: string | null; children: number;
  trip: { id: string; direction: Direction; startedAt: string; endedAt: string | null; startedBy: string | null; stillOn: number | null } | null;
  onBoard: { id: string; name: string; stop: string | null }[];
  notYet: { id: string; name: string; stop: string | null }[];
  offCount: number;
  readers: number;
};

export async function todayBoard(db: Db, schoolId: string, timezone: string): Promise<{ date: string; buses: BoardBus[]; alerts: { id: string; bus: string; at: string; count: number }[] }> {
  const date = localDate(new Date(), timezone);
  const [buses, { data: trips }, { data: links }] = await Promise.all([
    busList(db, schoolId),
    db.from("bus_trips").select("id, bus_id, direction, started_at, ended_at, still_on, staff:started_by(name)").eq("school_id", schoolId).eq("date", date).order("started_at", { ascending: false }),
    db.from("student_transport").select("student_id, route_id, bus_routes!inner(bus_id, active), bus_stops(name, position), students!inner(first_name, last_name, status)").eq("school_id", schoolId).eq("students.status", "active").limit(20000),
  ]);
  const latest = new Map<string, NonNullable<typeof trips>[number]>();
  for (const t of trips ?? []) if (!latest.has(t.bus_id as string)) latest.set(t.bus_id as string, t);
  const tripIds = [...latest.values()].map((t) => t.id as string);
  const [{ data: taps }, { data: att }] = await Promise.all([
    tripIds.length ? db.from("bus_taps").select("trip_id, student_id, kind, tapped_at, students(first_name, last_name), bus_stops(name)").in("trip_id", tripIds).order("tapped_at").limit(20000) : Promise.resolve({ data: [] }),
    db.from("attendance").select("holder_id, sign_in_at, sign_out_at").eq("school_id", schoolId).eq("holder_type", "student").eq("date", date).limit(20000),
  ]);
  const attOf = new Map((att ?? []).map((a) => [a.holder_id as string, a]));
  const kidName = (s: unknown) => { const x = one<{ first_name: string; last_name: string }>(s); return x ? shortName(x.first_name, x.last_name) : "A child"; };

  const board = buses.map((b): BoardBus => {
    const t = latest.get(b.id);
    const mine = (links ?? []).filter((l) => { const r = one<{ bus_id: string; active: boolean }>(l.bus_routes); return r?.active && r.bus_id === b.id; })
      .sort((x, y) => (one<{ position: number }>(x.bus_stops)?.position ?? 999) - (one<{ position: number }>(y.bus_stops)?.position ?? 999));
    if (!t) return { id: b.id, name: b.name, plate: b.plate, children: b.children, trip: null, onBoard: [], notYet: [], offCount: 0, readers: b.readers };
    const tripTaps = (taps ?? []).filter((x) => x.trip_id === t.id);
    const lastOf = new Map<string, (typeof tripTaps)[number]>();
    for (const x of tripTaps) lastOf.set(x.student_id as string, x);
    const onBoard = [...lastOf.values()].filter((x) => x.kind === "on").map((x) => ({ id: x.student_id as string, name: kidName(x.students), stop: one<{ name: string }>(x.bus_stops)?.name ?? null }));
    const offCount = [...lastOf.values()].filter((x) => x.kind === "off").length;
    // Not on yet: going home, children in school today who haven't tapped on; to school, children on the list who haven't.
    const notYet = mine.filter((l) => {
      if (lastOf.has(l.student_id as string)) return false;
      if (t.direction !== "home") return true;
      const a = attOf.get(l.student_id as string);
      return !!a?.sign_in_at && !a.sign_out_at;
    }).map((l) => ({ id: l.student_id as string, name: kidName(l.students), stop: one<{ name: string }>(l.bus_stops)?.name ?? null }));
    return {
      id: b.id, name: b.name, plate: b.plate, children: b.children, readers: b.readers, onBoard, notYet, offCount,
      trip: { id: t.id as string, direction: t.direction as Direction, startedAt: t.started_at as string, endedAt: (t.ended_at as string | null) ?? null, startedBy: one<{ name: string }>(t.staff)?.name ?? null, stillOn: (t.still_on as number | null) ?? null },
    };
  });
  const busName = new Map(buses.map((b) => [b.id, b.name]));
  const alerts = (trips ?? []).filter((t) => (t.still_on as number | null) && t.ended_at).map((t) => ({ id: t.id as string, bus: busName.get(t.bus_id as string) ?? "A bus", at: t.ended_at as string, count: t.still_on as number }));
  return { date, buses: board, alerts };
}

export type TripListRow = { id: string; bus: string; direction: Direction; date: string; startedAt: string; endedAt: string | null; startedBy: string | null; stillOn: number | null; tapCount: number };

export async function recentTrips(db: Db, schoolId: string, limit = 40): Promise<TripListRow[]> {
  const { data } = await db.from("bus_trips").select("id, direction, date, started_at, ended_at, still_on, buses(name), staff:started_by(name), bus_taps(count)")
    .eq("school_id", schoolId).order("started_at", { ascending: false }).limit(limit);
  return (data ?? []).map((t) => ({
    id: t.id as string, bus: one<{ name: string }>(t.buses)?.name ?? "A bus", direction: t.direction as Direction, date: t.date as string,
    startedAt: t.started_at as string, endedAt: (t.ended_at as string | null) ?? null, startedBy: one<{ name: string }>(t.staff)?.name ?? null,
    stillOn: (t.still_on as number | null) ?? null, tapCount: one<{ count: number }>(t.bus_taps)?.count ?? 0,
  }));
}

export type TripDetail = Omit<TripListRow, "tapCount"> & {
  taps: { id: number; student: string; className: string | null; kind: TapKind; at: string; stop: string | null; offline: boolean; onList: boolean }[];
  stillNames: string[];
};

export async function tripDetail(db: Db, schoolId: string, id: string): Promise<TripDetail | null> {
  const { data: t } = await db.from("bus_trips").select("id, direction, date, started_at, ended_at, still_on, buses(name), staff:started_by(name)").eq("id", id).eq("school_id", schoolId).maybeSingle();
  if (!t) return null;
  const { data: taps } = await db.from("bus_taps").select("id, student_id, kind, tapped_at, offline, on_list, bus_stops(name), students(first_name, last_name, classes(name))").eq("trip_id", id).order("tapped_at").limit(5000);
  const rows = (taps ?? []).map((x) => {
    const s = one<{ first_name: string; last_name: string; classes: unknown }>(x.students);
    return {
      id: x.id as number, student: s ? `${s.first_name} ${s.last_name}` : "A child", className: one<{ name: string }>(s?.classes)?.name ?? null,
      kind: x.kind as TapKind, at: x.tapped_at as string, stop: one<{ name: string }>(x.bus_stops)?.name ?? null, offline: x.offline as boolean, onList: x.on_list as boolean,
    };
  });
  const still = stillOn((taps ?? []).map((x) => ({ student_id: x.student_id as string, kind: x.kind as TapKind, tapped_at: x.tapped_at as string })));
  const nameOf = new Map((taps ?? []).map((x) => [x.student_id as string, rows.find((r) => r.id === x.id)!.student]));
  return {
    id: t.id as string, bus: one<{ name: string }>(t.buses)?.name ?? "A bus", direction: t.direction as Direction, date: t.date as string,
    startedAt: t.started_at as string, endedAt: (t.ended_at as string | null) ?? null, startedBy: one<{ name: string }>(t.staff)?.name ?? null,
    stillOn: (t.still_on as number | null) ?? null, taps: rows, stillNames: t.ended_at ? still.map((s) => nameOf.get(s) ?? "A child") : [],
  };
}

// ------------------------------------------------------------------ the parent's view

export type ChildBus = {
  bus: string | null; plate: string | null; route: string; stop: string | null; morning: string | null; afternoon: string | null;
  today: { kind: TapKind; direction: Direction; at: string }[];
};

/** A child's bus, stop and today's taps, for their own parent (the caller has checked the link). No staff details. */
export async function childBus(db: Db, studentId: string, schoolId: string, timezone: string): Promise<ChildBus | null> {
  const { data: l } = await db.from("student_transport").select("bus_routes(name, active, buses(name, plate, active)), bus_stops(name, morning_time, afternoon_time)")
    .eq("student_id", studentId).eq("school_id", schoolId).maybeSingle();
  const route = one<{ name: string; active: boolean; buses: unknown }>(l?.bus_routes);
  if (!l || !route?.active) return null;
  const bus = one<{ name: string; plate: string | null; active: boolean }>(route.buses);
  const stop = one<{ name: string; morning_time: string | null; afternoon_time: string | null }>(l.bus_stops);
  const date = localDate(new Date(), timezone);
  const { data: taps } = await db.from("bus_taps").select("kind, tapped_at, bus_trips!inner(direction, date)").eq("student_id", studentId).eq("bus_trips.date", date).order("tapped_at").limit(20);
  return {
    bus: bus?.active ? bus.name : null, plate: bus?.active ? bus.plate : null, route: route.name, stop: stop?.name ?? null,
    morning: stop?.morning_time?.slice(0, 5) ?? null, afternoon: stop?.afternoon_time?.slice(0, 5) ?? null,
    today: (taps ?? []).map((t) => ({ kind: t.kind as TapKind, direction: one<{ direction: Direction }>(t.bus_trips)!.direction, at: t.tapped_at as string })),
  };
}
