/**
 * Class updates for parents: what each parent hears about each child's lessons. Shared rules and wording; the queue
 * is in class-updates-server.ts. Parents choose per child in the portal, or by WhatsApp reply (UPDATES …).
 */
export type ClassUpdateMode = "off" | "first_lesson" | "every_lesson" | "exceptions";
export const CLASS_UPDATE_MODES: readonly ClassUpdateMode[] = ["off", "first_lesson", "every_lesson", "exceptions"];
export const MODE_LABEL: Record<ClassUpdateMode, string> = {
  off: "Off", first_lesson: "First lesson only", every_lesson: "Every lesson", exceptions: "Only if something is unusual",
};
export const MODE_HINT: Record<ClassUpdateMode, string> = {
  off: "Nothing about lessons. The day still shows here.",
  first_lesson: "One message when they're in their first lesson.",
  every_lesson: "Their lessons, grouped: at most one message an hour.",
  exceptions: "Only if they miss a lesson while in school, or are out of class too long.",
};

/** Fields the school can use in the class update messages. */
export const CLASS_TEMPLATE_FIELDS = ["first_name", "lesson", "time", "reason", "school"] as const;
export type ClassTemplateVars = Partial<Record<(typeof CLASS_TEMPLATE_FIELDS)[number], string>>;
export const CLASS_SAMPLE: ClassTemplateVars = { first_name: "Ada", lesson: "Maths", time: "10:15 AM", reason: "toilet" };

/** Fills {fields}; unknown ones are left as typed. One line (WhatsApp template values can't hold line breaks). */
export function renderClassTemplate(template: string, vars: ClassTemplateVars): string {
  return template.replace(/\{([a-z_]+)\}/g, (m, k: string) => (k in vars ? (vars as Record<string, string>)[k] ?? "" : m)).replace(/\s+/g, " ").trim();
}

/** "Maths (8:02 AM), English (9:05 AM)" for the grouped message. */
export function lessonsLine(first: string, items: { lesson: string; time: string }[]): string {
  if (!items.length) return "";
  return `${first}'s lessons: ${items.map((i) => `${i.lesson} (${i.time})`).join(", ")}.`;
}

/** A WhatsApp reply that sets class updates: "UPDATES ALL", "updates off", "lesson updates first", "UPDATES EXCEPTIONS". */
export function classUpdatePreference(text: string): ClassUpdateMode | null {
  const t = text.toLowerCase().replace(/[^a-z ]+/g, " ").replace(/\s+/g, " ").trim();
  const m = /^(?:class |lesson )?updates? (off|stop|none|first|first lesson|all|every|every lesson|exceptions?|unusual|problems?)(?: please)?$/.exec(t);
  if (!m) return null;
  const w = m[1]!;
  if (w === "off" || w === "stop" || w === "none") return "off";
  if (w.startsWith("first")) return "first_lesson";
  if (w === "all" || w.startsWith("every")) return "every_lesson";
  return "exceptions";
}

export function classUpdateReply(mode: ClassUpdateMode, names: string[]): string {
  const who = names.length === 1 ? names[0]! : names.length ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : "your children";
  switch (mode) {
    case "off": return `Done. No lesson updates for ${who}. Sick bay visits and gate alerts still come. Reply UPDATES FIRST, UPDATES ALL or UPDATES EXCEPTIONS to turn them on.`;
    case "first_lesson": return `Done. You'll get one message when ${who} ${names.length === 1 ? "is" : "are"} in the first lesson each day. Reply UPDATES ALL for every lesson, or UPDATES OFF.`;
    case "every_lesson": return `Done. You'll get ${who}'s lessons, grouped into at most one message an hour. Reply UPDATES FIRST for less, or UPDATES OFF.`;
    case "exceptions": return `Done. You'll only hear if ${who} ${names.length === 1 ? "misses" : "miss"} a lesson while in school or ${names.length === 1 ? "is" : "are"} out of class too long. Reply UPDATES OFF to stop.`;
  }
}
