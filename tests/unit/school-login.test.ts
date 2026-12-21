import { beforeEach, describe, expect, it, vi } from "vitest";

const s = vi.hoisted(() => ({ role: "teacher", active: "B", site: null as null | { id: string; name: string }, members: [] as { schoolId: string; role: string; kind: string }[], mfa: "aal1", out: vi.fn(async () => {}), rpc: vi.fn(async () => ({ data: true })) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ set: () => {}, delete: () => {} }) }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`to ${to}`); } }));
vi.mock("@/lib/rate-limit-shared", () => ({ checkRateLimitShared: async () => ({ ok: true }) }));
vi.mock("@/lib/brand-server", () => ({ siteSchool: async () => s.site }));
vi.mock("@/lib/team", () => ({ myMemberships: async () => s.members }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc: s.rpc }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({
  auth: { signInWithPassword: async () => ({ error: null }), getUser: async () => ({ data: { user: { id: "u" } } }), signOut: s.out, mfa: { getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: "aal1", nextLevel: s.mfa } }) } },
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: "u", role: s.role, school_id: s.active } }) }) }) }),
}) }));
import { login } from "@/app/(auth)/login/actions";

const go = () => { const f = new FormData(); f.set("email", "a@example.com"); f.set("password", "x"); return login({}, f); };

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
