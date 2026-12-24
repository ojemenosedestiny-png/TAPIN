import { describe, expect, it } from "vitest";
import { areaForPath, canAccess, homePath, isRole } from "@/lib/auth/roles";

describe("role access", () => {
  it("super admin manages the platform but has no routine access to student records", () => {
    expect(canAccess("super_admin", "platform")).toBe(true);
    for (const area of ["students", "cards", "today", "reports", "devices", "enroll"] as const) {
      expect(canAccess("super_admin", area)).toBe(false);
    }
  });

  it("school admin manages everything in their school but not the platform", () => {
    for (const area of ["today", "students", "staff", "classes", "cards", "devices", "alerts", "reports", "settings", "enroll"] as const) {
      expect(canAccess("school_admin", area)).toBe(true);
    }
    expect(canAccess("school_admin", "platform")).toBe(false);
  });

  it("teacher only sees attendance areas", () => {
    expect(canAccess("teacher", "today")).toBe(true);
    expect(canAccess("teacher", "students")).toBe(true);
    for (const area of ["cards", "devices", "alerts", "settings", "enroll", "staff", "classes", "platform"] as const) {
      expect(canAccess("teacher", area)).toBe(false);
    }
  });

  it("lessons are for school admins; teachers see only their own report", () => {
    expect(canAccess("school_admin", "lessons")).toBe(true);
    expect(canAccess("teacher", "lessons")).toBe(false);
    expect(canAccess("teacher", "my-report")).toBe(true);
    expect(canAccess("super_admin", "lessons")).toBe(false);
    expect(areaForPath("/lessons/monthly")).toBe("lessons");
    expect(areaForPath("/my-report")).toBe("my-report");
    expect(areaForPath("/r/abc")).toBeNull();
    expect(canAccess("teacher", "emergency")).toBe(true);
    expect(canAccess("teacher", "pickup")).toBe(false);
    expect(canAccess("school_admin", "pickup")).toBe(true);
  });

  it("sends each role to its home page", () => {
    expect(homePath("super_admin")).toBe("/platform");
    expect(homePath("school_admin")).toBe("/today");
    expect(homePath("teacher")).toBe("/today");
  });

  it("maps paths to areas", () => {
    expect(areaForPath("/students/123")).toBe("students");
    expect(areaForPath("/platform")).toBe("platform");
    expect(areaForPath("/login")).toBeNull();
    expect(areaForPath("/kiosk")).toBeNull();
    expect(areaForPath("/")).toBeNull();
  });

  it("validates role strings", () => {
    expect(isRole("teacher")).toBe(true);
    expect(isRole("guardian")).toBe(false);
    expect(isRole(undefined)).toBe(false);
  });
});

describe("organisations (staff only)", () => {
  it("hide every pupil area, keep the staff ones", async () => {
    const { canAccessAs, ORG_HIDDEN } = await import("@/lib/auth/roles");
    for (const area of ["students", "classes", "lessons", "pickup", "enroll"] as const) {
      expect(canAccessAs("school_admin", area, "organisation")).toBe(false);
      expect(canAccessAs("school_admin", area, "school")).toBe(true);
    }
    for (const area of ["today", "staff", "cards", "devices", "alerts", "reports", "settings", "emergency", "orders", "invoices", "activity"] as const) {
      expect(canAccessAs("school_admin", area, "organisation")).toBe(true);
    }
    expect(ORG_HIDDEN).toContain("my-report");
    // The super admin is never limited by a kind.
    expect(canAccessAs("super_admin", "platform", null)).toBe(true);
  });
  it("the menu follows the kind", async () => {
    const { navFor } = await import("@/components/dashboard/nav");
    const org = navFor("school_admin", "organisation").map((i) => i.href);
    expect(org).toContain("/staff");
    expect(org).toContain("/today");
    expect(org).not.toContain("/students");
    expect(org).not.toContain("/pickup");
    expect(navFor("school_admin", "school").map((i) => i.href)).toContain("/students");
  });
});

describe("the nurse", () => {
  it("sees the sick bay and nothing else about the children", async () => {
    expect(isRole("nurse")).toBe(true);
    expect(homePath("nurse")).toBe("/sick-bay");
    expect(areaForPath("/sick-bay")).toBe("sick-bay");
    expect(canAccess("nurse", "sick-bay")).toBe(true);
    for (const a of ["today", "students", "classes", "reports", "alerts", "settings", "wallet", "fees", "emergency"] as const) expect(canAccess("nurse", a)).toBe(false);
    expect(canAccess("school_admin", "sick-bay")).toBe(true);
    expect(canAccess("teacher", "sick-bay")).toBe(false);
    const { navFor } = await import("@/components/dashboard/nav");
    // (Safety shows only if the nurse is one of the school's safety leads, Albums only if on the media team; expenses and payslips are about their own pay.)
    expect(navFor("nurse", "school").filter((i) => !i.safetyOnly && !i.galleryOnly).map((i) => i.href).filter((h) => h !== "/help")).toEqual(["/expenses", "/my-pay", "/sick-bay"]);
  });
});
