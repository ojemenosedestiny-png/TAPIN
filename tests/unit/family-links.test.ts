import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  deliverParentInvite, deliverStudentInvite, isStudentEmail, openFamilyInvite, parentLinkStates, spendInvite, studentEmail, studentPasswordProblem,
} from "@/lib/family-invites";
import { inviteHash, openInvite } from "@/lib/invites";
import { studentByAdmission, studentByCard } from "@/lib/student-signin";
import { deviceSchema } from "@/lib/validation";

// Env values set here must not leak into other test files that share the worker.
afterEach(() => vi.unstubAllEnvs());
const audits = vi.hoisted(() => [] as Record<string, unknown>[]);
vi.mock("@/lib/audit", () => ({ writeAudit: async (a: Record<string, unknown>) => { audits.push(a); } }));

// ---- a small stand-in for the database: a few tables, filters and joins written out by hand ----
type Row = Record<string, unknown>;
const t = vi.hoisted(() => ({ tables: {} as Record<string, Row[]>, rpc: [] as Row[] }));
const joins: Record<string, (r: Row) => Row> = {
  login_invites: (r) => ({
    ...r, schools: { name: "Test School" }, users: r.user_id ? { name: "Ada Obi", email: "ada@example.com" } : null,
    guardians: t.tables.guardians?.find((g) => g.id === r.guardian_id) ?? null,
    students: t.tables.students?.find((s) => s.id === r.student_id) ?? null,
  }),
  students: (r) => ({ ...r, classes: t.tables.classes?.find((c) => c.id === r.class_id) ?? null }),
};
function from(name: string) {
  const rows = () => (t.tables[name] ??= []);
  const q = (op: "select" | "update" | "delete", patch?: Row) => {
    const filters: ((r: Row) => boolean)[] = [];
    let wantRows = op === "select";
    let limit = Infinity;
    const run = () => {
      const hit = rows().filter((r) => filters.every((f) => f(r))).slice(0, limit);
      if (op === "update") hit.forEach((r) => Object.assign(r, patch));
      if (op === "delete") t.tables[name] = rows().filter((r) => !hit.includes(r));
      return hit.map((r) => (joins[name] ? joins[name](r) : { ...r }));
    };
    const b = {
      eq: (k: string, v: unknown) => (filters.push((r) => r[k] === v), b),
      is: (k: string, v: unknown) => (filters.push((r) => (r[k] ?? null) === v), b),
      not: (k: string, _op: string, v: unknown) => (filters.push((r) => (r[k] ?? null) !== v), b),
      gt: (k: string, v: string) => (filters.push((r) => String(r[k]) > v), b),
      in: (k: string, v: unknown[]) => (filters.push((r) => v.includes(r[k])), b),
      ilike: (k: string, v: string) => (filters.push((r) => String(r[k]).toLowerCase() === v.replace(/\\(.)/g, "$1").toLowerCase()), b),
      order: () => b,
      limit: (n: number) => ((limit = n), b),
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
    insert: async (row: Row) => { rows().push({ id: `${name}-${rows().length}`, used_at: null, ...row }); return { error: null }; },
  };
}
const fake = { from, rpc: async () => ({ data: t.rpc, error: null }) } as never;

const PARENT = { id: "g1", name: "Ngozi Eze", phone: "+2348031234567", school_id: "s1" };
const CHILD = { id: "st1", first_name: "Chidi", admission_no: "EM/2026/014", status: "active", login_id: null as string | null, school_id: "s1", class_id: "c1" };
const parentInvite = { guardianId: "g1", parentName: "Ngozi Eze", childFirst: "Chidi", schoolId: "s1", school: "Test School", phone: "+2348031234567", actorId: "me" };

beforeEach(() => {
  t.tables = { guardians: [{ ...PARENT }], students: [{ ...CHILD }], classes: [{ id: "c1", card_sign_in: false }], login_invites: [], cards: [] };
  t.rpc = [];
  audits.length = 0;
  vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "EAAtest"); vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "123");
  vi.stubEnv("WHATSAPP_TEMPLATE_PARENT_INVITE", "school_parent_invite:3");
  vi.stubEnv("WHATSAPP_TEMPLATE_STUDENT_INVITE", "school_student_invite:3");
});

describe("a parent's own link", () => {
  it("goes by WhatsApp naming the parent, the child and the school, and the History holds no names or numbers", async () => {
    const send = vi.fn(async () => ({ ok: true as const, messageId: "m1" }));
    expect((await deliverParentInvite(fake, parentInvite, send)).status).toBe("sent");
    const [to, template, data] = send.mock.calls[0] as unknown as [string, { name: string }, Record<string, string>];
    expect([to, template.name]).toEqual(["+2348031234567", "school_parent_invite"]);
    expect(data).toMatchObject({ 1: "Ngozi Eze", 2: "Chidi", 3: "Test School" });
    const row = t.tables.login_invites![0]!;
    expect(row).toMatchObject({ guardian_id: "g1", token_hash: inviteHash(data.button!) });
    expect(row.user_id).toBeUndefined();
    expect(audits[0]).toMatchObject({ action: "guardian.invite", entity: "guardians", entityId: "g1" });
    expect(JSON.stringify(audits)).not.toMatch(/Chidi|Ngozi|2348031234567|${data.button}/);
  });

  it("is handed over to send by hand without the template, and a new link replaces the old one", async () => {
    vi.stubEnv("WHATSAPP_TEMPLATE_PARENT_INVITE", "");
    const send = vi.fn();
    const a = await deliverParentInvite(fake, parentInvite, send);
    const b = await deliverParentInvite(fake, parentInvite, send);
    expect(send).not.toHaveBeenCalled();
    expect(b.status === "share" && b.invite.message).toContain("Chidi is registered at Test School");
    expect(a.status === "share" && b.status === "share" && a.invite.link !== b.invite.link).toBe(true);
    expect(t.tables.login_invites).toHaveLength(1);
  });

  it("opens only the parent's page, works once, and is never taken for a staff link", async () => {
    const d = await deliverParentInvite(fake, { ...parentInvite }, vi.fn(async () => ({ ok: true as const, messageId: "m" })));
    expect(d.status).toBe("sent");
    const token = "x".repeat(43);
    t.tables.login_invites![0]!.token_hash = inviteHash(token);
    t.tables.login_invites![0]!.expires_at = new Date(Date.now() + 86_400_000).toISOString();
    const open = await openFamilyInvite(fake, token);
    expect(open).toMatchObject({ kind: "parent", guardianId: "g1", phone: "+2348031234567" });
    expect(await openInvite(fake, token)).toBeNull(); // the staff page doesn't crash on it, and refuses it
    expect(await spendInvite(fake, open!.id)).toBe(true);
    expect(await spendInvite(fake, open!.id)).toBe(false); // twice at once: only one gets through
    expect(await openFamilyInvite(fake, token)).toBeNull();
  });

  it("stops working after 7 days, and for a malformed token", async () => {
    const token = "y".repeat(43);
    t.tables.login_invites!.push({ id: "old", guardian_id: "g1", token_hash: inviteHash(token), used_at: null, expires_at: new Date(Date.now() - 1000).toISOString() });
    expect(await openFamilyInvite(fake, token)).toBeNull();
    expect(await openFamilyInvite(fake, "short")).toBeNull();
  });

  it("shows who has signed in, who has a link waiting, and whose link ran out", async () => {
    t.rpc = [{ guardian_id: "g1", last_sign_in_at: "2026-12-20T08:00:00Z" }];
    t.tables.login_invites = [
      { school_id: "s1", guardian_id: "g2", expires_at: new Date(Date.now() + 86_400_000).toISOString(), used_at: null },
      { school_id: "s1", guardian_id: "g3", expires_at: new Date(Date.now() - 1000).toISOString(), used_at: null },
    ];
    const s = await parentLinkStates(fake, "s1", ["g1", "g2", "g3", "g4"]);
    expect([...s.values()].map((x) => x.state)).toEqual(["active", "invited", "expired", "none"]);
  });
});

describe("a student's login", () => {
  it("is set up by a parent with a link the student never sees", async () => {
    const send = vi.fn(async () => ({ ok: true as const, messageId: "m" }));
    await deliverStudentInvite(fake, { ...parentInvite, studentId: "st1" }, send);
    const [, template, data] = send.mock.calls[0] as unknown as [string, { name: string }, Record<string, string>];
    expect(template.name).toBe("school_student_invite");
    expect(data).toMatchObject({ 1: "Ngozi Eze", 2: "Chidi", 3: "Test School" });
    expect(t.tables.login_invites![0]).toMatchObject({ student_id: "st1", phone: "+2348031234567" });
    expect(audits[0]).toMatchObject({ action: "student.invite", entity: "students", entityId: "st1" });
  });

  it("is kept apart from staff and parents, with a simple password rule", () => {
    expect(isStudentEmail(studentEmail("st1"))).toBe(true);
    for (const e of ["t@example.com", "x@students.tapinsafe.app.evil.com", null, undefined]) expect(isStudentEmail(e)).toBe(false);
    expect(studentPasswordProblem("abc12")).toMatch(/at least 6/);
    expect(studentPasswordProblem("tiger7")).toBeNull();
  });

  it("is found by admission number at this school only, whatever the case", async () => {
    expect(await studentByAdmission(fake, "s1", "em/2026/014")).toBeNull(); // no login yet
    t.tables.students![0]!.login_id = "auth-1";
    expect(await studentByAdmission(fake, "s1", " em/2026/014 ")).toEqual({ studentId: "st1", email: studentEmail("st1") });
    expect(await studentByAdmission(fake, "s2", "EM/2026/014")).toBeNull();
    t.tables.students![0]!.status = "withdrawn";
    expect(await studentByAdmission(fake, "s1", "EM/2026/014")).toBeNull();
  });

  it("signs in by card only in a card sign-in class, and only with a student's own active card", async () => {
    t.tables.cards = [
      { school_id: "s1", uid: "04A1B2C3D4E5F6", holder_type: "student", holder_id: "st1", status: "active" },
      { school_id: "s1", uid: "04FFFFFFFFFFFF", holder_type: "staff", holder_id: "x", status: "active" },
      { school_id: "s1", uid: "04EEEEEEEEEEEE", holder_type: "student", holder_id: "st1", status: "blocked" },
    ];
    expect(await studentByCard(fake, "s1", "04:a1:b2:c3:d4:e5:f6")).toMatchObject({ ok: false, status: 403 });
    t.tables.classes![0]!.card_sign_in = true;
    expect(await studentByCard(fake, "s1", "04:a1:b2:c3:d4:e5:f6")).toEqual({ ok: true, studentId: "st1", loginId: null });
    expect(await studentByCard(fake, "s1", "04FFFFFFFFFFFF")).toMatchObject({ ok: false, status: 404 });
    expect(await studentByCard(fake, "s1", "04EEEEEEEEEEEE")).toMatchObject({ ok: false, status: 404 });
    expect(await studentByCard(fake, "s2", "04A1B2C3D4E5F6")).toMatchObject({ ok: false, status: 404 }); // another school's laptop
    expect(await studentByCard(fake, "s1", "not a card")).toMatchObject({ ok: false, status: 400 });
  });

  it("uses a laptop that does nothing else", () => {
    expect(deviceSchema.safeParse({ name: "ICT laptop", student_login: true }).success).toBe(true);
    expect(deviceSchema.safeParse({ name: "ICT laptop", student_login: true, shared_room: true }).success).toBe(false);
    expect(deviceSchema.safeParse({ name: "ICT laptop", student_login: true, class_id: "8f1c2f4e-0000-4000-8000-000000000001" }).success).toBe(false);
  });
});
