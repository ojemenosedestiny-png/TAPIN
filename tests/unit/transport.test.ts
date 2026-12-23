import { describe, expect, it } from "vitest";
import {
  SAME_TAP_MS, STALE_MESSAGE_MS, busBoardMessage, busHomeMessage, busSchema, clockTime, messageFor, nextTap, routeSchema, shortName, stillOn,
  stillOnMessage, stopSchema, suggestedDirection, worthTelling,
} from "@/lib/transport";
import { canAccess, canAccessAs, areaForPath } from "@/lib/auth/roles";
import { navFor } from "@/components/dashboard/nav";
import { FEATURE_PLAN, SCHOOL_FEATURES } from "@/lib/plans";
import { MESSAGE_KINDS } from "@/lib/whatsapp-templates";
import { BACKUP_TABLES } from "@/lib/backup";
import { TRANSACTIONAL_TYPES } from "@/lib/alerts";
import { deviceSchema } from "@/lib/validation";

const at = (iso: string) => new Date(iso);

describe("taps on and off", () => {
  it("first tap is on, then they alternate", () => {
    expect(nextTap(null, at("2027-01-12T14:00:00Z"))).toBe("on");
    expect(nextTap({ kind: "on", at: "2027-01-12T14:00:00Z" }, at("2027-01-12T14:30:00Z"))).toBe("off");
    expect(nextTap({ kind: "off", at: "2027-01-12T14:00:00Z" }, at("2027-01-12T14:30:00Z"))).toBe("on");
  });

  it("a card held to the reader is one tap", () => {
    const last = { kind: "on" as const, at: "2027-01-12T14:00:00Z" };
    expect(nextTap(last, new Date(Date.parse(last.at) + SAME_TAP_MS - 1))).toBe("same");
    expect(nextTap(last, new Date(Date.parse(last.at) + SAME_TAP_MS))).toBe("off");
  });

  it("who is still on: each child's latest tap, in any order", () => {
    expect(stillOn([
      { student_id: "a", kind: "off", tapped_at: "2027-01-12T15:00:00Z" },
      { student_id: "a", kind: "on", tapped_at: "2027-01-12T14:00:00Z" },
      { student_id: "b", kind: "on", tapped_at: "2027-01-12T14:01:00Z" },
      { student_id: "c", kind: "on", tapped_at: "2027-01-12T14:02:00Z" },
      { student_id: "c", kind: "off", tapped_at: "2027-01-12T14:40:00Z" },
      { student_id: "c", kind: "on", tapped_at: "2027-01-12T14:50:00Z" },
    ]).sort()).toEqual(["b", "c"]);
    expect(stillOn([])).toEqual([]);
  });

  it("mornings suggest the trip to school, afternoons the trip home", () => {
    expect(suggestedDirection(6)).toBe("to_school");
    expect(suggestedDirection(11)).toBe("to_school");
    expect(suggestedDirection(12)).toBe("home");
    expect(suggestedDirection(15)).toBe("home");
  });

  it("late news isn't sent", () => {
    const now = at("2027-01-12T18:00:00Z");
    expect(worthTelling(new Date(now.getTime() - STALE_MESSAGE_MS), now)).toBe(true);
    expect(worthTelling(new Date(now.getTime() - STALE_MESSAGE_MS - 1), now)).toBe(false);
  });
});

describe("which message a tap sends", () => {
  const all = { board_alert: true, left_alert: true, home_alert: true };
  const none = { board_alert: false, left_alert: false, home_alert: false };
  it("going home: on is 'left school' (the gate's bus message), off is 'got off'", () => {
    expect(messageFor("home", "on", all)).toBe("bus");
    expect(messageFor("home", "off", all)).toBe("bus_home");
    expect(messageFor("home", "on", none)).toBeNull();
    expect(messageFor("home", "off", none)).toBeNull();
  });
  it("to school: only 'got on', and only when the school wants it", () => {
    expect(messageFor("to_school", "on", all)).toBe("bus_board");
    expect(messageFor("to_school", "on", { ...all, board_alert: false })).toBeNull();
    expect(messageFor("to_school", "off", all)).toBeNull();
  });
});

describe("words", () => {
  it("each starts with the school's name", () => {
    expect(busHomeMessage({ school: "Emerald", child: "Ada Okafor", bus: "Bus 2", time: "4:02 PM", stop: "Admiralty Way" }))
      .toBe("Emerald: Ada Okafor got off Bus 2 at 4:02 PM (their stop: Admiralty Way).");
    expect(busHomeMessage({ school: "Emerald", child: "Ada Okafor", bus: "Bus 2", time: "4:02 PM", stop: null })).toBe("Emerald: Ada Okafor got off Bus 2 at 4:02 PM.");
    expect(busBoardMessage({ school: "Emerald", child: "Ada Okafor", bus: "Bus 2", time: "7:05 AM" })).toBe("Emerald: Ada Okafor got on Bus 2 at 7:05 AM and is on the way to school.");
  });
  it("the Director's alert names the children, up to five", () => {
    expect(stillOnMessage({ school: "Emerald", bus: "Bus 2", time: "4:30 PM", names: ["Ada O."] })).toBe("Emerald: Bus 2 ended its trip at 4:30 PM with 1 child still tapped on: Ada O.. Please check the bus now.");
    const many = stillOnMessage({ school: "E", bus: "B", time: "t", names: ["a", "b", "c", "d", "e", "f", "g"] });
    expect(many).toContain("7 children");
    expect(many).toContain("a, b, c, d, e and 2 more");
  });
  it("short names and times", () => {
    expect(shortName("Ada", "okafor")).toBe("Ada O.");
    expect(shortName("Ada", "")).toBe("Ada");
    expect(clockTime("07:15:00")).toBe("7:15 AM");
    expect(clockTime("12:00")).toBe("12:00 PM");
    expect(clockTime("00:30")).toBe("12:30 AM");
    expect(clockTime(null)).toBeNull();
  });
});

describe("forms", () => {
  it("a bus", () => {
    expect(busSchema.safeParse({ name: "Bus 1", plate: "", seats: "", driver_staff_id: "", escort_staff_id: "" }).success).toBe(true);
    expect(busSchema.safeParse({ name: "", plate: "", seats: "", driver_staff_id: "", escort_staff_id: "" }).success).toBe(false);
    expect(busSchema.safeParse({ name: "Bus 1", plate: "", seats: "0", driver_staff_id: "", escort_staff_id: "" }).success).toBe(false);
    expect(busSchema.safeParse({ name: "Bus 1", plate: "", seats: "2.5", driver_staff_id: "", escort_staff_id: "" }).success).toBe(false);
    expect(busSchema.safeParse({ name: "Bus 1", plate: "", seats: "", driver_staff_id: "not-an-id", escort_staff_id: "" }).success).toBe(false);
  });
  it("a route and a stop", () => {
    expect(routeSchema.safeParse({ name: "Lekki", bus_id: "" }).success).toBe(true);
    expect(stopSchema.safeParse({ name: "Admiralty Way", morning_time: "07:15", afternoon_time: "" }).success).toBe(true);
    expect(stopSchema.safeParse({ name: "Admiralty Way", morning_time: "7.15", afternoon_time: "" }).success).toBe(false);
    expect(stopSchema.safeParse({ name: "Admiralty Way", morning_time: "25:00", afternoon_time: "" }).success).toBe(false);
  });
  it("a device does one job, a bus reader included", () => {
    const bus = "00000000-0000-4000-8000-000000000001";
    expect(deviceSchema.safeParse({ name: "Bus 1 reader", bus_id: bus }).success).toBe(true);
    expect(deviceSchema.safeParse({ name: "Bus 1 reader", bus_id: bus, class_id: bus }).success).toBe(false);
  });
});

describe("who sees transport", () => {
  it("the Director, school admins and the Transport officer", () => {
    for (const r of ["director", "school_admin", "transport"] as const) expect(canAccess(r, "transport")).toBe(true);
    for (const r of ["teacher", "nurse", "accountant", "cashier", "super_admin"] as const) expect(canAccess(r, "transport")).toBe(false);
    expect(canAccessAs("director", "transport", "church")).toBe(false);
    expect(canAccessAs("director", "transport", "organisation")).toBe(false);
    expect(areaForPath("/transport/setup")).toBe("transport");
  });
  it("the menu item needs the transport feature", () => {
    const item = navFor("transport").find((i) => i.href === "/transport");
    expect(item?.feature).toBe("transport");
    expect(navFor("teacher").some((i) => i.href === "/transport")).toBe(false);
  });
  it("is a Premium school feature", () => {
    expect(FEATURE_PLAN.transport).toBe("premium");
    expect(SCHOOL_FEATURES).toContain("transport");
  });
  it("messages and backups", () => {
    expect(MESSAGE_KINDS.map((k) => k.type)).toEqual(expect.arrayContaining(["bus", "bus_home", "bus_board", "bus_alert"]));
    expect(TRANSACTIONAL_TYPES.has("bus_alert")).toBe(true);
    expect(TRANSACTIONAL_TYPES.has("bus_home")).toBe(false);
    expect(BACKUP_TABLES.map((t) => t.name)).toEqual(expect.arrayContaining(["buses", "bus_routes", "bus_stops", "student_transport", "bus_trips", "bus_taps", "transport_settings"]));
  });
});
