/**
 * Absence chase and the daily parent wrap-up: the wording and the reading of parents' replies.
 * The jobs themselves run in SQL (queue_absence_chase, flag_absence_chase, queue_wrapups) every 15 minutes.
 */
import { clean } from "@/lib/whatsapp-assistant";
import { joinNames } from "@/lib/pickup";

export type ChaseReason = "sick" | "late" | "travelling" | "other";
export type ChaseStatus = "asked" | "answered" | "no_reply" | "arrived" | "called";
export type WrapupPreference = "daily" | "weekly" | "off";

export const CHASE_REASON_LABEL: Record<ChaseReason, string> = { sick: "Sick", late: "Running late", travelling: "Travelling", other: "Other" };
const BY_NUMBER: Record<string, ChaseReason> = { "1": "sick", "2": "late", "3": "travelling", "4": "other" };

/**
 * A reply to "Is Chidi coming to school today?": 1-4 (alone or with words: "1 sick", "2."), or the words themselves.
 * Null when the message is about something else, so the assistant answers it as usual.
 */
export function chaseReason(text: string): ChaseReason | null {
  const t = clean(text);
  const n = /^([1-4])\.?(?:\s|$)/.exec(t);
  if (n) return BY_NUMBER[n[1]!]!;
  if (/\b(sick|ill|unwell|not (feeling )?well|no (dey )?well|fever|malaria|typhoid|hospital|clinic|doctor)\b/.test(t)) return "sick";
  if (/\btravel(l?ing|led)?\b|\bout of town\b|\bjourney\b/.test(t)) return "travelling";
  // Before "late": "he's not coming" is an absence, not a late arrival.
  if (/\b(not|won'?t|isn'?t|no) (be )?(com|go|dey)\w*|\bstay(ing)? (at )?home\b|\bother\b|\bfuneral\b|\babsent\b/.test(t)) return "other";
  if (/\b(late|running late|on (the|his|her|their|our|my) way|coming|traffic|hold ?up|will (be|come) (in|soon)|soon|delayed?)\b/.test(t)) return "late";
  return null;
}

/** Only a number or a single word ("4", "other"): the parent hasn't said why yet. */
export function chaseNeedsNote(text: string): boolean {
  return /^([1-4]\.?|other|4 other)$/.test(clean(text));
}

/** The assistant's answer once a chase reply is logged. */
export function chaseReplyText(firsts: string[], reason: ChaseReason, askWhy: boolean): string {
  const names = joinNames(firsts);
  const are = firsts.length > 1 ? "are" : "is";
  switch (reason) {
    case "sick": return `Thank you. I've told the school ${names} ${are} sick today. We hope they feel better soon.`;
    case "late": return `Thank you. The school will expect ${names} a little later. Please tap in at the gate as usual.`;
    case "travelling": return `Thank you. I've told the school ${names} ${are} travelling today.`;
    case "other": return askWhy
      ? `Thank you. I've told the school ${names} won't be in today. If you'd like to say why, reply with a few words.`
      : `Thank you. I've told the school ${names} won't be in today.`;
  }
}

/** The excusal recorded on the register (none for "running late": the child is still expected). */
export function chaseExcusalReason(reason: ChaseReason, note: string | null): string | null {
  if (reason === "late") return null;
  const base = `${CHASE_REASON_LABEL[reason]} (parent replied to the absence check)`;
  return (note ? `${base}: ${note}` : base).replace(/\s+/g, " ").slice(0, 200);
}

/** What staff see next to the child on Today and the class register. */
export function chaseStatusText(r: { status: ChaseStatus; reason: ChaseReason | null; note: string | null }): string {
  const why = r.reason ? `${CHASE_REASON_LABEL[r.reason].toLowerCase()}${r.note ? ` ("${r.note}")` : ""}` : null;
  switch (r.status) {
    case "asked": return "Asked parent, waiting for reply";
    case "answered": return `Parent replied: ${why ?? "answered"}`;
    case "no_reply": return "No reply from parent: office to call";
    case "arrived": return "Arrived after the absence check";
    case "called": return `Office called${r.note ? `: ${r.note}` : ""}`;
  }
}

/**
 * A parent changing their wrap-up: "STOP", "stop wrap-up" → off; "WEEKLY" → weekly; "DAILY", "wrap-up on" → daily.
 * Anything longer stays with the assistant ("stop sending the pickup code" isn't about the wrap-up).
 */
export function wrapupPreference(text: string): WrapupPreference | null {
  const t = clean(text).replace(/\bwrap ?up(s?)\b/g, "wrapup$1");
  if (/^(stop|unsubscribe|stop wrapups?|wrapups? (off|stop)|(no|end|cancel|turn off|switch off) (the )?wrapups?)( please)?$/.test(t)) return "off";
  if (/^((send (it |them )?)?weekly|wrapups? weekly|weekly wrapups?)( please)?$/.test(t)) return "weekly";
  if (/^((send (it |them )?)?daily|wrapups? (daily|on)|daily wrapups?|(start|turn on|switch on) (the )?wrapups?)( please)?$/.test(t)) return "daily";
  return null;
}

export function wrapupPreferenceReply(p: WrapupPreference): string {
  switch (p) {
    case "off": return "Done. You won't get the end-of-day wrap-up any more. Gate alerts still come as usual. Reply DAILY to turn it back on.";
    case "weekly": return "Done. You'll get one wrap-up each Friday afternoon instead of every day. Reply DAILY to go back, or STOP to turn it off.";
    case "daily": return "Done. You'll get the wrap-up at the end of every school day. Reply WEEKLY for Fridays only, or STOP to turn it off.";
  }
}
