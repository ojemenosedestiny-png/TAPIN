import { beforeEach, describe, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({ role: "teacher", active: "B", site: null as null | { id: string; name: string }, members: [] as { schoolId: string; role: string; kind: string; title?: string | null }[], mfa: "aal1", out: vi.fn(async () => {}), rpc: vi.fn(async () => ({ data: true })), set: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ set: s.set, delete: () => {} }) }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`to ${to}`); } }));
vi.mock("@/lib/rate-limit-shared", () => ({ checkRateLimitShared: async () => ({ ok: true }) }));
vi.mock("@/lib/brand-server", () => ({ siteSchool: async () => s.site }));
vi.mock("@/lib/team", () => ({ myMemberships: async () => s.members, membershipKey: (a: string, b: string) => `${a}:${b}` }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc: s.rpc, from: () => { const q = { select: () => q, eq: () => q, ilike: () => q, maybeSingle: async () => ({ data: null, error: null }) }; return q; } }) }));
// The lock after wrong passwords and the History have their own tests (sign-in-security.test.ts).
vi.mock("@/lib/auth/lockout", () => ({ lockKey: () => "k", lockedFor: async () => null, wrongPassword: async () => null, rightPassword: async () => {}, lockedText: () => "" }));
vi.mock("@/lib/audit", () => ({ writeAudit: async () => {} }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({
  auth: { signInWithPassword: async () => ({ error: null }), getUser: async () => ({ data: { user: { id: "u" } } }), signOut: s.out, mfa: { getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: "aal1", nextLevel: s.mfa } }) } },
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: "u", role: s.role, school_id: s.active } }) }) }) }),
}) }));
import { login } from "@/app/(auth)/login/actions";

const go = (group?: string) => { const f = new FormData(); f.set("email", "a@example.com"); f.set("password", "x"); if (group) f.set("group", group); return login({}, f); };

describe("signing in on a school's own address", () => {
  beforeEach(() => { vi.clearAllMocks(); Object.assign(s, { role: "teacher", active: "B", site: { id: "A", name: "School A" }, members: [{ schoolId: "B", role: "teacher", kind: "school" }], mfa: "aal1" }); });
  it("refuses someone who doesn't work there, and signs them out again", async () => {
    expect((await go()).errors?._form).toBe("This login isn't for School A. Sign in at www.tapinsafe.app instead.");
    expect(s.out).toHaveBeenCalled();
    expect(s.rpc).not.toHaveBeenCalled();
  });
  it("carries on in this school for someone who works at two", async () => {
    s.members.push({ schoolId: "A", role: "nurse", kind: "school" });
    await expect(go()).rejects.toThrow(/^to \//);
    expect(s.rpc).toHaveBeenCalledWith("member_switch", { p_user: "u", p_school: "A", p_role: "nurse" });
  });
  it("changes nothing before the two-factor code", async () => {
    s.members.push({ schoolId: "A", role: "nurse", kind: "school" }); s.mfa = "aal2";
    await expect(go()).rejects.toThrow("to /auth/mfa");
    expect(s.rpc).not.toHaveBeenCalled();
  });
  it("lets TapIn in everywhere, and leaves TapIn's own address as it was", async () => {
    s.role = "super_admin";
    await expect(go()).rejects.toThrow("to /platform");
    Object.assign(s, { role: "teacher", site: null, members: [] });
    await expect(go()).rejects.toThrow(/^to \//);
    expect(s.out).not.toHaveBeenCalled();
  });
});

describe("a group's own sign-in page (/director, /staff, /teacher)", () => {
  beforeEach(() => { vi.clearAllMocks(); Object.assign(s, { role: "teacher", active: "A", site: { id: "A", name: "School A" }, members: [{ schoolId: "A", role: "teacher", kind: "school" }], mfa: "aal1" }); });
  it("refuses the wrong group kindly, points to their page, and signs them out", async () => {
    const r = await go("staff");
    expect(r.errors?._form).toBe("This sign-in is for school staff. Use the teacher sign-in instead.");
    expect(r.link).toEqual({ href: "/teacher", label: "Go to the teacher sign-in" });
    expect(s.out).toHaveBeenCalled();
    expect(s.set).not.toHaveBeenCalledWith("tapin_sign_in", expect.anything(), expect.anything());
  });
  it("sends a Principal to the Director's page, and lets them in there", async () => {
    Object.assign(s, { role: "school_admin", members: [{ schoolId: "A", role: "school_admin", kind: "school", title: "principal" }] });
    expect((await go("staff")).link?.href).toBe("/director");
    await expect(go("director")).rejects.toThrow("to /today");
  });
  it("lands someone with two roles in the role of the page they used, and remembers the page", async () => {
    Object.assign(s, { role: "director", members: [{ schoolId: "A", role: "director", kind: "school" }, { schoolId: "A", role: "teacher", kind: "school" }] });
    await expect(go("teacher")).rejects.toThrow("to /today");
    expect(s.rpc).toHaveBeenCalledWith("member_switch", { p_user: "u", p_school: "A", p_role: "teacher" });
    expect(s.set).toHaveBeenCalledWith("tapin_sign_in", "teacher", expect.objectContaining({ httpOnly: true }));
  });
  it("sends each new role to its own page", async () => {
    for (const [role, home] of [["accountant", "/fees"], ["cashier", "/wallet"], ["transport", "/pickup"], ["nurse", "/sick-bay"]]) {
      vi.clearAllMocks();
      Object.assign(s, { role: "teacher", members: [{ schoolId: "A", role: "teacher", kind: "school" }, { schoolId: "A", role, kind: "school" }] });
      await expect(go("staff")).rejects.toThrow(`to ${home}`);
    }
  });
  it("keeps the role for after the two-step code, changing nothing before it", async () => {
    Object.assign(s, { role: "director", mfa: "aal2", members: [{ schoolId: "A", role: "director", kind: "school" }, { schoolId: "A", role: "teacher", kind: "school" }] });
    await expect(go("teacher")).rejects.toThrow("to /auth/mfa");
    expect(s.rpc).not.toHaveBeenCalled();
    expect(s.set).toHaveBeenCalledWith("tapin_landing", "A:teacher", expect.objectContaining({ httpOnly: true }));
  });
  it("does not let TapIn's own login use a school's page, or another school's staff", async () => {
    Object.assign(s, { role: "super_admin", members: [] });
    expect((await go("director")).errors?._form).toMatch(/^This login isn't for School A/);
    Object.assign(s, { role: "teacher", active: "B", members: [{ schoolId: "B", role: "teacher", kind: "school" }] });
    expect((await go("teacher")).errors?._form).toMatch(/^This login isn't for School A/);
    expect(s.rpc).not.toHaveBeenCalled();
  });
});
