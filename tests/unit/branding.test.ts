import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { brandColours, brandCss, contrast, panelColour } from "@/lib/brand";
import { RESERVED_SLUGS, SCHOOL_HEADER, isSlug, slugFromHost } from "@/lib/school-site";

const state = vi.hoisted(() => ({ user: null as null | { email?: string; phone?: string }, rpc: { data: true as unknown, error: null as unknown } }));
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: { getUser: async () => ({ data: { user: state.user } }), signOut: async () => {} }, rpc: async () => state.rpc }) }));
import { proxy } from "@/proxy";

describe("a school's web address", () => {
  it("reads the school from the address", () => {
    expect(slugFromHost("emerald.tapinsafe.app")).toBe("emerald");
    expect(slugFromHost("EMERALD.tapinsafe.app:443")).toBe("emerald");
    for (const h of ["www.tapinsafe.app", "tapinsafe.app", "tapin-abc.vercel.app", "localhost:3000", "emerald.tapinsafe.app.evil.com", "eviltapinsafe.app", "", null]) expect(slugFromHost(h)).toBeNull();
  });
  it("understands emerald.localhost only in development", () => {
    expect(slugFromHost("emerald.localhost:3000", true)).toBe("emerald");
    expect(slugFromHost("emerald.localhost:3000")).toBeNull();
  });
  it("refuses reserved and odd names, with the same list as the database", () => {
    for (const s of ["www", "login", "ab", "-abc", "abc-", "a--b", "Emerald", "a.b", "a".repeat(33), 5]) expect(isSlug(s)).toBe(false);
    for (const s of ["emerald", "st-marys", "school2"]) expect(isSlug(s)).toBe(true);
    const sql = readFileSync("supabase/migrations/20270112000001_school_branding.sql", "utf8");
    expect([...sql.matchAll(/array\[(.*?)\]/g)][0]![1]!.split(",").map((x) => x.replace(/'/g, ""))).toEqual(RESERVED_SLUGS);
  });
});

describe("a school's colours", () => {
  it("stay readable whatever the school picks", () => {
    for (const c of ["#ffff00", "#ffffff", "#000000", "#ff0000", "#0f766e", "#1e3a8a", "#22c55e", "#f9a8d4", "#7f7f7f"]) {
      const { light, dark } = brandColours(c, c);
      expect(contrast(light["--primary"]!, "#ffffff")).toBeGreaterThanOrEqual(4.5);
      expect(contrast(light["--accent-foreground"]!, light["--brand-light"]!)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(light["--brand"]!, light["--accent"]!)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(dark["--brand"]!, "#0b1312")).toBeGreaterThanOrEqual(4.5);
      expect(contrast(dark["--primary-foreground"]!, dark["--primary"]!)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(dark["--accent-foreground"]!, dark["--accent"]!)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(dark["--brand"]!, dark["--brand-light"]!)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(panelColour(c), "#ffffff")).toBeGreaterThanOrEqual(11);
    }
  });
  it("change nothing when a school has none, and never let anything but a colour into the page", () => {
    expect(brandCss(null, null)).toBe("");
    expect(brandCss("red}</style><script>", "#GGGGGG")).toBe("");
    expect(brandCss("#1e3a8a", null)).toMatch(/^:root,\.theme-light\{--brand:#1e3a8a;/);
  });
});

describe("proxy", () => {
  const go = (host: string, path = "/login", headers: Record<string, string> = {}) => proxy(new NextRequest(`https://${host}${path}`, { headers: { host, ...headers } }));
  const passed = (r: Response) => r.headers.get(`x-middleware-request-${SCHOOL_HEADER}`);
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://x.supabase.co"); vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "k");
    state.user = null; state.rpc = { data: true, error: null };
  });
  it("shows a school's own sign-in page on its address and TapIn's on www", async () => {
    const r = await go("emerald.tapinsafe.app");
    expect(r.headers.get("x-middleware-rewrite")).toContain("/s/emerald/login");
    expect(passed(r)).toBe("emerald");
    expect((await go("www.tapinsafe.app")).headers.get("x-middleware-rewrite")).toBeNull();
  });
  it("never believes a school named by the browser", async () => {
    expect(passed(await go("www.tapinsafe.app", "/privacy", { [SCHOOL_HEADER]: "emerald" }))).toBeNull();
    expect(passed(await go("emerald.tapinsafe.app", "/privacy", { [SCHOOL_HEADER]: "other" }))).toBe("emerald");
  });
  it("answers 404 for an address no school uses", async () => {
    state.rpc = { data: false, error: null };
    for (const h of ["nobody.tapinsafe.app", "api.tapinsafe.app", "a.b.tapinsafe.app"]) {
      const r = await go(h, "/");
      expect(r.status).toBe(404);
      expect(r.headers.get("x-middleware-rewrite")).toContain("/school-not-found");
    }
  });
  it("does not say 'not found' when the database can't be asked", async () => {
    state.rpc = { data: null, error: { code: "x" } };
    expect((await go("outage.tapinsafe.app")).status).toBe(200);
  });
  it("opens a school's address on its front page (website or sign-in choices), and leaves TapIn's home page alone", async () => {
    const at = (r: Response) => new URL(r.headers.get("x-middleware-rewrite")!);
    expect(at(await go("emerald.tapinsafe.app", "/")).pathname).toBe("/s/emerald");
    const chooseHere = at(await go("emerald.tapinsafe.app", "/?choose=1"));
    expect(chooseHere.pathname + chooseHere.search).toBe("/s/emerald?choose=1");
    const signin = at(await go("emerald.tapinsafe.app", "/signin?choose=1"));
    expect(signin.pathname + signin.search).toBe("/s/emerald/signin?choose=1");
    expect((await go("www.tapinsafe.app", "/signin")).headers.get("location")).toBe("https://www.tapinsafe.app/login");
    expect((await go("www.tapinsafe.app", "/")).headers.get("location")).toBeNull();
    expect((await go("www.tapinsafe.app", "/s/emerald/login")).headers.get("location")).toBe("https://www.tapinsafe.app/login");
    expect((await go("emerald.tapinsafe.app", "/students")).headers.get("location")).toBe("https://emerald.tapinsafe.app/login");
  });
  it("gives each group its own sign-in page on a school's address, and only there", async () => {
    for (const g of ["director", "staff", "teacher"]) {
      const r = await go("emerald.tapinsafe.app", `/${g}`);
      expect(r.headers.get("x-middleware-rewrite")).toContain(`/s/emerald/signin/${g}`);
      expect(r.headers.get("location")).toBeNull();
    }
    expect((await go("www.tapinsafe.app", "/teacher")).headers.get("location")).toBe("https://www.tapinsafe.app/login");
    expect((await go("www.tapinsafe.app", "/staff")).headers.get("location")).toBe("https://www.tapinsafe.app/login");
  });
  it("sends someone already signed in from a sign-in page to their dashboard, and keeps the Staff page working", async () => {
    state.user = { email: "t@example.com" };
    expect((await go("emerald.tapinsafe.app", "/teacher")).headers.get("location")).toBe("https://emerald.tapinsafe.app/");
    expect((await go("emerald.tapinsafe.app", "/signin")).headers.get("location")).toBe("https://emerald.tapinsafe.app/");
    const staff = await go("emerald.tapinsafe.app", "/staff");
    expect(staff.headers.get("location")).toBeNull();
    expect(staff.headers.get("x-middleware-rewrite")).toBeNull();
    state.user = { phone: "2348031234567" };
    expect((await go("emerald.tapinsafe.app", "/director")).headers.get("location")).toBe("https://emerald.tapinsafe.app/");
  });
  it("gives students a sign-in page on their school's address only, and keeps them on their own page", async () => {
    expect((await go("emerald.tapinsafe.app", "/student")).headers.get("x-middleware-rewrite")).toContain("/s/emerald/student");
    expect((await go("www.tapinsafe.app", "/student")).headers.get("location")).toBe("https://www.tapinsafe.app/login");
    expect((await go("emerald.tapinsafe.app", "/my-day")).headers.get("location")).toBe("https://emerald.tapinsafe.app/student");
    state.user = { email: "8f1c2f4e-0000-4000-8000-000000000001@students.tapinsafe.app" };
    for (const p of ["/", "/student", "/today", "/students", "/parent", "/platform", "/login", "/teacher"]) {
      expect((await go("emerald.tapinsafe.app", p)).headers.get("location"), p).toBe("https://emerald.tapinsafe.app/my-day");
    }
    expect((await go("emerald.tapinsafe.app", "/my-day")).headers.get("location")).toBeNull();
    state.user = { email: "t@example.com" };
    expect((await go("emerald.tapinsafe.app", "/my-day")).headers.get("location")).toBe("https://emerald.tapinsafe.app/today");
    state.user = { phone: "2348031234567" };
    expect((await go("emerald.tapinsafe.app", "/student")).headers.get("location")).toBe("https://emerald.tapinsafe.app/parent");
  });
  it("lets ?school= stand in for the address in development", async () => {
    const r = await go("localhost:3000", "/login?school=emerald");
    expect(r.headers.get("x-middleware-rewrite")).toContain("/s/emerald/login");
    expect(r.headers.get("set-cookie")).toContain("tapin_dev_school=emerald");
  });
});
