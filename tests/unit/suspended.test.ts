import { beforeEach, describe, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({ role: "school_admin", status: "suspended" as string | undefined, missing: false }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`to ${to}`); } }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({
  auth: { getUser: async () => ({ data: { user: { id: "u" } } }), mfa: { getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: "aal1", nextLevel: "aal1" } }) } },
  from: () => ({ select: (cols: string) => ({ eq: () => ({ maybeSingle: async () => {
    // Before the database update the status column isn't there: the lookup fails, and works without it.
    if (s.missing && cols.includes("status")) return { data: null, error: { code: "42703" } };
    return { data: { id: "u", email: "a@example.com", name: "A", role: s.role, school_id: "S", schools: { name: "School", kind: "school", ...(s.missing ? {} : { status: s.status }) } }, error: null };
  } }) }) }),
}) }));
import { getSchoolAdmin, requireArea, requireSchoolAreaAny } from "@/lib/auth/session";

describe("pages while a school is suspended", () => {
  beforeEach(() => Object.assign(s, { role: "school_admin", status: "suspended", missing: false }));
  it("sends people from closed pages to the paused page", async () => {
    await expect(requireArea("students")).rejects.toThrow("to /suspended");
    await expect(requireArea("wallet")).rejects.toThrow("to /suspended");
    expect(await getSchoolAdmin()).toBeNull();
  });
  it("keeps the roll call, pickup and their own account open", async () => {
    for (const area of ["emergency", "pickup", "account", "help"] as const) expect((await requireArea(area)).suspended).toBe(true);
    expect((await requireSchoolAreaAny(["families", "pickup"])).id).toBe("u");
  });
  it("changes nothing for an active school, or before the database update", async () => {
    s.status = "active";
    expect((await requireArea("students")).suspended).toBe(false);
    s.missing = true;
    expect((await requireArea("students")).suspended).toBe(false);
    expect(await getSchoolAdmin()).not.toBeNull();
  });
});
