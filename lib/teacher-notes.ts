/**
 * Teacher notes (pure, no server code): spotting a note, the roster and instructions Claude drafts from, and the texts
 * the teacher and parents see. The AI calls and the database work are in teacher-notes-server.ts.
 */
import { z } from "zod";

/** A typed note must start with "note" ("Note: Ada read beautifully today"). Voice notes from staff are always notes. */
export function typedNote(text: string): string | null {
  const m = /^\s*note\b[\s:,.-]*([\s\S]+)$/i.exec(text);
  const body = m?.[1]?.trim();
  return body && body.length >= 3 ? body : null;
}

export type RosterChild = { id: string; first: string; last: string; className: string | null };

/** Children the model may pick from, by short reference (R1, R2…) so no database ids leave TapIn. */
export function rosterText(kids: RosterChild[]): string {
  return kids.map((k, i) => `R${i + 1}: ${k.first} ${k.last}${k.className ? ` (${k.className})` : ""}`).join("\n");
}

/** Names to help the transcriber spell them (gpt-4o-transcribe takes a short prompt). */
export function transcribePrompt(kids: RosterChild[]): string {
  const names = [...new Set(kids.flatMap((k) => [k.first, k.last]))].join(", ");
  return `A Nigerian school teacher's voice note to parents about pupils. Pupils' names: ${names}`.slice(0, 900);
}

export const NOTES_SYSTEM = `You help teachers at a Nigerian school send short notes to parents. A teacher has sent a note (often a transcribed voice note, so expect transcription slips in names and words). Work out which pupils it is about, using the class list, and write one message per pupil for that pupil's parents.

How to write each message:
- First person, from the teacher, warm and polite, in clear Nigerian English a parent would expect from a good school. Two to four sentences, one paragraph, under 450 characters.
- Say only what the teacher said. Don't add facts, praise, advice, diagnoses or promises the teacher didn't give. Keep any request the teacher made (e.g. "please send his PE kit tomorrow").
- Use the pupil's first name. Never mention any other pupil by name, even when the teacher did: say "another pupil" instead.
- No greeting line and no sign-off: the school adds "A note from <teacher> about <name>" before it.
- If the note is about the whole class rather than particular pupils, or no pupil in the list fits, don't guess: leave "notes" empty and ask the teacher a short question in "question".
- If a name could be two pupils in the list, ask which one in "question" (name the options with their class) instead of guessing.

Answer with the pupil references from the class list (R1, R2…).`;

export const draftSchema = z.object({
  notes: z.array(z.object({ ref: z.string(), message: z.string() })),
  question: z.string().nullable(),
});
export type Draft = z.infer<typeof draftSchema>;

/** The user turn: the class list and what the teacher said (plus their answer to a question we asked). */
export function draftPrompt(o: { roster: RosterChild[]; transcript: string; teacher: string }): string {
  return `Class list:\n${rosterText(o.roster)}\n\nTeacher: ${o.teacher}\nWhat the teacher said:\n"""\n${o.transcript}\n"""`;
}

/** WhatsApp template parameters can't hold line breaks or long runs of spaces; keep messages to one tidy paragraph. */
export function tidyMessage(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, 600);
}

/** Turns the model's references back into children, dropping unknown or repeated ones and empty messages. */
export function resolveDraft(d: Draft, roster: RosterChild[]): { child: RosterChild; message: string }[] {
  const seen = new Set<string>();
  const out: { child: RosterChild; message: string }[] = [];
  for (const n of d.notes) {
    const i = Number(/^R(\d+)$/i.exec(n.ref.trim())?.[1]) - 1;
    const child = roster[i];
    const message = tidyMessage(n.message);
    if (!child || seen.has(child.id) || !message) continue;
    seen.add(child.id);
    out.push({ child, message });
  }
  return out.slice(0, 5);
}

/** The SMS (and the record of what was sent); WhatsApp uses the template with the same values. */
export function parentText(o: { school: string; teacher: string; first: string; message: string }): string {
  return `${o.school}: a note from ${o.teacher} about ${o.first}. ${o.message}`;
}

/** The teacher's reply once drafts are waiting for approval. */
export function queuedReply(items: { first: string; message: string }[]): string {
  const lines = items.map((i) => `*${i.first}*: ${i.message}`);
  return [
    `Thank you. ${items.length === 1 ? "This draft is" : `These ${items.length} drafts are`} with the school office for approval before ${items.length === 1 ? "it goes" : "they go"} to the parents:`,
    "",
    ...lines,
    "",
    "You'll get a message when the office has sent or declined it.",
  ].join("\n");
}

export const NOTE_HELP = "To send a note to a child's parents, record a voice note here (or type a message starting with *Note*), e.g. \"Note: Ada read beautifully in class today.\" The school office approves it before it is sent.";
export const NO_CLASS = "I couldn't find a class linked to you, so I don't know which pupils you teach. Please ask the school office to set you as a class teacher, or give you a class on the Lessons page.";
export const NOT_SET_UP = "Teacher notes aren't set up yet at your school. Please ask the school office.";
export const VOICE_FAILED = "Sorry, I couldn't hear that voice note clearly. Please try again, or type it starting with *Note*.";
export const PARENT_VOICE = "Sorry, I can't listen to voice notes. Please type your message, or reply *menu* to see what I can do.";

/** Told to the teacher when an admin decides. */
export function decidedText(o: { first: string; sent: boolean; reason?: string | null }): string {
  return o.sent
    ? `Your note about ${o.first} has been approved and sent to the parents.`
    : `The office didn't send your note about ${o.first}${o.reason ? `: ${o.reason}` : "."}`;
}
