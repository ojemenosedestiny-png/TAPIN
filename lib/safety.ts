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

export type SafetyAlertKind = "help" | "escalated" | "incident" | "call" | "raised";
const ALERT_WHAT: Record<SafetyAlertKind, string> = {
  help: "A child asked for help", escalated: "A help request hasn't been opened yet",
  incident: "An incident was reported", call: "A parent asked to be rung about an incident",
  raised: "A teacher raised a check-in with you",
};

/** The WhatsApp to the safety leads (or the principal): no names, no details, only where to look. */
export function safetyAlertVars(o: { school: string; time: string; place: string; escalated?: boolean; kind?: SafetyAlertKind }, base = SITE_URL) {
  const kind: SafetyAlertKind = o.kind ?? (o.escalated ? "escalated" : "help");
  const text = `TapIn Safety, ${o.school}: ${ALERT_WHAT[kind]} (${o.time}, ${o.place}). Please open the Safety page now: ${base}/safety`;
  return { text, vars: { 1: o.school, 2: kind === "escalated" ? `not opened since ${o.time}` : o.time, 3: o.place, 4: `${base}/safety` } };
}

// ------------------------------------------------------------------ incidents

export type IncidentType = "fight" | "name_calling" | "exclusion" | "online" | "property" | "other";
export const INCIDENT_TYPES: readonly IncidentType[] = ["fight", "name_calling", "exclusion", "online", "property", "other"];
export const INCIDENT_LABEL: Record<IncidentType, string> = {
  fight: "Fight", name_calling: "Name-calling", exclusion: "Leaving someone out", online: "Online", property: "Property", other: "Other",
};
export type IncidentRole = "affected" | "involved" | "witness";
export const INCIDENT_ROLES: readonly IncidentRole[] = ["affected", "involved", "witness"];
export const ROLE_LABEL: Record<IncidentRole, string> = { affected: "Affected", involved: "Involved", witness: "Witness" };

/** The parents' notice: their own child's first name only; never another child, never the word "bullying". */
export function incidentNotice(template: string, first: string): string {
  return template.replace(/\{first_name\}/g, first).replace(/\s+/g, " ").trim();
}

/** A parent replying CALL (to be rung about an incident). */
export function isCallReply(text: string): boolean {
  return /^\s*(please\s+)?call(\s+me)?(\s+please)?\s*[.!]?\s*$/i.test(text);
}

// ------------------------------------------------------------------ early warning signs

export type WellbeingSign = "food" | "late_absent" | "missed_subject" | "out_of_class" | "help";
/** For the safety leads only (the class teacher sees just the note, never the signs). */
export const SIGN_LABEL: Record<WellbeingSign, string> = {
  food: "Buying much less food", late_absent: "Late or absent much more", missed_subject: "Missing the same subject",
  out_of_class: "Out of class much more", help: "Used \"I need to talk\"",
};
export const DEFAULT_WELLBEING_NOTE = "{first_name}'s pattern has changed this week. Worth a check-in.";
/** The class teacher's quiet note. */
export function wellbeingNote(template: string, first: string): string {
  return template.replace(/\{first_name\}/g, first).replace(/\s+/g, " ").trim();
}
