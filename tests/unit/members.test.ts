import { describe, expect, it } from "vitest";
import { canAccessAs, homePath, isAdminRole, isJob, jobOf, jobParts, jobsFor, mayManageRole, roleLabel, rolesFor, type Area, type Role } from "@/lib/auth/roles";
import { groupOf, pickRole, wrongPage } from "@/lib/auth/sign-in-pages";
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
    expect(rolesFor("school")).toEqual(["teacher", "nurse", "accountant", "cashier", "transport", "school_admin", "director"]);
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

describe("accountant, cashier and transport officer", () => {
  // (Albums show only to the media team, which the director chooses.)
  const sees = (r: Role) => navFor(r, "school").filter((i) => !i.galleryOnly).map((i) => i.area);
  it("see only their own pages, and none of them is an admin", () => {
    // (Expenses and their own payslips show only when the school has payroll.)
    expect(sees("accountant")).toEqual(["wallet", "fees", "payroll", "expenses", "my-pay", "safety", "help"]);
    expect(sees("cashier")).toEqual(["wallet", "expenses", "my-pay", "safety", "help"]);
    expect(sees("transport")).toEqual(["transport", "pickup", "emergency", "expenses", "my-pay", "safety", "help"]);
    for (const r of ["accountant", "cashier", "transport"] as const) {
      expect(isAdminRole(r)).toBe(false);
      for (const a of ["students", "settings", "today", "reports", "staff", "classes"] as Area[]) expect(canAccessAs(r, a, "school")).toBe(false);
    }
    expect(canAccessAs("accountant", "invoices", "school")).toBe(true);
    expect(canAccessAs("cashier", "fees", "school")).toBe(false);
    expect(canAccessAs("transport", "wallet", "school")).toBe(false);
  });
  it("land on their own page and are named plainly", () => {
    expect(["accountant", "cashier", "transport"].map((r) => homePath(r as Role, "school"))).toEqual(["/fees", "/wallet", "/pickup"]);
    expect(["accountant", "cashier", "transport"].map((r) => roleLabel(r as Role, "school"))).toEqual(["Accountant", "Cashier", "Transport officer"]);
  });
  it("are for schools only", () => {
    expect(rolesFor("church")).not.toContain("accountant");
    expect(rolesFor("organisation")).not.toContain("transport");
  });
});

describe("Principal and Head of department", () => {
  it("are a school admin and a teacher with a title, offered to schools only", () => {
    expect(jobsFor("school")).toEqual(["teacher", "head_of_department", "nurse", "accountant", "cashier", "transport", "school_admin", "principal", "director"]);
    expect(jobsFor("church")).toEqual(["teacher", "school_admin"]);
    expect(jobsFor("organisation")).toEqual(["school_admin"]);
    expect(jobParts("principal")).toEqual({ role: "school_admin", title: "principal" });
    expect(jobParts("head_of_department")).toEqual({ role: "teacher", title: "head_of_department" });
    expect(jobParts("nurse")).toEqual({ role: "nurse", title: null });
    expect([isJob("principal"), isJob("teacher"), isJob("owner"), isJob("")]).toEqual([true, true, false, false]);
  });
  it("are named by their title, and a title on the wrong role is ignored", () => {
    expect(roleLabel("school_admin", "school", "principal")).toBe("Principal");
    expect(roleLabel("teacher", "school", "head_of_department")).toBe("Head of department");
    expect(roleLabel("teacher", "school", "principal")).toBe("Teacher");
    expect(jobOf("school_admin", "principal")).toBe("principal");
    expect(jobOf("teacher", "principal")).toBe("teacher");
  });
  it("a Principal may not make a Director, as a school admin", () => {
    expect(mayManageRole(jobParts("principal").role, "director")).toBe(false);
  });
});

describe("sign-in pages", () => {
  it("put each role on one page", () => {
    expect([groupOf("director"), groupOf("school_admin", "principal"), groupOf("school_admin"), groupOf("teacher", "head_of_department"), groupOf("nurse"), groupOf("accountant"), groupOf("cashier"), groupOf("transport"), groupOf("super_admin")])
      .toEqual(["director", "director", "staff", "teacher", "staff", "staff", "staff", "staff", null]);
  });
  it("say kindly where to go instead", () => {
    expect(wrongPage("teacher", "staff")).toBe("This sign-in is for teachers. Use the staff sign-in instead.");
    expect(wrongPage("staff", "director")).toBe("This sign-in is for school staff. Use the Director sign-in instead.");
  });
  it("land in the role being used, else the one that sees most", () => {
    const list = [{ role: "nurse" as const }, { role: "school_admin" as const }, { role: "accountant" as const }];
    expect(pickRole(list, "accountant")?.role).toBe("accountant");
    expect(pickRole(list, null)?.role).toBe("school_admin");
    expect(pickRole([], null)).toBeNull();
  });
});
