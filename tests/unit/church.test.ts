import { describe, expect, it } from "vitest";
import { ageGaps, ageInMonths, ageText, clock, familySchema, parseFamilyForm, roomAgesText, roomForAge, roomSchema, serviceDay, serviceSchema, yearsToMonths, type Room } from "@/lib/church";
import { canAccessAs, areaForPath } from "@/lib/auth/roles";
import { CHURCH_FEATURES, FEATURES, featureForKind } from "@/lib/plans";
import { churchSetupSteps, setupSummary } from "@/lib/setup";
import { navFor } from "@/components/dashboard/nav";

const room = (id: string, from: number, to: number): Room => ({ id, name: id, capacity: 10, ...yearsToMonths(from, to) });
const rooms = [room("Creche", 0, 2), room("Toddlers", 3, 5), room("Juniors", 6, 9), room("Teens", 10, 13)];

describe("ages and rooms", () => {
  it("counts whole months, and a birthday moves a child up on the day itself", () => {
    expect(ageInMonths("2024-01-15", "2027-01-14")).toBe(35);
    expect(ageInMonths("2024-01-15", "2027-01-15")).toBe(36);
    expect(ageInMonths("2027-02-01", "2027-01-15")).toBeLessThan(0);
    expect(roomForAge(rooms, ageInMonths("2024-01-15", "2027-01-14"))!.id).toBe("Creche");
    expect(roomForAge(rooms, ageInMonths("2024-01-15", "2027-01-15"))!.id).toBe("Toddlers");
  });
  it("every age from 0 to 13 has exactly the expected room; 14 has none", () => {
    const got = Array.from({ length: 15 }, (_, y) => roomForAge(rooms, y * 12 + 5)?.id ?? null);
    expect(got).toEqual(["Creche", "Creche", "Creche", "Toddlers", "Toddlers", "Toddlers", "Juniors", "Juniors", "Juniors", "Juniors", "Teens", "Teens", "Teens", "Teens", null]);
    expect(roomForAge(rooms, -1)).toBeNull();
  });
  it("overlapping rooms: the narrower one wins", () => {
    expect(roomForAge([room("All", 0, 12), room("Babies", 0, 0)], 4)!.id).toBe("Babies");
  });
  it("finds ages no room covers", () => {
    expect(ageGaps(rooms)).toEqual([]);
    expect(ageGaps([rooms[3]!, rooms[0]!])).toEqual(["3 to 9"]);
    expect(ageGaps([room("A", 0, 2), room("B", 4, 5)])).toEqual(["3"]);
    expect(ageGaps([])).toEqual([]);
  });
  it("reads well", () => {
    expect([0, 1, 12, 18, 24, 75].map(ageText)).toEqual(["0 months", "1 month", "1 year", "18 months", "2 years", "6 years"]);
    expect(roomAgesText(rooms[0]!)).toBe("Ages 0 to 2");
    expect(roomAgesText(room("B", 4, 4))).toBe("Age 4");
  });
  it("refuses a room whose ages are the wrong way round", () => {
    expect(roomSchema.safeParse({ name: "Teens", from: "10", to: "6", capacity: "20" }).success).toBe(false);
    expect(roomSchema.safeParse({ name: "Teens", from: "10", to: "13", capacity: "0" }).success).toBe(false);
    expect(roomSchema.parse({ name: " Teens ", from: "10", to: "13", capacity: "20" })).toEqual({ name: "Teens", from: 10, to: 13, capacity: 20 });
  });
});

describe("services", () => {
  const base = { name: "First service", repeat: "weekly", weekday: "7", checkin_opens_at: "07:30", starts_at: "08:00", ends_at: "10:00" };
  it("is weekly or once, never both", () => {
    expect(serviceSchema.parse({ ...base, on_date: "2027-12-25" })).toMatchObject({ weekday: 7, on_date: null });
    expect(serviceSchema.parse({ ...base, repeat: "once", on_date: "2027-12-25" })).toMatchObject({ weekday: null, on_date: "2027-12-25" });
    expect(serviceSchema.safeParse({ ...base, repeat: "once", on_date: "2027-02-30" }).success).toBe(false);
    expect(serviceSchema.safeParse({ ...base, weekday: undefined }).success).toBe(false);
  });
  it("check-in opens before the start; a vigil may end after midnight", () => {
    expect(serviceSchema.safeParse({ ...base, checkin_opens_at: "08:30" }).success).toBe(false);
    expect(serviceSchema.safeParse({ ...base, checkin_opens_at: "21:00", starts_at: "22:00", ends_at: "04:00" }).success).toBe(true);
    expect(serviceSchema.safeParse({ ...base, ends_at: "08:00" }).success).toBe(false);
  });
  it("reads well", () => {
    expect([clock("00:05:00"), clock("12:00"), clock("19:30:00")]).toEqual(["12:05 am", "12:00 pm", "7:30 pm"]);
    expect(serviceDay({ weekday: 7, on_date: null })).toBe("Every Sunday");
  });
});

describe("registering a family", () => {
  const dob = `${new Date().getUTCFullYear() - 4}-01-10`;
  const family = {
    family_name: " Okafor ", first_timer: true,
    parents: [{ name: "Ngozi Okafor", phone: "0803 123 4567", relationship: "" }],
    children: [{ first_name: "Ada", last_name: "Okafor", date_of_birth: dob, allergy_note: "Groundnuts", medical_note: "", photo_ok: false }],
  };
  it("cleans the details, and reads the same form again when the church approves it", () => {
    const first = familySchema.parse(family);
    expect(first).toMatchObject({ family_name: "Okafor", parents: [{ phone: "+2348031234567", relationship: null }], children: [{ allergy_note: "Groundnuts", medical_note: null, photo_ok: false }] });
    expect(familySchema.parse(JSON.parse(JSON.stringify(first)))).toEqual(first);
  });
  it("points at the row that's wrong", () => {
    const r = familySchema.safeParse({ ...family, parents: [...family.parents, { name: "Emeka Okafor", phone: "08031234567" }] });
    expect(r.success).toBe(false);
    expect(r.error!.issues[0]!.path).toEqual(["parents", 1, "phone"]);
  });
  it("refuses grown-ups, unborn children and dates that don't exist", () => {
    for (const d of ["1980-01-01", "2999-01-01", "2024-02-31", ""]) {
      expect(familySchema.safeParse({ ...family, children: [{ ...family.children[0], date_of_birth: d }] }).success).toBe(false);
    }
  });
  it("needs a parent and a child, and survives rubbish", () => {
    expect(familySchema.safeParse({ ...family, parents: [] }).success).toBe(false);
    expect(familySchema.safeParse({ ...family, children: [] }).success).toBe(false);
    for (const raw of [null, "", "not json", "[]", "null", "x".repeat(40_000)]) expect(parseFamilyForm(raw).success).toBe(false);
  });
});

describe("a church sees church pages only", () => {
  it("no school page, whatever the link; and a school or office never sees church pages", () => {
    for (const a of ["students", "classes", "lessons", "wallet", "fees", "moments", "safety", "incident-report", "sick-bay", "pickup", "enroll", "notes", "reports", "emergency"] as const) {
      expect(canAccessAs("school_admin", a, "church")).toBe(false);
    }
    for (const a of ["families", "rooms", "services"] as const) {
      expect(canAccessAs("school_admin", a, "church")).toBe(true);
      expect(canAccessAs("school_admin", a, "school")).toBe(false);
      expect(canAccessAs("school_admin", a, "organisation")).toBe(false);
      expect(canAccessAs("teacher", a, "church")).toBe(false);
      expect(areaForPath(`/${a}`)).toBe(a); // signed-out visitors go to the login page
    }
    expect(areaForPath("/join/abc")).toBeNull(); // the poster's form is public
  });
  it("the menu follows", () => {
    const menu = navFor("school_admin", "church").map((i) => i.href);
    expect(menu).toEqual(expect.arrayContaining(["/today", "/families", "/rooms", "/services", "/staff", "/devices", "/settings"]));
    for (const h of ["/students", "/classes", "/wallet", "/fees", "/moments", "/safety", "/reports"]) expect(menu).not.toContain(h);
    expect(navFor("school_admin", "school").map((i) => i.href)).not.toContain("/families");
  });
  it("features follow the type", () => {
    for (const f of CHURCH_FEATURES) {
      expect(featureForKind(f, "church")).toBe(true);
      expect(featureForKind(f, "school")).toBe(false);
    }
    expect(FEATURES.filter((f) => featureForKind(f, "church")).sort()).toEqual([...CHURCH_FEATURES, "attendance", "emergency", "photo_snap"].sort());
  });
});

describe("a church's checklist", () => {
  it("cards are done only when every parent has one; the poster is optional", () => {
    const c = { rooms: 4, services: 2, families: 3, parents: 5, familyCards: 4, poster: false, kiosks: 1 };
    expect(setupSummary(churchSetupSteps(c)).ready).toBe(false);
    expect(setupSummary(churchSetupSteps({ ...c, familyCards: 5 })).ready).toBe(true);
  });
});
