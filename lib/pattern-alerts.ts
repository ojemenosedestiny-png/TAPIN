/**
 * Pattern alerts (pure, safe in the browser): the term start the nightly job uses, and the message preview.
 * The job itself is queue_pattern_alerts() in SQL.
 */
import { termStart } from "@/lib/whatsapp-assistant";

export const PATTERN_RULES = {
  late_weekday: "Late on the same weekday",
  missed_subject: "Missed the same subject",
  low_attendance: "Low attendance this term",
  spend_drop: "Tuck-shop spending dropped",
} as const;
export type PatternRule = keyof typeof PATTERN_RULES;

/** Example for the preview: what {detail} looks like. */
export const SAMPLE_DETAIL = "has been late the last 3 Mondays (most recently at 8:10 AM)";

const DAY = 86_400_000;

/**
 * The term the job counts attendance from (same rule as the SQL): the school's date, unless it's in the future or more
 * than 45 days before the guessed start (left over from an earlier term), in which case the guess.
 */
export function effectiveTermStart(schoolTermStart: string | null | undefined, today: string): string {
  const guess = termStart(today);
  if (!schoolTermStart || schoolTermStart > today) return guess;
  return Date.parse(schoolTermStart) > Date.parse(guess) - 45 * DAY ? schoolTermStart : guess;
}

/** The parent message with sample values. Unknown {fields} stay as typed, like render_template(). */
export function patternPreview(template: string, school: string, firstName = "Chioma"): string {
  const vars: Record<string, string> = { school, first_name: firstName, full_name: `${firstName} Okafor`, detail: SAMPLE_DETAIL };
  return template.replace(/\{([a-z_]+)\}/g, (m, k: string) => vars[k] ?? m);
}

export const PATTERN_FIELDS = ["school", "first_name", "full_name", "detail"] as const;
