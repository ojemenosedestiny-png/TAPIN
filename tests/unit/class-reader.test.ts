import { describe, expect, it } from "vitest";
import { findByUid, groupClass, lessonRunning, missingClearText, type ReaderStudent } from "@/lib/class-reader";
import { signStaffTap, verifyStaffTap } from "@/lib/class-reader-server";

const kid = (first: string, gate: ReaderStudent["gate"], tappedAt: string | null, uids: string[] = []): ReaderStudent =>
  ({ id: first, first, last: "Obi", uids, gate, tappedAt, alertId: null });

describe("groupClass", () => {
  const students = [
    kid("Tobi", "in", "2026-12-18T08:05:00+01:00"),
    kid("Ada", "in", "2026-12-18T07:50:00+01:00"),
    kid("Chidi", "in", null),
    kid("Dayo", "not_in", null),
    kid("Emeka", "out", "2026-12-18T08:00:00+01:00"),
    kid("Femi", "not_in", "2026-12-18T08:10:00+01:00"),
  ];

  it("without a lesson, any class tap today counts", () => {
    const g = groupClass(students, null);
    expect(g.present.map((s) => s.first)).toEqual(["Ada", "Femi", "Tobi"]);
    expect(g.missing.map((s) => s.first)).toEqual(["Chidi"]);
    expect(g.notIn.map((s) => s.first)).toEqual(["Dayo"]);
    expect(g.gone.map((s) => s.first)).toEqual(["Emeka"]);
  });

  it("during a lesson, only taps since it started", () => {
    const g = groupClass(students, "2026-12-18T08:00:00+01:00");
    expect(g.present.map((s) => s.first)).toEqual(["Femi", "Tobi"]);
    expect(g.missing.map((s) => s.first)).toEqual(["Ada", "Chidi"]);
  });
});

describe("reader helpers", () => {
  it("finds a card offline, case-insensitive, exact only", () => {
    const s = [kid("Ada", "in", null, ["04A1B2C3D4E5F6"])];
    expect(findByUid(s, "04a1b2c3d4e5f6")?.first).toBe("Ada");
    expect(findByUid(s, "04A1B2C3D4E5F7")).toBeUndefined();
  });

  it("words the all-clear", () => {
    expect(missingClearText("in_class", "Ada")).toBe("Ada is in class now.");
    expect(missingClearText("sick_bay", "Ada")).toContain("sick bay");
  });

  it("shows how long a lesson has run", () => {
    expect(lessonRunning("2026-12-18T08:00:00Z", new Date("2026-12-18T08:23:30Z"))).toBe("23 min");
    expect(lessonRunning("2026-12-18T08:00:00Z", new Date("2026-12-18T09:05:00Z"))).toBe("1 h 5 min");
  });
});

describe("the teacher's tap token", () => {
  process.env.SUPABASE_SERVICE_ROLE_KEY ||= "test-key-for-unit-tests";
  const staff = "3f1c2b8e-1d2a-4c3b-9e8f-0a1b2c3d4e5f";
  const device = "dev-1";

  it("proves the tap on this reader for two minutes", () => {
    const t = signStaffTap(staff, device, 1_000_000);
    expect(verifyStaffTap(t, device, 1_000_000 + 60_000)).toBe(staff);
    expect(verifyStaffTap(t, device, 1_000_000 + 3 * 60_000)).toBeNull();
  });

  it("can't be used on another reader or changed", () => {
    const t = signStaffTap(staff, device, 1_000_000);
    expect(verifyStaffTap(t, "dev-2", 1_000_000)).toBeNull();
    const [, exp, mac] = t.split(".");
    expect(verifyStaffTap(`3f1c2b8e-1d2a-4c3b-9e8f-0a1b2c3d4e50.${exp}.${mac}`, device, 1_000_000)).toBeNull();
    expect(verifyStaffTap(`${staff}.${Number(exp) + 600_000}.${mac}`, device, 1_000_000)).toBeNull();
    expect(verifyStaffTap("garbage", device, 1_000_000)).toBeNull();
  });
});
