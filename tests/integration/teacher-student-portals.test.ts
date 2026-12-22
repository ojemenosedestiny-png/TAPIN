/**
 * Step 8 part B, the teacher and student portals' assignments, against the real database and storage: two throwaway
 * schools and their files, deleted after. Nothing is sent to anyone.
 *
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/teacher-student-portals.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;
const tag = `teach-test-${Date.now()}`;
const pw = `T3st-${randomUUID()}`;

let db: SupabaseClient;
let as: typeof import("@/lib/assignments-server");
let ts: typeof import("@/lib/teach-server");
let al: typeof import("@/lib/assignments");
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
const user = (key: string, role: string, school: string) => ({ id: ids[key]!, role, schoolId: school }) as unknown as import("@/lib/auth/session").SchoolUser;
const titles = async (key: string) => ((await clients[key]!.from("assignments").select("title")).data ?? []).map((a) => a.title as string).sort();
const due = () => new Date(Date.now() + 2 * 86_400_000);

describe.skipIf(!enabled)("the teacher and student portals", () => {
  beforeAll(async () => {
    as = await import("@/lib/assignments-server");
    ts = await import("@/lib/teach-server");
    al = await import("@/lib/assignments");
    db = createClient(url!, service!, { auth: { persistSession: false } });
    ids.A = await ins("schools", { name: `${tag} School A`, plan: "standard", timezone: "Africa/Lagos" });
    ids.B = await ins("schools", { name: `${tag} School B`, plan: "standard", timezone: "Africa/Lagos" });
    await login("adminA", { role: "school_admin", school_id: ids.A });
    await login("teacher1", { role: "teacher", school_id: ids.A });
    await login("subject", { role: "teacher", school_id: ids.A });
    await login("adminB", { role: "school_admin", school_id: ids.B });
    ids.c1 = await ins("classes", { school_id: ids.A, name: "JSS1", class_teacher_id: ids.teacher1 });
    ids.c2 = await ins("classes", { school_id: ids.A, name: "JSS2" });
    ids.cB = await ins("classes", { school_id: ids.B, name: "JSS1" });
    ids.maths = await ins("subjects", { school_id: ids.A, name: "Maths" });
    ids.eng = await ins("subjects", { school_id: ids.A, name: "English" });
    ids.mathsB = await ins("subjects", { school_id: ids.B, name: "Maths" });
    ids.staff = await ins("staff", { school_id: ids.A, name: "Subject Teacher" });
    await db.from("users").update({ staff_id: ids.staff }).eq("id", ids.subject);
    await ins("teacher_assignments", { school_id: ids.A, staff_id: ids.staff, class_id: ids.c2, subject_id: ids.maths });
    ids.ada = await ins("students", { school_id: ids.A, admission_no: "1", first_name: "Ada", last_name: "Test", class_id: ids.c1 });
    ids.bola = await ins("students", { school_id: ids.A, admission_no: "2", first_name: "Bola", last_name: "Test", class_id: ids.c2 });
    ids.zed = await ins("students", { school_id: ids.B, admission_no: "1", first_name: "Zed", last_name: "Test", class_id: ids.cB });
  }, 120_000);

  afterAll(async () => {
    if (!db) return;
    for (const school of [ids.A, ids.B]) {
      if (!school) continue;
      const { data } = await db.from("assignment_files").select("path").eq("school_id", school);
      const paths = (data ?? []).map((f) => f.path as string);
      if (paths.length) await db.storage.from("assignments").remove(paths);
      await db.from("schools").delete().eq("id", school);
    }
    for (const id of logins) await db.auth.admin.deleteUser(id);
  });

  it("who teaches what: class teachers, subject teachers and admins, and nobody across schools", async () => {
    const t1 = await ts.teachRights(db, user("teacher1", "teacher", ids.A));
    const sub = await ts.teachRights(db, user("subject", "teacher", ids.A));
    expect(al.canTeach(t1, ids.c1!, ids.eng!) && !al.canTeach(t1, ids.c2!, ids.maths!)).toBe(true);
    expect(al.canTeach(sub, ids.c2!, ids.maths!) && !al.canTeach(sub, ids.c2!, ids.eng!) && !al.canTeach(sub, ids.c1!, ids.maths!)).toBe(true);
    expect((await ts.myClasses(db, ids.A!, sub)).map((c) => c.name)).toEqual(["JSS2"]);
    expect((await ts.myClasses(db, ids.A!, await ts.teachRights(db, user("adminA", "school_admin", ids.A)))).map((c) => c.name)).toEqual(["JSS1", "JSS2"]);
  });

  it("assignments: set, handed in with a file, marked; each teacher reads only their own; walls hold", async () => {
    ids.a1 = (await as.createAssignment(db, { schoolId: ids.A!, userId: ids.teacher1!, staffId: null, classId: ids.c1!, subjectId: ids.eng!, title: "JSS1 essay", instructions: "Write a page", dueAt: due(), maxMark: 20, files: [] }))!;
    ids.a2 = (await as.createAssignment(db, { schoolId: ids.A!, userId: ids.subject!, staffId: ids.staff!, classId: ids.c2!, subjectId: ids.maths!, title: "JSS2 maths", instructions: null, dueAt: due(), maxMark: null, files: [] }))!;
    ids.aB = (await as.createAssignment(db, { schoolId: ids.B!, userId: ids.adminB!, staffId: null, classId: ids.cB!, subjectId: ids.mathsB!, title: "B work", instructions: null, dueAt: due(), maxMark: 10, files: [] }))!;
    expect(ids.a1 && ids.a2 && ids.aB).toBeTruthy();
    expect(await as.createAssignment(db, { schoolId: ids.A!, userId: ids.adminA!, staffId: null, classId: ids.cB!, subjectId: ids.maths!, title: "Sneaky", instructions: null, dueAt: due(), maxMark: null, files: [] })).toBeNull();

    // Ada (JSS1) sees her class's work only; Zed in school B sees B's only.
    const ada = { id: ids.ada!, schoolId: ids.A!, classId: ids.c1! };
    expect((await as.childAssignments(db, ada)).map((a) => a.title)).toEqual(["JSS1 essay"]);
    expect((await as.childAssignments(db, { id: ids.zed!, schoolId: ids.B!, classId: ids.cB! })).map((a) => a.title)).toEqual(["B work"]);
    expect(await as.handIn(db, ada, { assignmentId: ids.a2!, body: "Not my class", files: [] })).toBe("not_found");
    expect(await as.handIn(db, ada, { assignmentId: ids.a1!, body: null, files: [] })).toBe("empty");

    // A real file through the private bucket, inside Ada's own folder.
    const prefix = al.studentFilePrefix(ids.A!, ids.ada!);
    const up = await as.startFileUpload(db, prefix, "essay.pdf", 9);
    expect(up.ok).toBe(true);
    if (!up.ok) return;
    const { error: upErr } = await db.storage.from("assignments").uploadToSignedUrl(up.path, up.token, new Blob(["%PDF-1.4\n"], { type: "application/pdf" }), { contentType: "application/pdf" });
    expect(upErr).toBeNull();
    expect(await as.handIn(db, ada, { assignmentId: ids.a1!, body: "My essay", files: [{ path: up.path, name: "essay.pdf" }] })).toBe("ok");
    expect(await as.handIn(db, { id: ids.bola!, schoolId: ids.A!, classId: ids.c2! }, { assignmentId: ids.a2!, body: "Bola's maths", files: [] })).toBe("ok");

    const [mine] = await as.childAssignments(db, ada, { id: ids.a1!, withFiles: true });
    expect(mine!.state).toBe("handed_in");
    expect(mine!.submission!.files).toHaveLength(1);
    const links = await as.fileLinks(db, ids.A!, [up.path]);
    expect(links.get(up.path)).toMatch(/^https:\/\//);
    expect((await as.fileLinks(db, ids.B!, [up.path])).size).toBe(0);

    // Who reads, as the signed-in staff themselves.
    expect(await titles("adminA")).toEqual(["JSS1 essay", "JSS2 maths"]);
    expect(await titles("teacher1")).toEqual(["JSS1 essay"]);
    expect(await titles("subject")).toEqual(["JSS2 maths"]);
    expect(await titles("adminB")).toEqual(["B work"]);
    expect((await clients.subject!.from("assignment_submissions").select("body")).data?.map((s) => s.body)).toEqual(["Bola's maths"]);
    expect((await clients.subject!.from("assignment_files").select("id")).data).toEqual([]);
    expect((await clients.teacher1!.from("assignment_files").select("id")).data).toHaveLength(1);
    expect((await clients.adminB!.from("assignment_submissions").select("id")).data).toEqual([]);
    const { error: direct } = await clients.teacher1!.from("assignments").insert({ school_id: ids.A, class_id: ids.c1, subject_id: ids.eng, title: "Direct", due_at: due().toISOString() });
    expect(direct).not.toBeNull();
    const { data: changed } = await clients.teacher1!.from("assignment_submissions").update({ mark: 20, marked_at: new Date().toISOString() }).eq("assignment_id", ids.a1).select("id");
    expect(changed ?? []).toEqual([]);

    // Marking, through the server.
    const roster = await as.assignmentRoster(db, (await as.assignmentById(db, ids.A!, ids.a1!))!, ids.A!);
    const sub = roster.roster.find((r) => r.studentId === ids.ada)!.submission!;
    expect(await as.markSubmission(db, { schoolId: ids.B!, assignmentId: ids.a1!, submissionId: sub.id, userId: ids.adminB!, mark: 1, feedback: null })).toBe(false);
    expect(await as.markSubmission(db, { schoolId: ids.A!, assignmentId: ids.a1!, submissionId: sub.id, userId: ids.teacher1!, mark: 17, feedback: "Good work" })).toBe(true);
    const [marked] = await as.childAssignments(db, ada, { id: ids.a1! });
    expect(marked!.state).toBe("marked");
    expect(marked!.submission!.mark).toBe(17);
    expect(await as.handIn(db, ada, { assignmentId: ids.a1!, body: "Changed", files: [] })).toBe("marked");

    // The class report counts it.
    const report = await ts.classReportData(db, ids.A!, ids.c1!, null, { from: "2020-01-01", to: "2099-12-31" });
    expect(report.rows[0]).toMatchObject({ name: "Ada Test", handedIn: 1, set: 1, markAverage: 85 });
  });

  it("module off hides everything, for staff, students and parents", async () => {
    await db.from("schools").update({ plan: "basic" }).eq("id", ids.A);
    try {
      expect(await titles("adminA")).toEqual([]);
      expect(await titles("teacher1")).toEqual([]);
      expect(await as.childAssignments(db, { id: ids.ada!, schoolId: ids.A!, classId: ids.c1! })).toEqual([]);
      expect(await titles("adminB")).toEqual(["B work"]);
    } finally {
      await db.from("schools").update({ plan: "standard" }).eq("id", ids.A);
    }
  });

  it("a student login sees only their own, and only with the student portal", async () => {
    const email = `${ids.ada}@students.tapinsafe.app`;
    const { data: u, error } = await db.auth.admin.createUser({ email, password: pw, email_confirm: true });
    if (error) throw new Error(error.message);
    logins.push(u.user!.id);
    await db.from("students").update({ login_id: u.user!.id }).eq("id", ids.ada);
    const s = await ts.portalStudent(db, u.user!.id);
    expect(s).toMatchObject({ id: ids.ada, schoolId: ids.A, classId: ids.c1 });
    const c = createClient(url!, anonKey!, { auth: { persistSession: false } });
    await c.auth.signInWithPassword({ email, password: pw });
    expect((await c.from("assignments").select("id")).data ?? []).toEqual([]);
    expect((await c.from("assignment_submissions").select("id")).data ?? []).toEqual([]);
    await db.from("schools").update({ plan: "basic" }).eq("id", ids.A);
    try {
      expect(await ts.portalStudent(db, u.user!.id)).toBeNull();
    } finally {
      await db.from("schools").update({ plan: "standard" }).eq("id", ids.A);
    }
  });
});
