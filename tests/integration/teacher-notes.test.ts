/**
 * Teacher notes against a real Supabase project (throwaway school, cleaned up). The AI services are stand-ins, so no
 * keys are needed and nothing is sent: parent messages are only queued and the teacher isn't messaged.
 *   RUN_RLS_TESTS=1 npx vitest run tests/integration/teacher-notes.test.ts
 * With ANTHROPIC_API_KEY set, one extra test asks Claude for a real draft.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { NoteAi } from "@/lib/teacher-notes-server";
import type { Draft } from "@/lib/teacher-notes";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const service = process.env.SUPABASE_SERVICE_ROLE_KEY;
const enabled = process.env.RUN_RLS_TESTS === "1" && !!url && !!anonKey && !!service;

const rnd = () => String(Math.floor(Math.random() * 1e4)).padStart(4, "0");
const TEACHER = `+234700005${rnd()}`;
const PARENT = `+234700007${rnd()}`;
const ids: Record<string, string> = {};
let db: SupabaseClient;
let assistant: typeof import("@/lib/whatsapp-assistant-server");
let notes: typeof import("@/lib/teacher-notes-server");

/** Stand-in AI: the transcript is the media id; the draft is whatever the test queued next. */
const drafts: Draft[] = [];
const seen: { transcript: string; roster: string[] }[] = [];
const fakeAi: NoteAi = {
  transcribe: async (audio) => (audio.id === "BAD" ? null : `voice: ${audio.id}`),
  draft: async (input) => { seen.push({ transcript: input.transcript, roster: input.roster.map((r) => r.first) }); return drafts.shift() ?? null; },
};

async function ins(table: string, row: Record<string, unknown>) {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id as string;
}
const say = (text: string, audio?: { id: string; mime: string }) =>
  assistant.answer(db, TEACHER, text, new Date(), {}, { audio, notes: fakeAi });

describe.skipIf(!enabled)("teacher notes", () => {
  beforeAll(async () => {
    assistant = await import("@/lib/whatsapp-assistant-server");
    notes = await import("@/lib/teacher-notes-server");
    db = createClient(url!, service!, { auth: { persistSession: false } });
    ids.school = await ins("schools", { name: `notes-test-${Date.now()}` });
    await db.from("school_features").insert(["whatsapp_assistant", "teacher_notes"].map((feature) => ({ school_id: ids.school, feature, enabled: true })));
    ids.jss1 = await ins("classes", { school_id: ids.school, name: "JSS1" });
    ids.jss2 = await ins("classes", { school_id: ids.school, name: "JSS2" });
    ids.ada = await ins("students", { school_id: ids.school, admission_no: "N-1", first_name: "Ada", last_name: "Obi", class_id: ids.jss1 });
    ids.tobi = await ins("students", { school_id: ids.school, admission_no: "N-2", first_name: "Tobi", last_name: "Ade", class_id: ids.jss1 });
    ids.other = await ins("students", { school_id: ids.school, admission_no: "N-3", first_name: "Bola", last_name: "Bello", class_id: ids.jss2 });
    ids.teacher = await ins("staff", { school_id: ids.school, name: "Grace Ade", phone: TEACHER });
    ids.maths = await ins("subjects", { school_id: ids.school, name: "Maths" });
    await db.from("teacher_assignments").insert({ school_id: ids.school, staff_id: ids.teacher, class_id: ids.jss1, subject_id: ids.maths });
    ids.mum = await ins("guardians", { school_id: ids.school, name: "Ngozi Obi", phone: PARENT });
    await db.from("student_guardians").insert({ school_id: ids.school, student_id: ids.ada, guardian_id: ids.mum });
  }, 90_000);

  afterAll(async () => {
    if (db && ids.school) {
      await db.from("whatsapp_pending").delete().eq("phone", TEACHER);
      await db.from("schools").delete().eq("id", ids.school);
    }
  });

  it("the staff menu mentions notes", async () => {
    const r = await say("hello");
    expect(r.command).toBe("staff_menu");
    expect(r.reply).toMatch(/record a voice note here/);
  });

  it("a voice note becomes a draft waiting for approval, only from the teacher's own classes", async () => {
    drafts.push({ notes: [{ ref: "R2", message: "Ada read beautifully in class today. Please encourage her to keep it up at home." }], question: null });
    const r = await say("", { id: "MEDIA-1", mime: "audio/ogg" });
    expect(r.command).toBe("teacher_note");
    expect(r.reply).toMatch(/with the school office for approval/);
    expect(seen.at(-1)).toEqual({ transcript: "voice: MEDIA-1", roster: ["Tobi", "Ada"] }); // JSS1 only, by surname
    const { data } = await db.from("teacher_notes").select("student_id, class_id, source, transcript, draft, status, teacher_name").eq("school_id", ids.school);
    expect(data).toEqual([{ student_id: ids.ada, class_id: ids.jss1, source: "voice", transcript: "voice: MEDIA-1", status: "pending", teacher_name: "Grace Ade",
      draft: "Ada read beautifully in class today. Please encourage her to keep it up at home." }]);
    const { data: n } = await db.from("notifications").select("message").eq("school_id", ids.school).eq("kind", "teacher_note").single();
    expect(n!.message).toBe("Grace Ade sent a note about Ada. It's waiting for approval on the Teacher notes page.");
    expect((await db.from("sms_logs").select("id").eq("school_id", ids.school)).data).toEqual([]); // nothing to parents yet
  });

  it("asks which child when it isn't clear, and finishes with the teacher's answer", async () => {
    drafts.push({ notes: [], question: "Which pupil is this about?" });
    const r1 = await say("Note: she forgot her PE kit again");
    expect(r1.reply).toBe("Which pupil is this about?");
    drafts.push({ notes: [{ ref: "R2", message: "Ada forgot her PE kit again today. Please help her pack it." }], question: null });
    const r2 = await say("Ada");
    expect(r2.reply).toMatch(/approval/);
    expect(seen.at(-1)!.transcript).toBe("she forgot her PE kit again\n(The teacher's answer to your question: Ada)");
    const { count } = await db.from("teacher_notes").select("id", { count: "exact", head: true }).eq("school_id", ids.school).eq("source", "text");
    expect(count).toBe(1);
  });

  it("a voice note that can't be heard, and a teacher with no class", async () => {
    expect((await say("", { id: "BAD", mime: "audio/ogg" })).reply).toMatch(/couldn't hear that voice note/);
    await db.from("teacher_assignments").delete().eq("staff_id", ids.teacher);
    expect((await say("Note: Ada was kind today")).reply).toMatch(/couldn't find a class linked to you/);
    await db.from("teacher_assignments").insert({ school_id: ids.school, staff_id: ids.teacher, class_id: ids.jss1, subject_id: ids.maths });
  });

  it("parents' voice notes get a polite reply", async () => {
    const r = await assistant.answer(db, PARENT, "", new Date(), {}, { audio: { id: "X", mime: "audio/ogg" }, notes: fakeAi });
    expect(r.command).toBe("voice");
    expect(r.reply).toMatch(/can't listen to voice notes/);
  });

  it("approving sends the edited message to the parents once; declining sends nothing", async () => {
    const { data: rows } = await db.from("teacher_notes").select("id, draft").eq("school_id", ids.school).order("created_at");
    const [first, second] = rows!;
    const userId = null; // no login user in this throwaway school
    const sent = await notes.sendNote(db, { schoolId: ids.school, noteId: first!.id, userId, message: "Ada read  beautifully today.", tell: false });
    expect(sent).toEqual({ ok: true, guardians: 1 });
    const { data: sms } = await db.from("sms_logs").select("phone, type, message, vars").eq("school_id", ids.school);
    expect(sms).toEqual([{ phone: PARENT, type: "teacher_note", message: expect.stringMatching(/^notes-test-\d+: a note from Grace Ade about Ada\. Ada read beautifully today\.$/),
      vars: { 1: expect.stringMatching(/^notes-test-/), 2: "Grace Ade", 3: "Ada", 4: "Ada read beautifully today." } }]);
    expect(await notes.sendNote(db, { schoolId: ids.school, noteId: first!.id, userId, message: "hi", tell: false })).toEqual({ ok: false, error: "The message is too short." });
    expect(await notes.sendNote(db, { schoolId: ids.school, noteId: first!.id, userId, message: "Sent twice?", tell: false })).toEqual({ ok: false, error: "This note has already been dealt with." });
    expect(await notes.declineNote(db, { schoolId: ids.school, noteId: second!.id, userId, reason: "Let's discuss it first", tell: false })).toBe(true);
    const { data: after } = await db.from("teacher_notes").select("status, message, decline_reason").eq("school_id", ids.school).order("created_at");
    expect(after!.map((a) => a.status)).toEqual(["sent", "declined"]);
    expect((await db.from("sms_logs").select("id").eq("school_id", ids.school)).data).toHaveLength(1);
  });

  it("a note from another school can't be sent", async () => {
    const { data: row } = await db.from("teacher_notes").insert({
      school_id: ids.school, batch_id: crypto.randomUUID(), staff_id: ids.teacher, teacher_name: "Grace Ade", student_id: ids.tobi, source: "text", transcript: "x", draft: "Tobi did well.",
    }).select("id").single();
    expect(await notes.sendNote(db, { schoolId: crypto.randomUUID(), noteId: row!.id, userId: null, message: "Tobi did well.", tell: false }))
      .toEqual({ ok: false, error: "This note has already been dealt with." });
  });

  it.skipIf(!process.env.ANTHROPIC_API_KEY)("Claude drafts a real note", async () => {
    const d = await notes.realAi.draft({
      roster: [{ id: "a", first: "Ada", last: "Obi", className: "JSS1" }, { id: "b", first: "Tobi", last: "Ade", className: "JSS1" }],
      transcript: "Ada was very helpful today, she helped Tobi with his sums. Please tell her well done.", teacher: "Grace Ade",
    });
    expect(d?.notes).toHaveLength(1);
    expect(d!.notes[0]!.ref).toBe("R1");
    expect(d!.notes[0]!.message).not.toMatch(/Tobi/);
  }, 120_000);
});
