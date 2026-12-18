import { describe, expect, it } from "vitest";
import type { CheckinRequest, DeskData, DeskStatus } from "@/lib/church-desk";
import { REFUSED_TEXT, offlineOffer, phoneTail, readReleases, stillIn, type ReleaseRequest } from "@/lib/church-pickup";
import { TRANSACTIONAL_TYPES } from "@/lib/alerts";
import { churchMenuText, churchPointer, parseCommand } from "@/lib/whatsapp-assistant";

const day = "2027-01-03";
const data: DeskData = {
  timezone: "Africa/Lagos", desk: 1, print: true, parent_tag: false,
  services: [
    { id: "first", name: "First", weekday: 7, on_date: null, checkin_opens_at: "07:30:00", starts_at: "08:00:00", ends_at: "10:00:00" },
    { id: "second", name: "Second", weekday: 7, on_date: null, checkin_opens_at: "09:45:00", starts_at: "10:15:00", ends_at: "12:00:00" },
  ],
  rooms: [{ id: "r1", name: "Juniors", min_age_months: 0, max_age_months: 200, capacity: 10 }],
  people: [{ uid: "04AA", first: "Ngozi", children: ["ada", "tobi"] }],
  children: ["ada", "tobi", "musa"].map((id) => ({ id, first: id, dob: "2020-01-01", family: id === "musa" ? "B" : "A", allergy: false, photo: null })),
};
const status: DeskStatus = {
  name: "Church", logo_url: null, device: "Desk", timezone: "Africa/Lagos",
  sessions: [{ id: "s1", service_id: "first", date: day, status: "closed" }, { id: "s2", service_id: "second", date: day, status: "open" }],
  in: [
    { session_id: "s1", child: "ada", family: "A", code: "A11", room: "r1" },
    { session_id: "s2", child: "ada", family: "A", code: "A22", room: "r1" },
    { session_id: "s1", child: "musa", family: "B", code: "B11", room: null },
  ],
};
const saved: CheckinRequest = { service_id: "second", date: day, uid: "04AA", at: `${day}T09:00:00Z`, printed: true, items: [{ child_id: "tobi", client_id: "client-1", code: "A22" }] };
const release = (...items: [string, string][]): ReleaseRequest => ({ worker: "w", pickup: null, uid: "04AA", at: `${day}T10:00:00Z`, offline: true, items: items.map(([child_id, code]) => ({ child_id, code })) });

describe("pickup with no internet", () => {
  const person = data.people[0]!;
  const kids = (releases: ReleaseRequest[] = []) => offlineOffer(data, status, [saved], releases, person)?.children.map((c) => [c.id, c.code]) ?? null;

  it("shows only this card's children, with the later service's code, and those checked in on this tablet", () => {
    expect(kids()).toEqual([["ada", "A22"], ["tobi", "A22"]]);
  });
  it("leaves out children already released here, and offers nothing when all have gone", () => {
    expect(kids([release(["tobi", "A22"])])).toEqual([["ada", "A22"]]);
    expect(kids([release(["tobi", "A22"], ["ada", "A22"], ["ada", "A11"])])).toBeNull();
  });
  it("offers nothing to a card with no child here", () => {
    expect(offlineOffer(data, status, [], [], { uid: "04BB", first: "X", children: ["zee"] })).toBeNull();
    expect(offlineOffer(data, null, [], [], person)).toBeNull();
  });
  it("a child released stays gone when the server's older answer arrives", () => {
    expect(stillIn(status.in, [release(["ada", "A22"])]).map((r) => `${r.child}:${r.code}`)).toEqual(["ada:A11", "musa:B11"]);
  });
  it("reads saved releases, and survives a damaged copy", () => {
    const store = (v: string | null) => ({ getItem: () => v });
    expect(readReleases(store(JSON.stringify([release(["ada", "A11"])])))).toHaveLength(1);
    for (const bad of [null, "{", "{}", '[{"worker":1}]']) expect(readReleases(store(bad))).toEqual([]);
  });
});

describe("pickup words", () => {
  it("every red screen says to keep the child, and no dashes or names", () => {
    for (const t of Object.values(REFUSED_TEXT)) expect(t).toMatch(/Keep the child with you/);
    expect(phoneTail("+2348031234567")).toBe("•••• 567");
  });
  it("the parents' message doesn't wait for morning", () => {
    expect(TRANSACTIONAL_TYPES.has("church_pickup")).toBe(true);
  });
  it("a church parent is told about the one-day code, and 6 asks for it", () => {
    expect(churchMenuText("Ngozi", ["Grace Chapel"])).toMatch(/^Hello Ngozi, this is TapIn for Grace Chapel\..*Reply 6/);
    expect(parseCommand("6")).toBe("code");
    expect(churchMenuText("Ngozi", ["Grace Chapel"])).not.toMatch(/CHURCH|school/);
    expect(churchMenuText("Ngozi", ["Grace Chapel"], true)).toMatch(/Reply \*CHURCH 6\*.*For school, reply 0\./);
    expect(churchPointer(["Grace Chapel"])).toBe("For Grace Chapel, reply *CHURCH*.");
  });
});
