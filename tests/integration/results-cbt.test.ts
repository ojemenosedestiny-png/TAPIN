/**
 * Step 8 part C, results and computer-based tests, against the real database: two throwaway schools, deleted after.
 * Nothing is sent to anyone.
 *
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/results-cbt.test.ts
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;
const tag = `results-test-${Date.now()}`;
const pw = `T3st-${randomUUID()}`;
const today = new Date().toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

let db: SupabaseClient;
let rs: typeof import("@/lib/results-server");
let cs: typeof import("@/lib/cbt-server");
let ts: typeof import("@/lib/teach-server");
const ids: Record<string, string> = {};
const logins: string[] = [];
const clients: Record<string, SupabaseClient> = {};
let term: import("@/lib/results-server").TermRow;

async function ins(table: string, row: Record<string, unknown>) {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}
async function signIn(key: string, email: string) {
  const c = createClient(url!, anonKey!, { auth: { persistSession: false } });
  const { error } = await c.auth.signInWithPassword({ email, password: pw });
  if (error) throw new Error(error.message);
  clients[key] = c;
}
async function login(key: string, row: Record<string, unknown>) {
  const email = `${tag}-${key}@example.com`;
  const { data: u, error: e0 } = await db.auth.admin.createUser({ email, password: pw, email_confirm: true });
  if (e0) throw new Error(e0.message);
  logins.push(u.user!.id);
  const { error: e1 } = await db.from("users").insert({ id: u.user!.id, email, name: key, ...row });
  if (e1) throw new Error(e1.message);
  ids[key] = u.user!.id;
  await signIn(key, email);
}
const rows = async (key: string, table: string, col = "id") => ((await clients[key]!.from(table).select(col)).data ?? []) as unknown as Record<string, unknown>[];
const count = async (key: string, table: string) => (await rows(key, table)).length;

describe.skipIf(!enabled)("results and computer-based tests", () => {
  beforeAll(async () => {
    rs = await import("@/lib/results-server");
    cs = await import("@/lib/cbt-server");
    ts = await import("@/lib/teach-server");
    db = createClient(url!, service!, { auth: { persistSession: false } });
    ids.A = await ins("schools", { name: `${tag} School A`, plan: "premium", timezone: "Africa/Lagos" });
    ids.B = await ins("schools", { name: `${tag} School B`, plan: "premium", timezone: "Africa/Lagos" });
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
    await ins("teacher_assignments", { school_id: ids.A, staff_id: ids.staff, class_id: ids.c1, subject_id: ids.maths });
    ids.ada = await ins("students", { school_id: ids.A, admission_no: "1", first_name: "Ada", last_name: "Test", class_id: ids.c1 });
    ids.bola = await ins("students", { school_id: ids.A, admission_no: "2", first_name: "Bola", last_name: "Test", class_id: ids.c1 });
    ids.zed = await ins("students", { school_id: ids.B, admission_no: "1", first_name: "Zed", last_name: "Test", class_id: ids.cB });
    ids.term = await ins("academic_terms", { school_id: ids.A, name: "First term", starts_on: addDays(today, -30), ends_on: addDays(today, 60) });
    ids.termB = await ins("academic_terms", { school_id: ids.B, name: "First term", starts_on: addDays(today, -30), ends_on: addDays(today, 60) });
    term = { id: ids.term, name: "First term", starts_on: addDays(today, -30), ends_on: addDays(today, 60) };

    // Ada's mum: a phone login linked to Ada only.
    ids.g = await ins("guardians", { school_id: ids.A, name: "Mum Test", phone: "+2348000000201" });
    await db.from("student_guardians").insert({ school_id: ids.A, student_id: ids.ada, guardian_id: ids.g });
    const { data: p, error: pe } = await db.auth.admin.createUser({ email: `${tag}-mum@example.com`, phone: "2348000000201", password: pw, email_confirm: true, phone_confirm: true });
    if (pe) throw new Error(pe.message);
    logins.push(p.user!.id);
    await signIn("mum", `${tag}-mum@example.com`);

    // Ada's own student login.
    const { data: s, error: se } = await db.auth.admin.createUser({ email: `${ids.ada}@students.tapinsafe.app`, password: pw, email_confirm: true });
    if (se) throw new Error(se.message);
    logins.push(s.user!.id);
    ids.adaLogin = s.user!.id;
    await db.from("students").update({ login_id: s.user!.id }).eq("id", ids.ada);
    await signIn("ada", `${ids.ada}@students.tapinsafe.app`);
  }, 120_000);

  afterAll(async () => {
    if (!db) return;
    for (const id of [ids.A, ids.B]) if (id) await db.from("schools").delete().eq("id", id);
    for (const id of logins) await db.auth.admin.deleteUser(id);
  });

  it("score sheets: each teacher their own; walls between schools; no writes from the browser", async () => {
    const maths = (await rs.ensureSheet(db, { schoolId: ids.A!, termId: ids.term!, classId: ids.c1!, subjectId: ids.maths!, staffId: ids.staff! }))!;
    const eng = (await rs.ensureSheet(db, { schoolId: ids.A!, termId: ids.term!, classId: ids.c1!, subjectId: ids.eng!, staffId: null }))!;
    expect(maths && eng).toBeTruthy();
    // A sheet can't be made for another school's class.
    expect(await rs.ensureSheet(db, { schoolId: ids.A!, termId: ids.term!, classId: ids.cB!, subjectId: ids.maths!, staffId: null })).toBeNull();
    const both = new Set([ids.ada!, ids.bola!]);
    expect(await rs.saveScores(db, maths, ids.subject!, [{ studentId: ids.ada!, scores: { ca1: 18, ca2: 15, exam: 50 } }, { studentId: ids.bola!, scores: { ca1: 10, ca2: 10, exam: 30 } }], both)).toMatchObject({ ok: true });
    expect(await rs.saveScores(db, eng, ids.teacher1!, [{ studentId: ids.ada!, scores: { ca1: 15, ca2: 15, exam: 40 } }, { studentId: ids.bola!, scores: { ca1: 20, ca2: 20, exam: 60 } }], both)).toMatchObject({ ok: true });
    expect((await rs.saveScores(db, maths, ids.subject!, [{ studentId: ids.ada!, scores: { ca1: 21 } }], both)).ok).toBe(false);
    expect((await rs.saveScores(db, maths, ids.subject!, [{ studentId: ids.zed!, scores: { ca1: 5 } }], new Set([ids.zed!]))).ok).toBe(false);

    expect(await count("adminA", "result_sheets")).toBe(2);
    expect(await count("teacher1", "result_sheets")).toBe(2); // class teacher: every subject of JSS1
    expect(await count("subject", "result_sheets")).toBe(1); // subject teacher: Maths only
    expect(await count("subject", "result_scores")).toBe(2);
    expect(await count("adminB", "result_sheets")).toBe(0);
    expect(await count("adminB", "result_scores")).toBe(0);
    await clients.teacher1!.from("result_scores").update({ scores: { ca1: 20 } }).eq("sheet_id", eng.id);
    const after = await db.from("result_scores").select("total").eq("sheet_id", eng.id).eq("student_id", ids.ada!).single();
    expect(Number(after.data?.total)).toBe(70);
    // Nobody outside staff reads unpublished results.
    expect(await count("mum", "result_scores")).toBe(0);
    expect(await count("ada", "result_scores")).toBe(0);
    expect(await count("mum", "result_reports")).toBe(0);
  });

  it("publishing: only when every sheet is submitted; then the family sees their own child's card only", async () => {
    const maths = (await rs.getSheet(db, ids.A!, ids.term!, ids.c1!, ids.maths!))!;
    const eng = (await rs.getSheet(db, ids.A!, ids.term!, ids.c1!, ids.eng!))!;
    expect((await rs.publishClass(db, { schoolId: ids.A!, term, classId: ids.c1!, userId: ids.adminA!, today })).ok).toBe(false);
    expect(await rs.setSheetStatus(db, maths, "submitted", ids.subject!)).toEqual({ ok: true });
    expect(await rs.setSheetStatus(db, eng, "submitted", ids.teacher1!)).toEqual({ ok: true });
    // Submitted sheets are locked.
    expect((await rs.saveScores(db, { ...maths, status: "submitted" }, ids.subject!, [{ studentId: ids.ada!, scores: { ca1: 1 } }], new Set([ids.ada!]))).ok).toBe(false);
    expect(await rs.saveReports(db, { schoolId: ids.A!, termId: ids.term!, classId: ids.c1!, userId: ids.teacher1!, rows: [{ studentId: ids.ada!, teacher_comment: "A good term." }], allowed: new Set([ids.ada!, ids.bola!]) })).toEqual({ ok: true });
    expect(await rs.publishClass(db, { schoolId: ids.A!, term, classId: ids.c1!, userId: ids.adminA!, today })).toEqual({ ok: true, cards: 2 });

    // Published: locked even if a sheet is sent back.
    expect((await rs.setSheetStatus(db, maths, "draft", ids.adminA!)).ok).toBe(false);
    expect((await rs.saveReports(db, { schoolId: ids.A!, termId: ids.term!, classId: ids.c1!, userId: ids.teacher1!, rows: [{ studentId: ids.ada!, teacher_comment: "Changed" }], allowed: new Set([ids.ada!]) })).ok).toBe(false);

    // Mum and Ada see Ada's card and scores; never Bola's.
    expect((await rows("mum", "result_reports", "student_id")).map((r) => r.student_id)).toEqual([ids.ada]);
    expect(await count("mum", "result_scores")).toBe(2);
    expect((await rows("ada", "result_reports", "student_id")).map((r) => r.student_id)).toEqual([ids.ada]);
    expect(await count("ada", "result_scores")).toBe(2);
    const card = await rs.childCards(db, { id: ids.ada!, schoolId: ids.A! }, { today });
    expect(card?.held).toBe(false);
    expect(card?.view).toMatchObject({ name: "Ada Test", teacherComment: "A good term.", published: true });
    expect(card?.view?.card).toMatchObject({ totalScore: 153, average: 76.5, position: 1, classSize: 2 });
    expect(await rs.childCards(db, { id: ids.zed!, schoolId: ids.B! }, { today })).toMatchObject({ view: null, terms: [] });

    // Results held back for unpaid fees: the card and the rows disappear for the family.
    await db.from("result_settings").upsert({ school_id: ids.A, hold_for_fees: true });
    const fterm = await ins("fee_terms", { school_id: ids.A, name: "First term", due_on: addDays(today, 10) });
    const bill = await ins("fee_bills", { school_id: ids.A, term_id: fterm, student_id: ids.ada, class_id: ids.c1, code: "fedcba9876543210", total_kobo: 0, paid_kobo: 0 });
    await db.from("fee_bill_lines").insert({ bill_id: bill, school_id: ids.A, kind: "tuition", label: "Tuition", amount_kobo: 5_000_000 });
    try {
      expect(await rs.childCards(db, { id: ids.ada!, schoolId: ids.A! }, { today })).toMatchObject({ held: true, view: null });
      expect(await count("mum", "result_reports")).toBe(0);
      expect(await count("ada", "result_scores")).toBe(0);
      expect(await count("adminA", "result_reports")).toBe(2);
    } finally {
      await db.from("result_settings").update({ hold_for_fees: false }).eq("school_id", ids.A);
    }

    // Unpublished: gone for the family again.
    expect(await rs.unpublishClass(db, ids.A!, ids.term!, ids.c1!)).toBe(true);
    expect(await count("mum", "result_reports")).toBe(0);
    expect((await rs.childCards(db, { id: ids.ada!, schoolId: ids.A! }, { today }))?.view).toBeNull();
  });

  it("CBT: set, sat once, marked by the database; answers never sent before; walls hold", async () => {
    const rights = await ts.teachRights(db, { id: ids.subject!, role: "teacher", schoolId: ids.A! } as never);
    const v = { class_id: ids.c1!, subject_id: ids.maths!, title: "Maths CA", instructions: null, minutes: 30, question_count: null, show_answers: true, counts_toward: "ca2" };
    ids.test = (await cs.createTest(db, { schoolId: ids.A!, userId: ids.subject!, staffId: rights.staffId, v, opensAt: new Date(Date.now() - 60_000), closesAt: new Date(Date.now() + 3_600_000), termId: ids.term! }))!;
    ids.testB = (await cs.createTest(db, { schoolId: ids.B!, userId: ids.adminB!, staffId: null, v: { ...v, class_id: ids.cB!, subject_id: ids.mathsB!, counts_toward: null }, opensAt: new Date(Date.now() - 60_000), closesAt: new Date(Date.now() + 3_600_000), termId: null }))!;
    expect(ids.test && ids.testB).toBeTruthy();
    // Not across schools.
    expect(await cs.createTest(db, { schoolId: ids.A!, userId: ids.adminA!, staffId: null, v: { ...v, class_id: ids.cB! }, opensAt: new Date(), closesAt: new Date(Date.now() + 3_600_000), termId: null })).toBeNull();
    const t = (await cs.testById(db, ids.A!, ids.test!))!;
    expect(await cs.addQuestions(db, t, [
      { kind: "mc", body: "2 + 2?", options: ["3", "4", "5"], answer: 1 },
      { kind: "tf", body: "The sun is a star.", options: ["True", "False"], answer: 0 },
    ])).toEqual({ ok: true, added: 2 });
    expect(await cs.setTestStatus(db, t, "published")).toBe(true);

    // Who reads the test: its teacher, the admin; not school B; never the student or parent directly.
    expect(await count("subject", "cbt_tests")).toBe(1);
    expect(await count("adminA", "cbt_questions")).toBe(2);
    expect(await count("adminB", "cbt_tests")).toBe(1);
    expect(await count("adminB", "cbt_questions")).toBe(0);
    expect(await count("ada", "cbt_questions")).toBe(0);
    expect(await count("mum", "cbt_tests")).toBe(0);

    const ada = (await cs.cbtStudent(db, ids.adaLogin!))!;
    expect(ada).toMatchObject({ id: ids.ada, classId: ids.c1 });
    expect((await cs.studentTests(db, ada)).map((x) => [x.title, x.state])).toEqual([["Maths CA", "open"]]);
    expect(await cs.startSitting(db, ada, ids.testB!)).toBe("not_found");
    expect(await cs.startSitting(db, ada, ids.test!)).toBe("started");
    const view = await cs.sittingView(db, ada, ids.test!);
    expect(view?.mode).toBe("take");
    if (view?.mode !== "take") return;
    expect(JSON.stringify(view.questions)).not.toContain("\"answer\"");
    // Answer every question right, by the option text shown.
    for (const q of view.questions) {
      const right = q.body === "2 + 2?" ? q.options.indexOf("4") : q.options.indexOf("True");
      expect(await cs.saveAnswer(db, ada, view.sittingId, q.id, right)).toBe("saved");
    }
    expect(await cs.saveAnswer(db, ada, view.sittingId, randomUUID(), 0)).toBe("not_in_test");
    expect(await cs.finishSitting(db, ada, view.sittingId)).toBe("marked");
    expect(await cs.startSitting(db, ada, ids.test!)).toBe("done");
    const done = await cs.sittingView(db, ada, ids.test!);
    expect(done).toMatchObject({ mode: "done", score: 2, total: 2, review: null, reviewLater: true });

    // Bola runs out of time: an answer after the deadline marks the test instead.
    const bolaLogin = await db.auth.admin.createUser({ email: `${ids.bola}@students.tapinsafe.app`, password: pw, email_confirm: true });
    logins.push(bolaLogin.data.user!.id);
    await db.from("students").update({ login_id: bolaLogin.data.user!.id }).eq("id", ids.bola);
    const bola = (await cs.cbtStudent(db, bolaLogin.data.user!.id))!;
    expect(await cs.startSitting(db, bola, ids.test!)).toBe("started");
    const bv = await cs.sittingView(db, bola, ids.test!);
    if (bv?.mode !== "take") throw new Error("expected take");
    const late = new Date(new Date(bv.deadline).getTime() + 60_000);
    expect(await cs.saveAnswer(db, bola, bv.sittingId, bv.questions[0]!.id, 0, late)).toBe("time_up");
    expect((await cs.sittingView(db, bola, ids.test!))?.mode).toBe("done");

    // The teacher's view, and the scores into CA 2 (scaled to 20).
    const res = await cs.testResults(db, t);
    expect(res.roster.filter((r) => r.sitting?.submitted_at).length).toBe(2);
    expect(await count("subject", "cbt_sittings")).toBe(2);
    expect(await count("adminB", "cbt_sittings")).toBe(0);
    expect(await count("ada", "cbt_sittings")).toBe(0);
    // JSS1 is unpublished now; the Maths sheet is sent back to draft first.
    const maths = (await rs.getSheet(db, ids.A!, ids.term!, ids.c1!, ids.maths!))!;
    expect(await rs.setSheetStatus(db, maths, "draft", ids.adminA!)).toEqual({ ok: true });
    expect(await cs.copyToScores(db, t, { userId: ids.subject!, staffId: rights.staffId })).toMatchObject({ ok: true, copied: 2 });
    const { data: s } = await db.from("result_scores").select("scores").eq("sheet_id", maths.id).eq("student_id", ids.ada!).single();
    expect((s?.scores as Record<string, number>).ca2).toBe(20);

    // A re-sit is a fresh sitting; the old one is kept.
    const adaSit = res.roster.find((r) => r.id === ids.ada)!.sitting!;
    expect(await cs.allowResit(db, t, adaSit.id, ids.adminA!)).toBe(true);
    expect(await cs.startSitting(db, ada, ids.test!)).toBe("started");
    const { data: all } = await db.from("cbt_sittings").select("id, voided_at").eq("student_id", ids.ada!);
    expect(all?.length).toBe(2);
    // Questions are locked once anyone has started.
    expect((await cs.addQuestions(db, t, [{ kind: "tf", body: "Late question", options: ["True", "False"], answer: 0 }])).ok).toBe(false);
  });

  it("module off hides everything, for staff, students and parents", async () => {
    await db.from("schools").update({ plan: "standard" }).eq("id", ids.A);
    try {
      expect(await count("adminA", "result_sheets")).toBe(0);
      expect(await count("teacher1", "result_scores")).toBe(0);
      expect(await count("adminA", "cbt_tests")).toBe(0);
      expect(await count("subject", "cbt_sittings")).toBe(0);
      expect(await cs.cbtStudent(db, ids.adaLogin!)).toBeNull();
      expect(await rs.childCards(db, { id: ids.ada!, schoolId: ids.A! }, { today })).toBeNull();
      expect(await count("adminB", "cbt_tests")).toBe(1);
    } finally {
      await db.from("schools").update({ plan: "premium" }).eq("id", ids.A);
    }
    // Switched off by the school's own module setting too.
    await db.from("school_modules").insert({ school_id: ids.A, module: "results_cbt", enabled: false });
    try {
      expect(await count("adminA", "result_sheets")).toBe(0);
      expect(await rs.resultsOn(db, ids.A!)).toBe(false);
    } finally {
      await db.from("school_modules").delete().eq("school_id", ids.A).eq("module", "results_cbt");
    }
    expect(await count("adminA", "result_sheets")).toBe(2);
  });
});
