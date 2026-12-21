import { describe, expect, it } from "vitest";
import { canAccessAs, homePath, isAdminRole, mayManageRole, roleLabel, rolesFor, type Area } from "@/lib/auth/roles";
import { navFor } from "@/components/dashboard/nav";
import { membershipKey } from "@/lib/team";

describe("Director", () => {
  it("has exactly the pages and menu a school admin has, and never the platform", () => {
    expect(navFor("director", "school")).toEqual(navFor("school_admin", "school"));
    for (const a of ["students", "settings", "wallet", "fees", "safety", "today"] as Area[]) expect(canAccessAs("director", a, "school")).toBe(true);
    expect(canAccessAs("director", "platform", "school")).toBe(false);
    expect(homePath("director", "school")).toBe("/today");
    expect(["director", "school_admin", "teacher", "nurse", "super_admin", null].map(isAdminRole)).toEqual([true, true, false, false, false, false]);
  });

  it("only a Director or TapIn makes or changes a Director", () => {
    expect((["director", "super_admin", "school_admin", "teacher", "nurse"] as const).map((r) => mayManageRole(r, "director"))).toEqual([true, true, false, false, false]);
    expect((["director", "super_admin", "school_admin", "teacher", "nurse"] as const).map((r) => mayManageRole(r, "teacher"))).toEqual([true, true, true, false, false]);
  });

  it("is for schools; the nurse stays; no list offers super admin or a role that isn't ready", () => {
    expect(rolesFor("school")).toEqual(["teacher", "nurse", "school_admin", "director"]);
    expect(rolesFor("organisation")).toEqual(["school_admin"]);
    expect(rolesFor("church")).toEqual(["teacher", "school_admin"]);
    expect(roleLabel("director", "school")).toBe("Director");
    expect([roleLabel("school_admin", "church"), roleLabel("teacher", "church"), roleLabel("nurse", "school")]).toEqual(["Admin", "Room leader", "Nurse"]);
  });

  it("names a membership by school and role", () => {
    expect(membershipKey("abc", "nurse")).toBe("abc:nurse");
    expect(membershipKey(null, "super_admin")).toBe(":super_admin");
  });
});
