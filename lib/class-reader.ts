/**
 * Class readers: a phone or tablet in each classroom. The teacher taps their card to start a lesson, students tap in,
 * and the screen shows who is present and who is missing. Missing-child alerts are raised in SQL
 * (check_missing_children, every 5 minutes); this file holds the shared rules and wording.
 */
export type ClearReason = "with_me" | "sick_bay";
export const CLEAR_REASONS: readonly ClearReason[] = ["with_me", "sick_bay"];
export const CLEAR_LABEL: Record<ClearReason | "in_class" | "left", string> = {
  with_me: "With me", sick_bay: "Sick bay", in_class: "Tapped in class", left: "Signed out at the gate",
};

/** One student as the reader sees them. Gate: in school, signed out, or not in today. */
export type ReaderStudent = {
  id: string;
  first: string;
  last: string;
  uids: string[];
  gate: "in" | "out" | "not_in";
  /** The latest class tap today (ISO), or null. */
  tappedAt: string | null;
  /** An open missing-child alert, if any. */
  alertId: string | null;
};

export type ReaderLesson = { id: string; subject: string; teacher: string; startedAt: string };

export type ClassGroups = { present: ReaderStudent[]; missing: ReaderStudent[]; notIn: ReaderStudent[]; gone: ReaderStudent[] };

/**
 * Present: tapped in class since the lesson started (or today, when no lesson is running). Missing: in school by the
 * gate but not tapped. Not in: no gate tap today (a child who tapped in class anyway still counts as present).
 * Gone: signed out at the gate.
 */
export function groupClass(students: ReaderStudent[], lessonStart: string | null): ClassGroups {
  const since = lessonStart ? new Date(lessonStart).getTime() : -Infinity;
  const g: ClassGroups = { present: [], missing: [], notIn: [], gone: [] };
  for (const s of students) {
    const tapped = s.tappedAt !== null && new Date(s.tappedAt).getTime() >= since;
    if (s.gate === "out") g.gone.push(s);
    else if (tapped) g.present.push(s);
    else if (s.gate === "in") g.missing.push(s);
    else g.notIn.push(s);
  }
  const byName = (a: ReaderStudent, b: ReaderStudent) => a.first.localeCompare(b.first) || a.last.localeCompare(b.last);
  for (const k of Object.keys(g) as (keyof ClassGroups)[]) g[k].sort(byName);
  return g;
}

/** The roster card for a UID read offline (exact match only: the server handles misreads). */
export function findByUid(students: ReaderStudent[], uid: string): ReaderStudent | undefined {
  const u = uid.toUpperCase();
  return students.find((s) => s.uids.includes(u));
}

/** The all-clear for parents who were told their child wasn't in class. */
export function missingClearText(reason: ClearReason | "in_class", first: string): string {
  switch (reason) {
    case "in_class": return `${first} is in class now.`;
    case "with_me": return `${first} has been found and is with their teacher.`;
    case "sick_bay": return `${first} is in the school sick bay. The school will contact you if needed.`;
  }
}

/** How long a lesson ran, for the reader's "End lesson" button. */
export function lessonRunning(startedAt: string, now: Date): string {
  const min = Math.max(0, Math.floor((now.getTime() - new Date(startedAt).getTime()) / 60_000));
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
}
