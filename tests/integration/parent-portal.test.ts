/**
 * Step 8 part A, the parent portal's announcements, messages and fees, against the real database: two throwaway
 * schools, deleted after. Nothing is sent to anyone.
 *
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/parent-portal.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;
const tag = `portal-test-${Date.now()}`;
const pw = `T3st-${randomUUID()}`;

let db: SupabaseClient;
let pp: typeof import("@/lib/parent-portal-server");
let ms: typeof import("@/lib/messages-server");
const ids: Record<string, string> = {};
const logins: string[] = [];
const clients: Record<string, SupabaseClient> = {};

async function ins(table: string, row: Record<string, unknown>) {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}
async function login(key: string, row: Record<string, unknown>) {
  const email = `${tag}-${key}@example.com`;
  const { data: u, error: e0 } = await db.auth.admin.createUser({ email, password: pw, email_confirm: true });
  if (e0) throw new Error(e0.message);
  logins.push(u.user!.id);
  const { error: e1 } = await db.from("users").insert({ id: u.user!.id, email, name: key, ...row });
  if (e1) throw new Error(e1.message);
  const c = createClient(url!, anonKey!, { auth: { persistSession: false } });
  const { error } = await c.auth.signInWithPassword({ email, password: pw });
  if (error) throw new Error(error.message);
  clients[key] = c;
  ids[key] = u.user!.id;
}
const me = (key: string, role: string, school: string) => ({ id: ids[key]!, role, schoolId: school });

describe.skipIf(!enabled)("the parent portal", () => {
  beforeAll(async () => {
    pp = await import("@/lib/parent-portal-server");
    ms = await import("@/lib/messages-server");
    db = createClient(url!, service!, { auth: { persistSession: false } });
    ids.A = await ins("schools", { name: `${tag} School A`, plan: "standard", timezone: "Africa/Lagos" });
    ids.B = await ins("schools", { name: `${tag} School B`, plan: "standard", timezone: "Africa/Lagos" });
    await login("adminA", { role: "school_admin", school_id: ids.A });
    await login("teacher1", { role: "teacher", school_id: ids.A });
    await login("teacher2", { role: "teacher", school_id: ids.A });
    await login("adminB", { role: "school_admin", school_id: ids.B });
    ids.c1 = await ins("classes", { school_id: ids.A, name: "JSS1", class_teacher_id: ids.teacher1 });
    ids.c2 = await ins("classes", { school_id: ids.A, name: "JSS2", class_teacher_id: ids.teacher2 });
    ids.cB = await ins("classes", { school_id: ids.B, name: "JSS1" });
    ids.ada = await ins("students", { school_id: ids.A, admission_no: "1", first_name: "Ada", last_name: "Test", class_id: ids.c1 });
    ids.bola = await ins("students", { school_id: ids.A, admission_no: "2", first_name: "Bola", last_name: "Test", class_id: ids.c2 });
    ids.zed = await ins("students", { school_id: ids.B, admission_no: "1", first_name: "Zed", last_name: "Test", class_id: ids.cB });
    ids.g = await ins("guardians", { school_id: ids.A, name: "Mum Test", phone: "+2348000000101" });
    ids.gB = await ins("guardians", { school_id: ids.B, name: "Dad Test", phone: "+2348000000102" });
    await db.from("student_guardians").insert([{ school_id: ids.A, student_id: ids.ada, guardian_id: ids.g }, { school_id: ids.A, student_id: ids.bola, guardian_id: ids.g }, { school_id: ids.B, student_id: ids.zed, guardian_id: ids.gB }]);
  }, 120_000);

  afterAll(async () => {
    if (!db) return;
    for (const id of [ids.A, ids.B]) if (id) await db.from("schools").delete().eq("id", id);
    for (const id of logins) await db.auth.admin.deleteUser(id);
  });

  it("announcements: an admin posts; parents see their school's and their own class's; walls hold", async () => {
    expect(await ms.postAnnouncement(db, me("adminA", "school_admin", ids.A), { title: "Mid-term", body: "Closes Friday", audience: "school", classId: null })).toBeTruthy();
    expect(await ms.postAnnouncement(db, me("adminA", "school_admin", ids.A), { title: "JSS2 trip", body: "Zoo", audience: "class", classId: ids.c2 })).toBeTruthy();
    expect(await ms.postAnnouncement(db, me("adminA", "school_admin", ids.A), { title: "Sneaky", body: "Another school's class", audience: "class", classId: ids.cB })).toBeNull();
    expect(await ms.postAnnouncement(db, me("teacher1", "teacher", ids.A), { title: "Teacher", body: "Teachers can't post", audience: "school", classId: null })).toBeNull();
    expect(await ms.postAnnouncement(db, me("adminB", "school_admin", ids.B), { title: "B only", body: "Only for school B", audience: "school", classId: null })).toBeTruthy();
    const ada = await pp.announcementsFor(db, [{ school_id: ids.A, class_id: ids.c1 }]);
    expect(ada.map((a) => a.title)).toEqual(["Mid-term"]);
    const both = await pp.announcementsFor(db, [{ school_id: ids.A, class_id: ids.c1 }, { school_id: ids.A, class_id: ids.c2 }]);
    expect(both.map((a) => a.title).sort()).toEqual(["JSS2 trip", "Mid-term"]);
    const { data: seenA, error: errA } = await clients.adminA!.from("announcements").select("title");
    expect(errA).toBeNull();
    expect(seenA?.map((a) => a.title).sort()).toEqual(["JSS2 trip", "Mid-term"]);
    const { data: seenB } = await clients.adminB!.from("announcements").select("title");
    expect(seenB?.map((a) => a.title)).toEqual(["B only"]);
    const { error } = await clients.adminA!.from("announcements").insert({ school_id: ids.A, audience: "school", title: "Direct", body: "Straight from the browser" });
    expect(error).not.toBeNull();
  });

  it("messages: the right people read each thread, and nobody else", async () => {
    const kid = (s: string, c: string) => ({ student_id: s, school_id: ids.A, class_id: c, guardian_id: ids.g! });
    ids.tTeacher = (await pp.startThread(db, { kid: kid(ids.ada!, ids.c1!), recipient: "class_teacher", subject: "Homework", body: "Hello" }))!;
    ids.tOffice = (await pp.startThread(db, { kid: kid(ids.bola!, ids.c2!), recipient: "office", subject: "Fees", body: "Hello" }))!;
    expect(ids.tTeacher && ids.tOffice).toBeTruthy();
    // The server's view.
    expect((await ms.inbox(db, me("adminA", "school_admin", ids.A), "all")).length).toBe(2);
    expect((await ms.inbox(db, me("adminA", "school_admin", ids.A), "office")).map((t) => t.subject)).toEqual(["Fees"]);
    expect((await ms.inbox(db, me("teacher1", "teacher", ids.A))).map((t) => t.subject)).toEqual(["Homework"]);
    expect(await ms.inbox(db, me("teacher2", "teacher", ids.A))).toEqual([]);
    expect(await ms.staffThread(db, me("teacher2", "teacher", ids.A), ids.tTeacher!)).toBeNull();
    expect(await ms.staffThread(db, me("adminB", "school_admin", ids.B), ids.tTeacher!)).toBeNull();
    // The database's view (row-level security), signed in as each person.
    const seen = async (k: string) => ((await clients[k]!.from("parent_threads").select("subject")).data ?? []).map((t) => t.subject).sort();
    expect(await seen("adminA")).toEqual(["Fees", "Homework"]);
    expect(await seen("teacher1")).toEqual(["Homework"]);
    expect(await seen("teacher2")).toEqual([]);
    expect(await seen("adminB")).toEqual([]);
    // Replies and read marks.
    expect(await ms.unreadCount(db, me("teacher1", "teacher", ids.A))).toBe(1);
    expect(await ms.staffReply(db, me("teacher1", "teacher", ids.A), ids.tTeacher!, "Thanks, we'll go over it")).toBe(true);
    expect(await ms.staffReply(db, me("teacher2", "teacher", ids.A), ids.tTeacher!, "Not mine")).toBe(false);
    expect(await ms.unreadCount(db, me("teacher1", "teacher", ids.A))).toBe(0);
    const t = await pp.parentThread(db, ids.tTeacher!, [ids.g!]);
    expect(t?.messages.map((m) => m.sender)).toEqual(["parent", "staff"]);
    expect(t?.messages[1]?.staff_name).toBe("teacher1");
    expect(await pp.parentThread(db, ids.tTeacher!, [ids.gB!])).toBeNull();
    expect(await pp.parentReply(db, { threadId: ids.tTeacher!, guardianIds: [ids.gB!], body: "hijack" })).toBe(false);
    expect(await pp.parentReply(db, { threadId: ids.tTeacher!, guardianIds: [ids.g!], body: "Thank you" })).toBe(true);
    // A thread can't be made for another school's child, or by a parent who isn't linked.
    expect(await pp.startThread(db, { kid: { student_id: ids.zed!, school_id: ids.A, class_id: null, guardian_id: ids.g! }, recipient: "office", subject: "x", body: "y" })).toBeNull();
  });

  it("fees and receipts: only this family's", async () => {
    const term = await ins("fee_terms", { school_id: ids.A, name: "Second term", due_on: "2027-01-16" });
    const bill = await ins("fee_bills", { school_id: ids.A, term_id: term, student_id: ids.ada, class_id: ids.c1, code: "abcdef0123456789", total_kobo: 0, paid_kobo: 0 });
    await db.from("fee_bill_lines").insert({ bill_id: bill, school_id: ids.A, kind: "tuition", label: "Tuition", amount_kobo: 10_000_000 });
    const pay = await ins("fee_payments", { school_id: ids.A, bill_id: bill, student_id: ids.ada, method: "cash", reference: `cash-${tag}`, amount_kobo: 4_000_000, status: "paid", paid_at: new Date().toISOString() });
    const fees = await pp.childFees(db, ids.ada!, ids.A!);
    expect(fees?.[0]?.payments.map((p) => p.id)).toEqual([pay]);
    const kidRow = { student_id: ids.ada!, first_name: "Ada", last_name: "Test", class_name: "JSS1", timezone: "Africa/Lagos" };
    expect((await pp.receiptFor(db, pay, [kidRow]))?.amountKobo).toBe(4_000_000);
    expect(await pp.receiptFor(db, pay, [{ ...kidRow, student_id: ids.zed! }])).toBeNull();
  });

  it("module off: the inbox and announcements are empty and the database hides them", async () => {
    await db.from("schools").update({ plan: "basic" }).eq("id", ids.A);
    try {
      expect(await ms.inbox(db, me("adminA", "school_admin", ids.A), "all")).toEqual([]);
      expect(await ms.staffThread(db, me("adminA", "school_admin", ids.A), ids.tOffice!)).toBeNull();
      expect(((await clients.adminA!.from("parent_threads").select("id")).data ?? []).length).toBe(0);
      expect(((await clients.teacher1!.from("announcements").select("id")).data ?? []).length).toBe(0);
      expect(await pp.childFees(db, ids.ada!, ids.A!)).toBeNull();
    } finally {
      await db.from("schools").update({ plan: "standard" }).eq("id", ids.A);
    }
  });
});
