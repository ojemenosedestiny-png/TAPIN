/**
 * Class readers: a phone or tablet at the classroom door (or a shared room: lab, library, hall). The teacher taps their
 * card to start a lesson, students tap in, tap out with a reason, and tap back in. The screen shows who is present,
 * who is out, and who is missing. Missing-child alerts are raised in SQL (check_missing_children, every 5 minutes);
 * this file holds the shared rules and wording.
 */
export type ClearReason = "with_me" | "sick_bay" | "excused";
export const CLEAR_REASONS: readonly ClearReason[] = ["with_me", "sick_bay", "excused"];
export const CLEAR_LABEL: Record<ClearReason | "in_class" | "left", string> = {
  with_me: "With me", sick_bay: "Sick bay", excused: "Excused", in_class: "Tapped in class", left: "Signed out at the gate",
};

/** Why a child taps out of a lesson. */
export type OutReason = "toilet" | "sick_bay" | "library" | "office" | "other";
export const OUT_REASONS: readonly OutReason[] = ["toilet", "sick_bay", "library", "office", "other"];
export const OUT_LABEL: Record<OutReason, string> = { toilet: "Toilet", sick_bay: "Sick bay", library: "Library", office: "Office", other: "Other" };

/** What a teacher can mark a child as by hand. "With me" counts as in class; the others as not in the lesson. */
export type TeacherMark = "with_me" | "sick_bay" | "excused" | "absent";
export const TEACHER_MARKS: readonly TeacherMark[] = ["with_me", "sick_bay", "excused", "absent"];
export const MARK_LABEL: Record<TeacherMark, string> = { with_me: "With me", sick_bay: "Sick bay", excused: "Excused", absent: "Absent" };
export const markDirection = (m: TeacherMark): "in" | "out" => (m === "with_me" ? "in" : "out");

/** Two taps of the same card within this long are one tap. */
export const SAME_TAP_MS = 60_000;

/** A child's latest class tap or mark today. */
export type ClassState = { direction: "in" | "out"; reason: OutReason | TeacherMark | null; source: "tap" | "teacher"; at: string };

/** One student as the reader sees them: first name and initial only, no surname (the list is kept offline). */
export type ReaderStudent = {
  id: string;
  first: string;
  /** First letter of the surname, to tell two children with the same first name apart. */
  initial: string;
  uids: string[];
  gate: "in" | "out" | "not_in";
  /** The latest class tap or mark today, or null. */
  state: ClassState | null;
  /** An open missing-child alert, if any. */
  alertId: string | null;
};

export const shortName = (s: { first: string; initial: string }) => (s.initial ? `${s.first} ${s.initial}.` : s.first);

export type ReaderLesson = { id: string; subject: string; teacher: string; startedAt: string };

export type OutStudent = ReaderStudent & { state: ClassState };
export type ClassGroups = { present: ReaderStudent[]; out: OutStudent[]; marked: OutStudent[]; missing: ReaderStudent[]; notIn: ReaderStudent[]; gone: ReaderStudent[] };

/**
 * Present: in class this lesson (tapped in, or marked "with me"). Out: tapped out with a reason and not back yet.
 * Marked: the teacher marked them sick bay, excused or absent. Missing: in school by the gate but not tapped in.
 * Not in: no gate tap today. Gone: signed out at the gate. Taps from before the lesson started don't count for it
 * (a child in no lesson counts from the start of the day).
 */
export function groupClass(students: ReaderStudent[], lessonStart: string | null): ClassGroups {
  const since = lessonStart ? new Date(lessonStart).getTime() : -Infinity;
  const g: ClassGroups = { present: [], out: [], marked: [], missing: [], notIn: [], gone: [] };
  for (const s of students) {
    const st = s.state && new Date(s.state.at).getTime() >= since ? s.state : null;
    if (s.gate === "out") g.gone.push(s);
    else if (st?.direction === "in") g.present.push(s);
    else if (st && st.source === "tap") g.out.push({ ...s, state: st });
    else if (st) g.marked.push({ ...s, state: st });
    else if (s.gate === "in") g.missing.push(s);
    else g.notIn.push(s);
  }
  const byName = (a: ReaderStudent, b: ReaderStudent) => a.first.localeCompare(b.first) || a.initial.localeCompare(b.initial);
  for (const k of Object.keys(g) as (keyof ClassGroups)[]) (g[k] as ReaderStudent[]).sort(byName);
  return g;
}

/**
 * What a card tap does, given the child's latest tap (or mark) today and the running lesson's start:
 *  - "same": the same card within 60 seconds of their last tap. One tap, nothing recorded.
 *  - "choose_out": they're in this lesson already, so the tap means leaving: ask why.
 *  - "in": anything else (first tap, back from being out, or their last tap was before this lesson).
 */
export function tapAction(last: { direction: "in" | "out"; source: "tap" | "teacher"; at: string } | null, at: Date, lessonStart: string | null): "same" | "choose_out" | "in" {
  if (!last) return "in";
  const t = new Date(last.at).getTime();
  if (last.source === "tap" && Math.abs(at.getTime() - t) < SAME_TAP_MS) return "same";
  if (lessonStart && t < new Date(lessonStart).getTime()) return "in";
  return last.direction === "in" ? "choose_out" : "in";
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
    case "excused": return `${first} has been found and is excused from class by the school.`;
  }
}

/** Minutes since an ISO time, as "4 min" or "1 h 5 min". */
export function lessonRunning(startedAt: string, now: Date): string {
  const min = Math.max(0, Math.floor((now.getTime() - new Date(startedAt).getTime()) / 60_000));
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
}
