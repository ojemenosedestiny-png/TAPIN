/**
 * Child safety: the silent "I need to talk" button and what the school does with it. Shared rules and wording;
 * server code is in safety-server.ts. Nothing here ever names a child in a message or log.
 */
import { SITE_URL } from "@/lib/site";

export type HelpWord = "hurting" | "sad" | "scared" | "other";
export const HELP_WORDS: readonly HelpWord[] = ["hurting", "sad", "scared", "other"];
/** What the child sees (no typing, one tap). */
export const HELP_WORD_LABEL: Record<HelpWord, string> = {
  hurting: "Someone is hurting me", sad: "I feel sad", scared: "I'm scared", other: "Something else",
};

export type SafetyRole = "principal" | "lead";

/** How long the "I need to talk" option stays on the screen after a child's tap. */
export const HELP_BUTTON_MS = 6000;
/** A help request must follow the child's own tap on the same device within this long. */
export const HELP_AFTER_TAP_MS = 3 * 60_000;

/** The WhatsApp to the safety leads (and the principal when it escalates): no name and no word, only where to look. */
export function safetyAlertVars(o: { school: string; time: string; place: string; escalated?: boolean }, base = SITE_URL) {
  const what = o.escalated ? "A help request hasn't been opened yet" : "A child asked for help";
  const text = `TapIn Safety, ${o.school}: ${what} (${o.time}, ${o.place}). Please open the Safety page now: ${base}/safety`;
  return { text, vars: { 1: o.school, 2: o.escalated ? `not opened since ${o.time}` : o.time, 3: o.place, 4: `${base}/safety` } };
}
