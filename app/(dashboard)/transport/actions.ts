"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { writeAudit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { fieldErrors, idSchema } from "@/lib/validation";
import { busSchema, routeSchema, settingsSchema, stopSchema } from "@/lib/transport";
import {
  assignStudents, moveStop, removeBus, removeRoute, removeStop, saveBus, saveRoute, saveStop, saveTransportSettings, unassignStudents,
} from "@/lib/transport-server";
import type { ActionState } from "@/components/forms/field";

const fail = (msg: string): ActionState => ({ errors: { _form: msg } });

async function ctx() {
  const user = await requireSchoolArea("transport");
  await requireFeature(user.schoolId, "transport");
  return { user, db: createAdminClient() };
}
function done(msg: string, ...paths: string[]): ActionState {
  for (const p of ["/transport", "/transport/setup", "/transport/children", ...paths]) revalidatePath(p);
  return { ok: msg };
}
const audit = (schoolId: string, actorId: string, action: string, entity: string, entityId: string | null, details: Record<string, unknown> = {}) =>
  writeAudit({ schoolId, actorId, action, entity, entityId, details });
const str = (fd: FormData, k: string) => String(fd.get(k) ?? "");
const optId = (fd: FormData, k: string) => { const v = idSchema.safeParse(fd.get(k)); return v.success ? v.data : null; };

// ------------------------------------------------------------------ settings

export async function saveSettingsAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await ctx();
  const parsed = settingsSchema.safeParse({ board_alert: fd.get("board_alert") === "on", left_alert: fd.get("left_alert") === "on", home_alert: fd.get("home_alert") === "on" });
  if (!parsed.success) return fail("Couldn't read the settings.");
  if (!(await saveTransportSettings(db, user.schoolId, user.id, parsed.data))) return fail("Couldn't save the settings. Try again.");
  await audit(user.schoolId, user.id, "transport.settings", "transport_settings", null, parsed.data);
  return done("Messages saved.");
}

// ------------------------------------------------------------------ buses

export async function saveBusAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await ctx();
  const parsed = busSchema.safeParse({ name: str(fd, "name"), plate: str(fd, "plate"), seats: str(fd, "seats"), driver_staff_id: str(fd, "driver_staff_id"), escort_staff_id: str(fd, "escort_staff_id") });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const id = optId(fd, "id");
  const r = await saveBus(db, user.schoolId, id, parsed.data);
  if (!r.ok) return fail(r.error);
  await audit(user.schoolId, user.id, id ? "transport.bus_edit" : "transport.bus_add", "buses", r.id, { name: parsed.data.name });
  return done(id ? "Bus saved." : `${parsed.data.name} added.`);
}

export async function removeBusAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await ctx();
  const id = optId(fd, "id");
  if (!id || !(await removeBus(db, user.schoolId, id))) return fail("Couldn't remove the bus.");
  await audit(user.schoolId, user.id, "transport.bus_remove", "buses", id);
  return done("Bus removed. Its routes and children stay; give the routes another bus.", "/devices");
}

// ------------------------------------------------------------------ routes and stops

export async function saveRouteAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await ctx();
  const parsed = routeSchema.safeParse({ name: str(fd, "name"), bus_id: str(fd, "bus_id") });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const id = optId(fd, "id");
  const r = await saveRoute(db, user.schoolId, id, parsed.data);
  if (!r.ok) return fail(r.error);
  await audit(user.schoolId, user.id, id ? "transport.route_edit" : "transport.route_add", "bus_routes", r.id, { name: parsed.data.name });
  return done(id ? "Route saved." : `${parsed.data.name} added. Now add its stops.`);
}

export async function removeRouteAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await ctx();
  const id = optId(fd, "id");
  const n = id ? await removeRoute(db, user.schoolId, id) : null;
  if (n === null) return fail("Couldn't remove the route.");
  await audit(user.schoolId, user.id, "transport.route_remove", "bus_routes", id, { children: n });
  return done(n ? `Route removed. ${n} ${n === 1 ? "child was" : "children were"} taken off the bus list.` : "Route removed.");
}

export async function saveStopAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await ctx();
  const routeId = optId(fd, "route_id");
  if (!routeId) return fail("Choose a route.");
  const parsed = stopSchema.safeParse({ name: str(fd, "name"), morning_time: str(fd, "morning_time"), afternoon_time: str(fd, "afternoon_time") });
  if (!parsed.success) return { errors: fieldErrors(parsed.error) };
  const id = optId(fd, "id");
  const r = await saveStop(db, user.schoolId, routeId, id, parsed.data);
  if (!r.ok) return fail(r.error);
  await audit(user.schoolId, user.id, id ? "transport.stop_edit" : "transport.stop_add", "bus_stops", id, { name: parsed.data.name });
  return done(id ? "Stop saved." : `${parsed.data.name} added.`);
}

export async function removeStopAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await ctx();
  const id = optId(fd, "id");
  if (!id || !(await removeStop(db, user.schoolId, id))) return fail("Couldn't remove the stop.");
  await audit(user.schoolId, user.id, "transport.stop_remove", "bus_stops", id);
  return done("Stop removed. Children who used it stay on the route without a stop.");
}

export async function moveStopAction(fd: FormData): Promise<void> {
  const { user, db } = await ctx();
  const id = optId(fd, "id");
  const dir = fd.get("dir") === "up" ? "up" : "down";
  if (id && (await moveStop(db, user.schoolId, id, dir))) revalidatePath("/transport/setup");
}

// ------------------------------------------------------------------ children

const idsSchema = z.array(z.uuid()).min(1, "Choose at least one child.").max(500, "Choose up to 500 children at a time.");

export async function assignAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await ctx();
  const ids = idsSchema.safeParse(fd.getAll("student").map(String));
  if (!ids.success) return fail(ids.error.issues[0]?.message ?? "Choose at least one child.");
  const routeId = optId(fd, "route_id");
  if (!routeId) return { errors: { route_id: "Choose a route." } };
  const r = await assignStudents(db, { schoolId: user.schoolId, actor: user.id, ids: ids.data, routeId, stopId: optId(fd, "stop_id") });
  if (!r.ok) return fail(r.error);
  await audit(user.schoolId, user.id, "transport.assign", "bus_routes", routeId, { children: r.count });
  return done(`${r.count} ${r.count === 1 ? "child" : "children"} placed on the bus.`, "/students");
}

export async function unassignAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const { user, db } = await ctx();
  const ids = idsSchema.safeParse(fd.getAll("student").map(String));
  if (!ids.success) return fail(ids.error.issues[0]?.message ?? "Choose at least one child.");
  const n = await unassignStudents(db, user.schoolId, ids.data);
  await audit(user.schoolId, user.id, "transport.unassign", "students", null, { children: n });
  return done(n ? `${n} ${n === 1 ? "child" : "children"} taken off the bus. "Going home" is back to parent pickup.` : "Nobody to take off.", "/students");
}
