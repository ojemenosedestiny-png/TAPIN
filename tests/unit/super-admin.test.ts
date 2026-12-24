import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acceptInvite, createInvite, inviteHash, openInvite } from "@/lib/invites";
import { changedFields, logoBytes, personSchema } from "@/lib/school-schema";
import { OPEN_WHEN_SUSPENDED, canAccessAs } from "@/lib/auth/roles";
import { PLATFORM_ACTIONS, auditDetail, auditLabel } from "@/lib/audit-labels";
import { deliverInvite, linkStates } from "@/lib/invite-send";

// Env values set here must not leak into other test files that share the worker.
afterEach(() => vi.unstubAllEnvs());
const audits = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock("@/lib/audit", () => ({ writeAudit: async (a: Record<string, unknown>) => { audits.push(a); } }));

// ---- a small stand-in for the database: login_invites plus the people and schools they point to ----
type Row = Record<string, unknown>;
const db = vi.hoisted(() => ({ invites: [] as Row[], signedIn: new Set<string>(), passwords: new Map<string, string>(), failPassword: false }));
function table(rows: () => Row[]) {
  const q = (op: "select" | "update" | "delete", patch?: Row) => {
    const filters: ((r: Row) => boolean)[] = [];
    let wantRows = op === "select";
    const run = () => {
      const hit = rows().filter((r) => filters.every((f) => f(r)));
      if (op === "update") hit.forEach((r) => Object.assign(r, patch));
      if (op === "delete") db.invites = db.invites.filter((r) => !hit.includes(r));
      return hit.map((r) => ({ ...r, users: { name: "Ada Obi", email: "ada@example.com" }, schools: { name: "Test School" } }));
    };
    const b = {
      eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), b),
      is: (k: string, v: unknown) => (filters.push((r) => (r[k] ?? null) === v), b),
      gt: (k: string, v: string) => (filters.push((r) => String(r[k]) > v), b),
      in: (k: string, v: unknown[]) => (filters.push((r) => v.includes(r[k])), b),
      order: () => b,
      select: () => ((wantRows = true), b),
      maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
      then: (ok: (v: unknown) => void) => { const data = run(); ok({ data: wantRows ? data : null, error: null }); },
    };
    return b;
  };
  return {
    select: () => q("select"),
    update: (patch: Row) => q("update", patch),
    delete: () => q("delete"),
    insert: async (row: Row) => { db.invites.push({ id: `inv-${db.invites.length}`, used_at: null, ...row }); return { error: null }; },
  };
}
const fake = {
  from: () => table(() => db.invites),
  auth: { admin: {
    getUserById: async (id: string) => ({ data: { user: { id, last_sign_in_at: db.signedIn.has(id) ? "2026-12-01T10:00:00Z" : null } }, error: null }),
    updateUserById: async (id: string, o: { password: string }) => {
      if (db.failPassword) return { error: { message: "weak" } };
      db.passwords.set(id, o.password);
      return { error: null };
    },
  } },
} as never;

const make = () => createInvite(fake, { userId: "u1", name: "Ada Obi", schoolId: "s1", school: "Test School", phone: "+2348031234567", actorId: "me" });
const tokenOf = (link: string) => link.split("/welcome/")[1]!;

describe("set-password links", () => {
  beforeEach(() => Object.assign(db, { invites: [], signedIn: new Set(), passwords: new Map(), failPassword: false }));

  it("keeps only a fingerprint of the link, and makes a WhatsApp message for it", async () => {
    const invite = (await make())!;
    expect(invite.link).toMatch(/^https:\/\/www\.tapinsafe\.app\/welcome\/[A-Za-z0-9_-]{43}$/);
    expect(db.invites).toHaveLength(1);
    expect(db.invites[0]!.token_hash).toBe(inviteHash(tokenOf(invite.link)));
    expect(JSON.stringify(db.invites)).not.toContain(tokenOf(invite.link));
    expect(invite.message).toContain(invite.link);
    expect(invite.message.trim()).toBe(invite.message);
  });

  it("works once, sets the password, and a new link replaces the old one", async () => {
    const first = (await make())!;
    const second = (await make())!;
    expect(db.invites).toHaveLength(1);
    expect(await openInvite(fake, tokenOf(first.link))).toBeNull();
    const ok = await acceptInvite(fake, tokenOf(second.link), "Secret-pass1");
    expect(ok.ok).toBe(true);
    expect(db.passwords.get("u1")).toBe("Secret-pass1");
    expect((await acceptInvite(fake, tokenOf(second.link), "Other-pass12")).ok).toBe(false);
    expect(db.passwords.get("u1")).toBe("Secret-pass1");
  });

  it("refuses an old link, a made-up one, and anyone who has signed in before", async () => {
    const invite = (await make())!;
    db.invites[0]!.expires_at = "2020-01-01T00:00:00.000Z";
    expect((await acceptInvite(fake, tokenOf(invite.link), "Secret-pass1")).ok).toBe(false);
    expect((await acceptInvite(fake, "x".repeat(43), "Secret-pass1")).ok).toBe(false);
    expect(await openInvite(fake, "../../etc")).toBeNull();
    const again = (await make())!;
    db.signedIn.add("u1");
    expect((await acceptInvite(fake, tokenOf(again.link), "Secret-pass1")).ok).toBe(false);
    expect(await make()).toBeNull();
    expect(db.passwords.size).toBe(0);
  });

  it("lets them try again when the password couldn't be saved", async () => {
    const invite = (await make())!;
    db.failPassword = true;
    expect((await acceptInvite(fake, tokenOf(invite.link), "Secret-pass1")).ok).toBe(false);
    db.failPassword = false;
    expect((await acceptInvite(fake, tokenOf(invite.link), "Secret-pass1")).ok).toBe(true);
  });
});

describe("what TapIn types about a school", () => {
  const png = (extra = 0) => `data:image/png;base64,${Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16 + extra)]).toString("base64")}`;
  it("takes a small PNG logo only", () => {
    expect(logoBytes(png())).not.toBeNull();
    expect(logoBytes(png(210 * 1024))).toBeNull();
    expect(logoBytes(`data:image/png;base64,${Buffer.from("<svg onload=x>").toString("base64")}`)).toBeNull();
    expect(logoBytes(png().replace("image/png", "image/svg+xml"))).toBeNull();
    expect(logoBytes(null)).toBeNull();
  });
  it("records only what changed", () => {
    expect(changedFields({ motto: null, slug: "a" }, { motto: "Light", slug: "a" }, { motto: "motto", slug: "web address" })).toEqual({ motto: "none → Light" });
    expect(changedFields({ motto: "" }, { motto: null }, { motto: "motto" })).toEqual({});
  });
  it("wants a real Nigerian WhatsApp number when one is given", () => {
    expect(personSchema.safeParse({ name: "Ada Obi", email: "ada@example.com", phone: "0803 123 4567" }).data?.phone).toBe("+2348031234567");
    expect(personSchema.safeParse({ name: "Ada Obi", email: "ada@example.com", phone: "" }).data?.phone).toBeNull();
    expect(personSchema.safeParse({ name: "Ada Obi", email: "ada@example.com", phone: "12" }).success).toBe(false);
  });
  it("names every change in the school's history in plain words", () => {
    for (const a of PLATFORM_ACTIONS) expect(auditLabel(a), a).not.toBe(a.replace(/[._]/g, " ").replace(/^\w/, (c) => c.toUpperCase()));
    expect(auditDetail({ a: "1", b: "2", c: "3", d: "4", e: "5" }, 20)).toContain("e: 5");
  });
});

describe("a suspended school", () => {
  it("keeps the pages that keep children safe, for the people who use them", () => {
    expect(OPEN_WHEN_SUSPENDED).toEqual(expect.arrayContaining(["emergency", "pickup", "safety", "room"]));
    for (const shut of ["today", "students", "wallet", "fees", "moments", "lessons", "reports", "settings", "staff"] as const) expect(OPEN_WHEN_SUSPENDED).not.toContain(shut);
    expect(canAccessAs("teacher", "room", "church")).toBe(true);
    expect(canAccessAs("school_admin", "emergency", "school")).toBe(true);
  });
});

describe("sending someone their personal link", () => {
  const person = { userId: "u1", name: "Ada Obi", schoolId: "s1", school: "Test School", role: "Accountant", phone: "+2348031234567", actorId: "me" };
  beforeEach(() => {
    Object.assign(db, { invites: [], signedIn: new Set(), passwords: new Map(), failPassword: false });
    audits.length = 0;
    vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "EAAtest"); vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "123");
    vi.stubEnv("WHATSAPP_TEMPLATE_ACCOUNT_INVITE", "school_account_invite:3");
  });

  it("sends it by WhatsApp naming the person, their role and the school, with the code in the button", async () => {
    const send = vi.fn(async () => ({ ok: true as const, messageId: "m1" }));
    const d = await deliverInvite(fake, person, send);
    expect(d.status).toBe("sent");
    const [to, template, data] = send.mock.calls[0] as unknown as [string, { name: string }, Record<string, string>];
    expect(to).toBe("+2348031234567");
    expect(template.name).toBe("school_account_invite");
    expect(data).toMatchObject({ 1: "Ada Obi", 2: "Accountant", 3: "Test School" });
    expect(db.invites[0]!.token_hash).toBe(inviteHash(data.button!));
    expect(audits[0]).toMatchObject({ action: "user.invite", details: { name: "Ada Obi", role: "Accountant", sent: "by WhatsApp" } });
    expect(JSON.stringify(audits)).not.toContain(data.button!); // the link never goes in the History
  });

  it("hands the link over to send by hand when there is no template, no number, or WhatsApp fails", async () => {
    const send = vi.fn(async () => ({ ok: false as const, error: "Meta 400", retryable: false }));
    expect((await deliverInvite(fake, person, send)).status).toBe("share");
    expect((await deliverInvite(fake, { ...person, phone: null }, send)).status).toBe("share");
    vi.stubEnv("WHATSAPP_TEMPLATE_ACCOUNT_INVITE", "");
    const d = await deliverInvite(fake, person, send);
    expect(d.status === "share" && d.invite.message).toContain("your TapIn Accountant account at Test School");
    expect(send).toHaveBeenCalledTimes(1); // only the first had both a number and a template
    expect(audits.at(-1)).toMatchObject({ details: { sent: "link shown to send" } });
    expect(db.invites.filter((r) => !r.used_at)).toHaveLength(1); // each new link replaced the one before
  });

  it("makes no link for someone who has signed in", async () => {
    db.signedIn.add("u1");
    expect((await deliverInvite(fake, person, vi.fn())).status).toBe("signed_in");
    expect(db.invites).toHaveLength(0);
  });

  it("tells the team list who is active, invited or out of date", async () => {
    db.signedIn.add("u3");
    db.invites.push({ id: "a", user_id: "u1", school_id: "s1", expires_at: "2999-01-01T00:00:00Z", used_at: null, phone: "+2348031234567" });
    db.invites.push({ id: "b", user_id: "u2", school_id: "s1", expires_at: "2020-01-01T00:00:00Z", used_at: null, phone: null });
    const st = await linkStates(fake, "s1", ["u1", "u2", "u3", "u4", "u1"]);
    expect([...st.keys()]).toEqual(["u1", "u2", "u3", "u4"]);
    expect(st.get("u1")).toMatchObject({ state: "invited", phone: "+2348031234567" });
    expect(st.get("u2")?.state).toBe("expired");
    expect(st.get("u3")).toMatchObject({ state: "active", lastSignIn: "2026-12-01T10:00:00Z" });
    expect(st.get("u4")?.state).toBe("none");
  });
});
