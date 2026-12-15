import { describe, expect, it } from "vitest";
import { canAccessAs, areaForPath, homePath, type Area } from "@/lib/auth/roles";
import { navFor } from "@/components/dashboard/nav";
import { TRANSACTIONAL_TYPES } from "@/lib/alerts";
import { defaultBroadcast } from "@/lib/emergency";
import { callState, collectState, type Call } from "@/lib/church-room";
import { parseInbound, parseReceipts } from "@/lib/whatsapp-assistant";

const at = (min: number) => new Date(Date.parse("2027-01-10T09:00:00Z") + min * 60_000);
const call = (o: Partial<Call> = {}): Call => ({ id: "c", reason: "crying", at: at(0).toISOString(), sent_at: null, seen_at: null, failed_at: null, ...o });

describe("a room leader's login", () => {
  it("opens the room and the roll call, and nothing else about families", () => {
    const all: Area[] = ["platform", "today", "setup", "students", "staff", "classes", "cards", "devices", "alerts", "reports", "settings", "enroll", "help", "account", "invoices", "activity", "lessons", "my-report", "pickup", "emergency", "orders", "wallet", "notes", "fees", "sick-bay", "safety", "incident-report", "moments", "families", "rooms", "room", "services"];
    expect(all.filter((a) => canAccessAs("teacher", a, "church")).sort()).toEqual(["account", "emergency", "room"]);
    expect(navFor("teacher", "church").map((i) => i.href)).toEqual(["/room", "/emergency"]);
  });
  it("lands on a page it may open (or it would bounce for ever)", () => {
    expect(homePath("teacher", "church")).toBe("/room");
    expect(canAccessAs("teacher", areaForPath(homePath("teacher", "church"))!, "church")).toBe(true);
    expect(homePath("teacher", "school")).toBe("/today");
  });
  it("a school teacher has no room page", () => {
    expect(canAccessAs("teacher", "room", "school")).toBe(false);
    expect(canAccessAs("school_admin", "room", "church")).toBe(true);
  });
});

describe("how a call is going", () => {
  it("sending, sent, seen", () => {
    expect(callState(call(), at(1))).toBe("sending");
    expect(callState(call({ sent_at: at(0).toISOString() }), at(2))).toBe("sent");
    expect(callState(call({ sent_at: at(0).toISOString(), seen_at: at(1).toISOString() }), at(30))).toBe("seen");
  });
  it("tells the leader to phone: not seen in 3 minutes, failed, or stuck", () => {
    expect(callState(call({ sent_at: at(0).toISOString() }), at(3))).toBe("unseen");
    expect(callState(call({ failed_at: at(0).toISOString() }), at(0))).toBe("failed");
    expect(callState(call(), at(3))).toBe("failed");
  });
  it("goes at once, at night too", () => expect(TRANSACTIONAL_TYPES.has("church_call")).toBe(true));
});

describe("collecting", () => {
  it("red 15 minutes after the service", () => {
    const end = at(0).toISOString();
    expect([at(-1), at(0), at(14), at(15)].map((t) => collectState(end, t))).toEqual(["in", "over", "over", "late"]);
  });
});

describe("WhatsApp receipts", () => {
  const body = (statuses: unknown[]) => ({ object: "whatsapp_business_account", entry: [{ changes: [{ value: { statuses } }] }] });
  it("takes read and failed, and leaves the rest", () => {
    const b = body([{ id: "a", status: "sent" }, { id: "b", status: "delivered" }, { id: "c", status: "read" }, { id: "d", status: "failed" }, { id: 5, status: "read" }]);
    expect(parseReceipts(b)).toEqual({ read: ["c"], failed: ["d"] });
    expect(parseInbound(b)).toEqual([]); // never mistaken for a parent's message
  });
  it("survives rubbish", () => {
    for (const b of [null, "x", {}, { entry: "x" }, { entry: [null, {}] }, { entry: [{ changes: [{}] }] }]) expect(parseReceipts(b)).toEqual({ read: [], failed: [] });
  });
});

it("the emergency message says church", () => {
  expect(defaultBroadcast("real", "Grace", true)).toContain("at church today");
  expect(defaultBroadcast("real", "Grace")).toContain("at school today");
});
