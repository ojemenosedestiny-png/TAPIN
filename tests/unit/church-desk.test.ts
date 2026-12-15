import { describe, expect, it } from "vitest";
import {
  CODE_LETTERS, FAMILY_CODE, currentServices, familyCodes, listNames, nextService, pickCode, readQueue, sendQueue, whoIsIn,
  type CheckinRequest, type DeskService, type DeskSession,
} from "@/lib/church-desk";
import { DEFAULT_PRINTER, escpos, readPrinter, toBitmap, tspl, turn, type Bitmap } from "@/lib/wristband";

const TZ = "Africa/Lagos"; // UTC+1
const at = (iso: string) => new Date(`${iso}:00+01:00`);
const svc = (id: string, opens: string, starts: string, ends: string, weekday: number | null = 7, on_date: string | null = null): DeskService =>
  ({ id, name: id, weekday, on_date, checkin_opens_at: `${opens}:00`, starts_at: `${starts}:00`, ends_at: `${ends}:00` });
const session = (service_id: string, date: string, status: "open" | "closed"): DeskSession => ({ id: `${service_id}-${date}`, service_id, date, status });

// 2027-01-03 is a Sunday.
describe("which service the desk is checking in to", () => {
  const first = svc("First", "07:30", "08:00", "10:00");
  const second = svc("Second", "09:45", "10:15", "12:00");
  const names = (now: string, sessions: DeskSession[] = [], services = [first, second]) => currentServices(services, sessions, at(now), TZ).map((c) => c.service.id);

  it("opens and ends on time, with no internet", () => {
    expect(names("2027-01-03T07:29")).toEqual([]);
    expect(names("2027-01-03T07:30")).toEqual(["First"]);
    expect(names("2027-01-03T12:00")).toEqual([]);
    expect(names("2027-01-04T08:30")).toEqual([]); // Monday
  });
  it("puts the next service first while one is ending", () => {
    expect(names("2027-01-03T09:50")).toEqual(["Second", "First"]);
  });
  it("follows what the church did by hand", () => {
    expect(names("2027-01-03T08:30", [session("First", "2027-01-03", "closed")])).toEqual([]);
    expect(names("2027-01-03T07:00", [session("First", "2027-01-03", "open")])).toEqual(["First"]);
  });
  it("keeps a vigil open after midnight, under the day it began", () => {
    const vigil = svc("Vigil", "21:30", "22:00", "04:00", 5);
    const [c] = currentServices([vigil], [], at("2027-01-02T01:00"), TZ); // Friday night into Saturday
    expect([c?.service.id, c?.date]).toEqual(["Vigil", "2027-01-01"]);
    expect(currentServices([vigil], [], at("2027-01-02T04:00"), TZ)).toEqual([]);
  });
  it("shows a one-off event only on its day", () => {
    const event = svc("Carols", "16:00", "17:00", "19:00", null, "2027-01-05");
    expect(names("2027-01-05T16:30", [], [event])).toEqual(["Carols"]);
    expect(names("2027-01-06T16:30", [], [event])).toEqual([]);
  });
  it("says what opens next today", () => {
    expect(nextService([first, second], [], at("2027-01-03T06:00"), TZ)?.service.id).toBe("First");
    expect(nextService([first, second], [], at("2027-01-03T08:00"), TZ)?.service.id).toBe("Second");
    expect(nextService([first, second], [], at("2027-01-03T10:30"), TZ)).toBeNull();
  });
});

describe("pickup codes", () => {
  it("are three characters, with no O, I or L, and start with the tablet's own letter", () => {
    expect(CODE_LETTERS).not.toMatch(/[ILO]/);
    const used = new Set<string>();
    for (let i = 0; i < 330; i++) {
      const c = pickCode(3, used)!;
      expect(c).toMatch(FAMILY_CODE);
      expect(c[0]).toBe("C");
      expect(used.has(c)).toBe(false);
      used.add(c);
    }
    expect(pickCode(3, used)).toBeNull();
    expect(pickCode(24, new Set())).toBeNull();
  });
  it("are shared by brothers and sisters and kept when a second child arrives later", () => {
    const rows = [{ child: "ada", family: "okafor", code: "K47", room: null }];
    const codes = familyCodes(["okafor", "bello", "bello"], rows, 1, ["A00"], () => 0)!;
    expect(codes.get("okafor")).toBe("K47");
    expect(codes.get("bello")).toBe("A01"); // A00 was given out before
    expect(codes.size).toBe(2);
  });
  it("can't be made by a tablet with no letter, except for a family that already has one", () => {
    expect(familyCodes(["bello"], [], null, [])).toBeNull();
    expect(familyCodes(["okafor"], [{ child: "ada", family: "okafor", code: "K47", room: null }], null, [])?.get("okafor")).toBe("K47");
  });
  it("two new families in one tap never get the same code", () => {
    const codes = familyCodes(["a", "b"], [], 1, [], () => 0)!;
    expect(codes.get("a")).not.toBe(codes.get("b"));
  });
});

const request = (child: string, code: string): CheckinRequest =>
  ({ service_id: "First", date: "2027-01-03", uid: "04A1B2C3", at: "2027-01-03T07:40:00Z", printed: true, items: [{ child_id: child, client_id: `client-${child}`, code }] });

describe("who is in", () => {
  const data = {
    rooms: [{ id: "creche", name: "Crèche", min_age_months: 0, max_age_months: 35, capacity: 10 }],
    children: [{ id: "ada", first: "Ada", dob: "2025-06-01", family: "okafor", allergy: false, photo: null }, { id: "tobi", first: "Tobi", dob: null, family: "okafor", allergy: false, photo: null }],
  };
  it("adds check-ins saved on the tablet to what the server said, each child once", () => {
    const status = { sessions: [session("First", "2027-01-03", "open")], in: [{ session_id: "First-2027-01-03", child: "ada", family: "okafor", code: "K47", room: "creche" }] };
    const rows = whoIsIn(data, status, [request("ada", "A11"), request("tobi", "K47")], "First", "2027-01-03");
    expect(rows).toEqual([{ child: "ada", family: "okafor", code: "K47", room: "creche" }, { child: "tobi", family: "okafor", code: "K47", room: null }]);
  });
  it("works before the server has ever answered, and only for this service", () => {
    expect(whoIsIn(data, null, [request("ada", "A11")], "First", "2027-01-03")).toEqual([{ child: "ada", family: "okafor", code: "A11", room: "creche" }]);
    expect(whoIsIn(data, null, [request("ada", "A11")], "Second", "2027-01-03")).toEqual([]);
  });
});

describe("check-ins saved while offline", () => {
  const q = [request("a", "A11"), request("b", "A12"), request("c", "A13")];
  const answers = (list: (number | null)[]) => { let i = 0; return async () => list[i++] ?? null; };
  it("go in order and stop at the first one that can't get through", async () => {
    expect(await sendQueue(q, answers([200, 503]))).toEqual({ left: q.slice(1), refused: 0 });
    expect(await sendQueue(q, answers([200, null]))).toEqual({ left: q.slice(1), refused: 0 });
    expect(await sendQueue(q, answers([429]))).toEqual({ left: q, refused: 0 });
    expect(await sendQueue(q, async () => { throw new Error("offline"); })).toEqual({ left: q, refused: 0 });
  });
  it("only drop one the server can never take, and count it", async () => {
    expect(await sendQueue(q, answers([200, 422, 200]))).toEqual({ left: [], refused: 1 });
  });
  it("survive damaged storage", () => {
    expect(readQueue({ getItem: () => "{oops" })).toEqual([]);
    expect(readQueue({ getItem: () => JSON.stringify([q[0], null, { uid: 4 }]) })).toEqual([q[0]]);
  });
});

it("lists names the way people say them", () => {
  expect([listNames(["Ada"]), listNames(["Ada", "Tobi"]), listNames(["Ada", "Tobi", "Zee"])]).toEqual(["Ada", "Ada and Tobi", "Ada, Tobi and Zee"]);
});

describe("wristband printing", () => {
  // 9 dots wide, 2 high: top-left and top-right black.
  const bits: Bitmap = { width: 9, height: 2, dots: Uint8Array.from([1, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0]) };
  const ascii = (b: Uint8Array) => Array.from(b, (n) => String.fromCharCode(n)).join("");

  it("turns a picture into black and white dots; see-through counts as paper", () => {
    const px = Uint8Array.from([0, 0, 0, 255, 255, 255, 255, 255, 0, 0, 0, 0]);
    expect([...toBitmap(px, 3, 1).dots]).toEqual([1, 0, 0]);
  });
  it("turns a quarter turn clockwise", () => {
    const t = turn(bits);
    expect([t.width, t.height]).toEqual([2, 9]);
    expect(t.dots[1]).toBe(1); // top left goes to top right
    expect(t.dots[8 * 2 + 1]).toBe(1); // top right goes to bottom right
    expect(t.dots.reduce((a, b) => a + b, 0)).toBe(2);
  });
  it("label printers: size, picture with 0 for black, one copy", () => {
    const out = tspl(bits, { kind: "tspl", across: 50, length: 30 });
    const t = ascii(out);
    expect(t).toContain("SIZE 50 mm,30 mm\r\n");
    expect(t).toContain("BITMAP 0,0,2,2,0,");
    expect(t.endsWith("\r\nPRINT 1,1\r\n")).toBe(true);
    const start = t.indexOf("BITMAP 0,0,2,2,0,") + "BITMAP 0,0,2,2,0,".length;
    expect([...out.slice(start, start + 4)]).toEqual([0x7f, 0x7f, 0xff, 0xff]);
  });
  it("receipt printers: picture with 1 for black, in strips of 128 rows", () => {
    const out = escpos(bits);
    expect([...out.slice(0, 14)]).toEqual([0x1b, 0x40, 0x1d, 0x76, 0x30, 0, 2, 0, 2, 0, 0x80, 0x80, 0, 0]);
    const tall = escpos({ width: 8, height: 200, dots: new Uint8Array(1600) });
    expect(tall.length).toBe(2 + 8 + 128 + 8 + 72 + 3);
  });
  it("falls back to the usual size when the saved settings make no sense", () => {
    expect(readPrinter(JSON.stringify(DEFAULT_PRINTER))).toEqual(DEFAULT_PRINTER);
    for (const bad of [null, "{", JSON.stringify({ kind: "laser", across: 50, length: 30 }), JSON.stringify({ kind: "tspl", across: 5, length: 30 }), JSON.stringify({ kind: "tspl", across: 50 })]) expect(readPrinter(bad)).toBeNull();
  });
});
