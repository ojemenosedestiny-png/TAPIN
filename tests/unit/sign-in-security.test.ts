import { beforeEach, describe, expect, it, vi } from "vitest";
import { lockKey, lockedText } from "@/lib/auth/lockout";
import { checkCode, pendingSignIn, sendCode, MAX_CODE_TRIES } from "@/lib/auth/whatsapp-code";

const sent = vi.hoisted(() => [] as { to: string; vars: Record<string, string> }[]);
const wa = vi.hoisted(() => ({ ok: true }));
vi.mock("@/lib/termii", () => ({
  messagingApi: () => ({ apiKey: "", baseUrl: "" }),
  whatsappTemplateFor: (t: string) => (t === "otp" ? { deviceId: "meta", templateId: "otp" } : null),
  sendWhatsAppTemplate: async (_api: unknown, to: string, _t: unknown, vars: Record<string, string>) => { sent.push({ to, vars }); return wa.ok ? { ok: true } : { ok: false, error: "x" }; },
}));

// ---- sign_in_codes in memory ----
type Row = Record<string, unknown>;
let rows: Row[] = [];
function from() {
  const q = (op: "select" | "update" | "delete", patch?: Row) => {
    const f: ((r: Row) => boolean)[] = [];
    const run = () => {
      const hit = rows.filter((r) => f.every((x) => x(r)));
      if (op === "update") hit.forEach((r) => Object.assign(r, patch));
      if (op === "delete") rows = rows.filter((r) => !hit.includes(r));
      return hit.map((r) => ({ ...r }));
    };
    const b = {
      eq: (k: string, v: unknown) => (f.push((r) => r[k] === v), b),
      select: () => b,
      maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
      then: (ok: (v: unknown) => void) => ok({ data: run(), error: null }),
    };
    return b;
  };
  return {
    select: () => q("select"),
    update: (p: Row) => q("update", p),
    delete: () => q("delete"),
    upsert: async (r: Row) => { rows = rows.filter((x) => x.user_id !== r.user_id); rows.push({ ...r }); return { error: null }; },
  };
}
const db = { from } as never;
const U = "8f1c2f4e-0000-4000-8000-000000000001";

beforeEach(() => { rows = []; sent.length = 0; wa.ok = true; });

describe("locking an account after wrong passwords", () => {
  it("knows each account by a fingerprint only, the same whatever the case", () => {
    const k = lockKey("staff", "Ada@School.ng");
    expect(k).toMatch(/^[0-9a-f]{64}$/);
    expect(k).toBe(lockKey("staff", " ada@school.ng "));
    expect(k).not.toBe(lockKey("parent", "ada@school.ng"));
    expect(k).not.toContain("ada");
    expect(lockedText(15)).toContain("locked for 15 minutes");
    expect(lockedText(1)).toContain("1 minute.");
  });
});

describe("two-step sign-in by WhatsApp code", () => {
  const start = async () => {
    const s = await sendCode(db, { userId: U, phone: "+2348031234567", purpose: "sign_in", landing: "school:director" });
    if (!s.ok) throw new Error(s.error);
    return { key: s.pendingKey!, code: sent.at(-1)!.vars["1"]! };
  };

  it("sends a 6-digit code by WhatsApp and stores only fingerprints", async () => {
    const { key, code } = await start();
    expect(code).toMatch(/^\d{6}$/);
    expect(sent[0]!.to).toBe("+2348031234567");
    const stored = JSON.stringify(rows);
    expect(stored).not.toContain(code);
    expect(stored).not.toContain(key);
    expect(rows[0]).toMatchObject({ phone_tail: "4567", attempts: 0, purpose: "sign_in" });
    expect(await pendingSignIn(db, key)).toMatchObject({ userId: U, landing: "school:director", tail: "4567" });
    expect(await pendingSignIn(db, "x".repeat(43))).toBeNull();
    expect(await pendingSignIn(db, undefined)).toBeNull();
  });

  it("works once, and a new code replaces the old one", async () => {
    const first = await start();
    const second = await start();
    expect(await pendingSignIn(db, first.key)).toBeNull();
    if (first.code !== second.code) expect(await checkCode(db, U, "sign_in", first.code)).toBe("wrong");
    expect(await checkCode(db, U, "sign_in", second.code)).toBe("ok");
    expect(await checkCode(db, U, "sign_in", second.code)).toBe("expired");
  });

  it("allows 5 tries, then the sign-in starts again", async () => {
    const { key, code } = await start();
    const wrong = code === "000000" ? "111111" : "000000";
    for (let i = 1; i < MAX_CODE_TRIES; i++) expect(await checkCode(db, U, "sign_in", wrong)).toBe("wrong");
    expect(await checkCode(db, U, "sign_in", wrong)).toBe("expired");
    expect(await checkCode(db, U, "sign_in", code)).toBe("expired");
    expect(await pendingSignIn(db, key)).toBeNull();
  });

  it("refuses an old code, and a code meant for something else", async () => {
    const { code } = await start();
    expect(await checkCode(db, U, "enable", code)).toBe("expired");
    rows[0]!.expires_at = new Date(Date.now() - 1000).toISOString();
    expect(await checkCode(db, U, "sign_in", code)).toBe("expired");
  });

  it("keeps nothing when WhatsApp can't deliver", async () => {
    wa.ok = false;
    const s = await sendCode(db, { userId: U, phone: "+2348031234567", purpose: "sign_in" });
    expect(s.ok).toBe(false);
    expect(rows).toHaveLength(0);
  });
});
