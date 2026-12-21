/**
 * Teacher notes, server side. Voice note → OpenAI transcription → Claude draft → waits for a school admin → parents.
 * Env: OPENAI_API_KEY (transcription), ANTHROPIC_API_KEY (drafting), WHATSAPP_ACCESS_TOKEN (downloading the voice note).
 * The recording is only held in memory while it is transcribed; the transcript is kept for the approver.
 */
import { randomUUID } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { schoolHas } from "@/lib/plans";
import { checkRateLimitShared } from "@/lib/rate-limit-shared";
import { messagingApi, sendWhatsAppText } from "@/lib/termii";
import {
  NOTES_SYSTEM, NOT_SET_UP, NO_CLASS, VOICE_FAILED, decidedText, draftPrompt, draftSchema, parentText, queuedReply, resolveDraft,
  tidyMessage, transcribePrompt, type Draft, type RosterChild,
} from "@/lib/teacher-notes";

type Db = SupabaseClient;

export const NOTES_PER_DAY = 30;
const MAX_AUDIO_BYTES = 8 * 1024 * 1024; // about 15 minutes of WhatsApp voice
const PENDING_MS = 30 * 60_000;
export const DRAFT_MODEL = "claude-opus-5-5";

/** The outside services, swappable in tests. Each returns null when it can't help (not set up, or failed). */
export type NoteAi = {
  transcribe(audio: { id: string; mime: string }, prompt: string): Promise<string | null>;
  draft(input: { roster: RosterChild[]; transcript: string; teacher: string }): Promise<Draft | null>;
};

export function aiReady(): { voice: boolean; text: boolean } {
  const text = !!process.env.ANTHROPIC_API_KEY?.trim();
  return { text, voice: text && !!process.env.OPENAI_API_KEY?.trim() && !!process.env.WHATSAPP_ACCESS_TOKEN?.trim() };
}

/** Fetches a WhatsApp voice note from Meta: first its address, then the bytes (both need the access token). */
async function downloadVoice(mediaId: string): Promise<{ bytes: ArrayBuffer; mime: string } | null> {
  const token = process.env.WHATSAPP_ACCESS_TOKEN?.trim();
  if (!token) return null;
  const version = process.env.WHATSAPP_GRAPH_VERSION?.trim() || "v23.0";
  const auth = { Authorization: `Bearer ${token}` };
  const meta = await fetch(`https://graph.facebook.com/${version}/${encodeURIComponent(mediaId)}`, { headers: auth, signal: AbortSignal.timeout(15_000) });
  if (!meta.ok) { console.error(`[teacher note] media lookup failed: ${meta.status}`); return null; }
  const info = (await meta.json()) as { url?: string; mime_type?: string; file_size?: number };
  if (!info.url || (info.file_size ?? 0) > MAX_AUDIO_BYTES) return null;
  const file = await fetch(info.url, { headers: auth, signal: AbortSignal.timeout(30_000) });
  if (!file.ok) { console.error(`[teacher note] media download failed: ${file.status}`); return null; }
  const bytes = await file.arrayBuffer();
  return bytes.byteLength > MAX_AUDIO_BYTES ? null : { bytes, mime: info.mime_type ?? "audio/ogg" };
}

async function transcribe(audio: { id: string; mime: string }, prompt: string): Promise<string | null> {
  const key = process.env.OPENAI_API_KEY?.trim();
  if (!key) return null;
  const file = await downloadVoice(audio.id);
  if (!file) return null;
  const type = (file.mime || audio.mime).split(";")[0]!.trim();
  const ext = type.includes("mpeg") ? "mp3" : type.includes("mp4") || type.includes("m4a") || type.includes("aac") ? "m4a" : type.includes("webm") ? "webm" : type.includes("wav") ? "wav" : "ogg";
  const form = new FormData();
  form.append("file", new Blob([file.bytes], { type }), `note.${ext}`);
  form.append("model", "gpt-4o-transcribe");
  form.append("language", "en");
  form.append("prompt", prompt);
  form.append("response_format", "json");
  const res = await fetch("https://api.openai.com/v1/audio/transcriptions", {
    method: "POST", headers: { Authorization: `Bearer ${key}` }, body: form, signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) { console.error(`[teacher note] transcription failed: ${res.status}`); return null; }
  const text = ((await res.json()) as { text?: string }).text?.trim();
  return text ? text.slice(0, 4000) : null;
}

let client: Anthropic | null = null;
async function draft(input: { roster: RosterChild[]; transcript: string; teacher: string }): Promise<Draft | null> {
  if (!process.env.ANTHROPIC_API_KEY?.trim()) return null;
  client ??= new Anthropic();
  try {
    const res = await client.beta.messages.parse({
      model: DRAFT_MODEL,
      max_tokens: 16000,
      // If Claude declines (its safety checks can be cautious about notes on injuries or behaviour), the API retries
      // the same request on a fallback model it picks.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: NOTES_SYSTEM,
      output_config: { effort: "medium", format: betaZodOutputFormat(draftSchema) },
      messages: [{ role: "user", content: draftPrompt(input) }],
    });
    if (res.stop_reason === "refusal") { console.warn("[teacher note] the draft was declined"); return null; }
    return res.parsed_output ?? null;
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) console.error("[teacher note] Claude rate limit");
    else if (e instanceof Anthropic.AuthenticationError) console.error("[teacher note] ANTHROPIC_API_KEY was refused");
    else if (e instanceof Anthropic.APIError) console.error(`[teacher note] Claude error ${e.status}`);
    else console.error("[teacher note] draft failed", e);
    return null;
  }
}

export const realAi: NoteAi = { transcribe, draft };

/** Pupils in the classes this staff member teaches: as class teacher, or from their subject assignments. */
export async function teacherRoster(db: Db, schoolId: string, staffId: string): Promise<RosterChild[]> {
  const [{ data: users }, { data: assigned }] = await Promise.all([
    db.from("school_members").select("user_id").eq("school_id", schoolId).eq("staff_id", staffId),
    db.from("teacher_assignments").select("class_id").eq("school_id", schoolId).eq("staff_id", staffId),
  ]);
  const userIds = [...new Set((users ?? []).map((u) => u.user_id as string))];
  const { data: ownClasses } = userIds.length
    ? await db.from("classes").select("id").eq("school_id", schoolId).in("class_teacher_id", userIds)
    : { data: [] as { id: string }[] };
  const classIds = [...new Set([...(ownClasses ?? []).map((c) => c.id as string), ...(assigned ?? []).map((a) => a.class_id as string)])];
  if (!classIds.length) return [];
  const { data } = await db.from("students").select("id, first_name, last_name, classes(name)")
    .eq("school_id", schoolId).eq("status", "active").in("class_id", classIds).order("last_name").order("first_name").limit(400);
  return (data ?? []).map((s) => ({
    id: s.id as string, first: s.first_name as string, last: s.last_name as string,
    className: (s.classes as unknown as { name: string } | null)?.name ?? null,
  }));
}

type Staff = { id: string; name: string; first: string; schoolId: string; school: string };
export type NoteInput = { text?: string; audio?: { id: string; mime: string }; earlier?: { transcript: string; source: "voice" | "text" } };

/**
 * A note from a teacher (voice, a typed "Note …", or their answer to our question). Returns the WhatsApp reply.
 * Drafts are saved for approval; a question ("Which Tobi?") is remembered for the teacher's next message.
 */
export async function handleTeacherNote(db: Db, phone: string, staff: Staff, input: NoteInput, now = new Date(), ai: NoteAi = realAi): Promise<string> {
  if (!(await schoolHas(db, staff.schoolId, "teacher_notes"))) return NOT_SET_UP;
  if (!(await checkRateLimitShared(`teacher-note:${staff.id}`, { max: NOTES_PER_DAY, windowMs: 24 * 60 * 60_000 })).ok) {
    return `You've sent ${NOTES_PER_DAY} notes today, the most for one day. Please try again tomorrow, or call the school office.`;
  }
  const roster = await teacherRoster(db, staff.schoolId, staff.id);
  if (!roster.length) return NO_CLASS;

  const source = input.earlier?.source ?? (input.audio ? "voice" : "text");
  let said: string | null = input.text?.trim() || null;
  if (input.audio) {
    said = await ai.transcribe(input.audio, transcribePrompt(roster));
    if (!said) return VOICE_FAILED;
  }
  if (!said) return VOICE_FAILED;
  const transcript = (input.earlier ? `${input.earlier.transcript}\n(The teacher's answer to your question: ${said})` : said).slice(0, 4000);

  const d = await ai.draft({ roster, transcript, teacher: staff.name });
  if (!d) return "Sorry, I couldn't prepare that note just now. Please try again in a few minutes.";
  const items = resolveDraft(d, roster);
  if (!items.length) {
    if (d.question?.trim() && !input.earlier) {
      await db.from("whatsapp_pending").upsert({ phone, intent: "teacher_note", data: { text: transcript, source }, expires_at: new Date(now.getTime() + PENDING_MS).toISOString() }, { onConflict: "phone" });
      return tidyMessage(d.question).slice(0, 500);
    }
    return "I couldn't tell which pupil this note is about. Please send it again with the child's full name.";
  }
  await db.from("whatsapp_pending").delete().eq("phone", phone).eq("intent", "teacher_note");

  const batch = randomUUID();
  const rows = items.map((i) => ({
    school_id: staff.schoolId, batch_id: batch, staff_id: staff.id, teacher_name: staff.name, student_id: i.child.id,
    class_id: null as string | null, source, transcript, draft: i.message,
  }));
  const { data: cls } = await db.from("students").select("id, class_id").in("id", rows.map((r) => r.student_id));
  for (const r of rows) r.class_id = (cls ?? []).find((c) => c.id === r.student_id)?.class_id ?? null;
  const { error } = await db.from("teacher_notes").insert(rows);
  if (error) { console.error("[teacher note] save failed", error); return "Sorry, I couldn't save that note. Please try again."; }
  const names = items.map((i) => i.child.first).join(", ");
  await db.from("notifications").insert({
    school_id: staff.schoolId, kind: "teacher_note", dedupe_key: `teacher_note:${batch}`,
    message: `${staff.name} sent a note about ${names}. It's waiting for approval on the Teacher notes page.`,
  });
  return queuedReply(items.map((i) => ({ first: i.child.first, message: i.message })));
}

/** Tells the teacher what happened to their note (best effort: WhatsApp may refuse outside the 24-hour window). */
async function tellTeacher(db: Db, staffId: string | null, text: string) {
  if (!staffId) return;
  const { data } = await db.from("staff").select("phone").eq("id", staffId).maybeSingle();
  const api = messagingApi();
  if (!data?.phone || !api) return;
  const r = await sendWhatsAppText(api, data.phone as string, text);
  if (!r.ok) console.warn(`[teacher note] couldn't tell the teacher: ${r.error}`);
}

type NoteRow = { id: string; school_id: string; student_id: string; staff_id: string | null; teacher_name: string; status: string };

/** Sends an approved note (possibly edited) to every guardian of the child. Only a pending note can be sent. */
export async function sendNote(db: Db, o: { schoolId: string; noteId: string; userId: string | null; message: string; tell?: boolean }): Promise<{ ok: true; guardians: number } | { ok: false; error: string }> {
  const message = tidyMessage(o.message);
  if (message.length < 5) return { ok: false, error: "The message is too short." };
  const { data: note } = await db.from("teacher_notes").update({ status: "sent", message, decided_by: o.userId, decided_at: new Date().toISOString() })
    .eq("id", o.noteId).eq("school_id", o.schoolId).eq("status", "pending")
    .select("id, school_id, student_id, staff_id, teacher_name, status").maybeSingle<NoteRow>();
  if (!note) return { ok: false, error: "This note has already been dealt with." };
  const [{ data: st }, { data: school }, { data: links }] = await Promise.all([
    db.from("students").select("first_name").eq("id", note.student_id).maybeSingle(),
    db.from("schools").select("name").eq("id", o.schoolId).maybeSingle(),
    db.from("student_guardians").select("guardians(id, phone)").eq("student_id", note.student_id),
  ]);
  const first = (st?.first_name as string) ?? "your child";
  const schoolName = (school?.name as string) ?? "School";
  const rows = (links ?? []).flatMap((l) => {
    const g = l.guardians as unknown as { id: string; phone: string } | null;
    return g ? [{
      school_id: o.schoolId, student_id: note.student_id, guardian_id: g.id, phone: g.phone, type: "teacher_note",
      message: parentText({ school: schoolName, teacher: note.teacher_name, first, message }),
      vars: { 1: schoolName, 2: note.teacher_name, 3: first, 4: message },
      dedupe_key: `teacher_note:${note.id}:${g.id}`,
    }] : [];
  });
  if (rows.length) {
    const { error } = await db.from("sms_logs").upsert(rows, { onConflict: "dedupe_key", ignoreDuplicates: true });
    if (error) {
      console.error("[teacher note] queue failed", error);
      await db.from("teacher_notes").update({ status: "pending", message: null, decided_by: null, decided_at: null }).eq("id", note.id);
      return { ok: false, error: "Could not send the note. Please try again." };
    }
  }
  if (o.tell !== false) await tellTeacher(db, note.staff_id, decidedText({ first, sent: true }));
  return { ok: true, guardians: rows.length };
}

export async function declineNote(db: Db, o: { schoolId: string; noteId: string; userId: string | null; reason: string | null; tell?: boolean }): Promise<boolean> {
  const { data: note } = await db.from("teacher_notes").update({ status: "declined", decline_reason: o.reason, decided_by: o.userId, decided_at: new Date().toISOString() })
    .eq("id", o.noteId).eq("school_id", o.schoolId).eq("status", "pending")
    .select("id, student_id, staff_id").maybeSingle();
  if (!note) return false;
  const { data: st } = await db.from("students").select("first_name").eq("id", note.student_id).maybeSingle();
  if (o.tell !== false) await tellTeacher(db, note.staff_id as string | null, decidedText({ first: (st?.first_name as string) ?? "the child", sent: false, reason: o.reason }));
  return true;
}
