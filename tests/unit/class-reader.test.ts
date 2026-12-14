import { describe, expect, it } from "vitest";
import { findByUid, groupClass, lessonRunning, missingClearText, shortName, tapAction, type ClassState, type ReaderStudent } from "@/lib/class-reader";
import { signStaffTap, verifyStaffTap } from "@/lib/class-reader-server";

const tapIn = (at: string): ClassState => ({ direction: "in", reason: null, source: "tap", at });
const kid = (first: string, gate: ReaderStudent["gate"], tappedAt: string | null, uids: string[] = [], state?: ClassState): ReaderStudent =>
  ({ id: first, first, initial: "O", uids, gate, state: state ?? (tappedAt ? tapIn(tappedAt) : null), alertId: null });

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

describe("out of class and teacher marks", () => {
  const L = "2026-12-18T09:00:00+01:00";
  const students = [
    kid("Ada", "in", null, [], { direction: "out", reason: "toilet", source: "tap", at: "2026-12-18T09:10:00+01:00" }),
    kid("Bola", "in", null, [], { direction: "out", reason: "absent", source: "teacher", at: "2026-12-18T09:05:00+01:00" }),
    kid("Chidi", "in", null, [], { direction: "in", reason: "with_me", source: "teacher", at: "2026-12-18T09:05:00+01:00" }),
    kid("Dayo", "in", null, [], { direction: "out", reason: "toilet", source: "tap", at: "2026-12-18T08:50:00+01:00" }),
  ];
  it("splits out (tapped out), marked (by the teacher) and present", () => {
    const g = groupClass(students, L);
    expect(g.out.map((s) => s.first)).toEqual(["Ada"]);
    expect(g.marked.map((s) => s.first)).toEqual(["Bola"]);
    expect(g.present.map((s) => s.first)).toEqual(["Chidi"]);
    expect(g.missing.map((s) => s.first)).toEqual(["Dayo"]); // out in the last lesson: not tapped into this one
  });
});

describe("what a tap does", () => {
  const t = (iso: string) => new Date(iso);
  const last = (direction: "in" | "out", at: string, source: "tap" | "teacher" = "tap") => ({ direction, source, at });
  it("first tap is in; within 60 seconds of a tap is the same tap", () => {
    expect(tapAction(null, t("2026-12-18T09:00:00Z"), null)).toBe("in");
    expect(tapAction(last("in", "2026-12-18T09:00:00Z"), t("2026-12-18T09:00:59Z"), null)).toBe("same");
    expect(tapAction(last("out", "2026-12-18T09:00:00Z"), t("2026-12-18T09:00:30Z"), null)).toBe("same");
  });
  it("in already means leaving; out means back", () => {
    expect(tapAction(last("in", "2026-12-18T09:00:00Z"), t("2026-12-18T09:01:01Z"), null)).toBe("choose_out");
    expect(tapAction(last("out", "2026-12-18T09:00:00Z"), t("2026-12-18T09:05:00Z"), null)).toBe("in");
  });
  it("a tap from before this lesson started doesn't count; a teacher's mark isn't a card tap", () => {
    expect(tapAction(last("in", "2026-12-18T08:30:00Z"), t("2026-12-18T09:10:00Z"), "2026-12-18T09:00:00Z")).toBe("in");
    expect(tapAction(last("in", "2026-12-18T09:00:00Z", "teacher"), t("2026-12-18T09:00:20Z"), null)).toBe("choose_out");
  });
  it("names show the surname initial only", () => {
    expect(shortName({ first: "Ada", initial: "O" })).toBe("Ada O.");
    expect(shortName({ first: "Ada", initial: "" })).toBe("Ada");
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
    expect(missingClearText("excused", "Ada")).toContain("excused");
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
