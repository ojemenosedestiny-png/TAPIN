/**
 * The school day timeline: one per child per day, built from what TapIn already records (gate taps, class taps,
 * lessons and notes, the tuck shop, the sick bay, pickup). Pure: the data is loaded in timeline-server.ts.
 */
import { formatKobo } from "@/lib/money";
import { itemsText } from "@/lib/pos";
import { MARK_LABEL, OUT_LABEL, type OutReason, type TeacherMark } from "@/lib/class-reader";

export type DayInput = {
  date: string;
  tz: string;
  attendance: { sign_in_at: string | null; sign_out_at: string | null; picked_up_by: string | null; late: boolean } | null;
  transport: "parent" | "bus";
  /** Excused or absent with a reason, for days with no gate tap. */
  excusedReason: string | null;
  lessons: { id: string; subject: string; teacher: string; startedAt: string; endedAt: string | null; readerUsed: boolean }[];
  /** The child's class taps and the teacher's marks that day. */
  taps: { lessonId: string | null; direction: "in" | "out"; reason: string | null; source: "tap" | "teacher"; at: string }[];
  outings: { lessonId: string | null; reason: Exclude<OutReason, "sick_bay">; leftAt: string; backAt: string | null }[];
  notes: Map<string, string>;
  sickBay: { cameAt: string; leftAt: string | null; outcome: string | null; note: string | null }[];
  purchases: { at: string; totalKobo: number; items: { name: string; qty: number }[]; vendor: string }[];
  /** Moments with this child (their own copy, through a 5-minute link). */
  moments?: { at: string; caption: string | null; image: string; momentId: string }[];
  /** Quizzes the child finished that day (the daily quiz). */
  quizzes?: { at: string; subject: string; topic: string | null; score: number; total: number }[];
  /** Set when the school has the wallet on and a lunch end time: shows "No purchase at lunch". */
  lunchEnd: string | null;
  now: Date;
};

export type TimelineItem = {
  at: string;
  kind: "arrived" | "lesson" | "purchase" | "no_lunch" | "sick_bay" | "left" | "absent" | "moment" | "quiz";
  title: string;
  /** Extra lines (tap-outs, the teacher's note, the nurse's note). */
  lines: string[];
  tone: "ok" | "warn" | "info";
  /** A Moment's picture (the parent's own child's copy) and id, for reporting it. */
  image?: string;
  momentId?: string;
};

const fmt = (iso: string, tz: string) => new Intl.DateTimeFormat("en-NG", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: tz }).format(new Date(iso)).toUpperCase();
/** "12:30" on that date in that time zone, as a Date (Lagos has no daylight saving, so the offset is fixed). */
function localMoment(date: string, hm: string, tz: string): Date {
  const guess = new Date(`${date}T${hm}:00Z`);
  const shown = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(guess);
  const get = (t: string) => Number(shown.find((p) => p.type === t)!.value);
  const asLocal = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"));
  return new Date(guess.getTime() - (asLocal - guess.getTime()));
}

export function buildDay(d: DayInput): TimelineItem[] {
  const t = (iso: string) => fmt(iso, d.tz);
  const items: TimelineItem[] = [];
  const a = d.attendance;
  const moments = (d.moments ?? []).map((m): TimelineItem => ({ at: m.at, kind: "moment", title: m.caption ? `Moment: ${m.caption}` : "A Moment", lines: [], tone: "ok", image: m.image, momentId: m.momentId }));
  if (!a?.sign_in_at) {
    if (d.excusedReason) items.push({ at: `${d.date}T07:00:00Z`, kind: "absent", title: `Not in school: ${d.excusedReason}`, lines: [], tone: "info" });
    // A Moment still shows on a day without a gate tap (a forgotten card).
    return [...items, ...moments].sort((x, y) => Date.parse(x.at) - Date.parse(y.at));
  }
  items.push({ at: a.sign_in_at, kind: "arrived", title: `Arrived ${t(a.sign_in_at)}${a.late ? " (late)" : ""}`, lines: [], tone: a.late ? "warn" : "ok" });

  const inSchool = (iso: string) => Date.parse(iso) >= Date.parse(a.sign_in_at!) && (!a.sign_out_at || Date.parse(iso) < Date.parse(a.sign_out_at));
  for (const l of d.lessons) {
    const mine = d.taps.filter((x) => x.lessonId === l.id);
    const absent = mine.some((x) => x.source === "teacher" && x.reason === "absent");
    const here = mine.some((x) => x.source === "tap" || (x.reason !== "absent" && x.reason !== null));
    const lines: string[] = [];
    for (const o of d.outings.filter((x) => x.lessonId === l.id)) {
      lines.push(`${OUT_LABEL[o.reason]} ${t(o.leftAt)}–${o.backAt ? t(o.backAt) : "not back by the end of the lesson"}`);
    }
    for (const m of mine.filter((x) => x.source === "teacher" && x.reason && x.reason !== "with_me" && x.reason !== "absent")) {
      lines.push(`Marked ${MARK_LABEL[m.reason as TeacherMark]?.toLowerCase() ?? m.reason} by the teacher`);
    }
    const note = d.notes.get(l.id);
    if (note) lines.push(`Teacher's note: ${note}`);
    let status: string;
    let tone: TimelineItem["tone"] = "ok";
    if (here && !absent) status = "in class";
    else if (!l.readerUsed) status = "";
    else if (!inSchool(l.startedAt)) continue; // before they arrived or after they left: not a missed lesson
    else if (!l.endedAt && !absent) status = "not tapped in yet";
    else { status = "missed"; tone = "warn"; }
    items.push({ at: l.startedAt, kind: "lesson", title: `${l.subject}${l.teacher ? ` with ${l.teacher}` : ""}, ${t(l.startedAt)}${status ? `: ${status}` : ""}`, lines, tone });
  }

  for (const p of d.purchases) {
    items.push({ at: p.at, kind: "purchase", title: `Bought ${itemsText(p.items)}, ${formatKobo(p.totalKobo)}, ${t(p.at)}`, lines: p.vendor ? [p.vendor] : [], tone: "ok" });
  }
  if (d.lunchEnd) {
    const end = localMoment(d.date, d.lunchEnd, d.tz);
    const ate = d.purchases.some((p) => Date.parse(p.at) <= end.getTime() && Date.parse(p.at) >= Date.parse(a.sign_in_at!));
    if (!ate && d.now.getTime() >= end.getTime() && inSchool(end.toISOString())) {
      items.push({ at: end.toISOString(), kind: "no_lunch", title: "No purchase at lunch", lines: [], tone: "info" });
    }
  }
  for (const v of d.sickBay) {
    const out = v.leftAt ? `–${t(v.leftAt)}${v.outcome === "back_to_class" ? ", back to class" : v.outcome === "home" ? ", went home" : ""}` : ", still there";
    items.push({ at: v.cameAt, kind: "sick_bay", title: `Sick bay ${t(v.cameAt)}${out}`, lines: v.note ? [`Nurse's note: ${v.note}`] : [], tone: "info" });
  }
  items.push(...moments);
  for (const q of d.quizzes ?? []) items.push({ at: q.at, kind: "quiz", title: `Quiz: ${q.subject}${q.topic ? ` · ${q.topic}` : ""}, ${q.score}/${q.total}`, lines: [], tone: "ok" });
  if (a.sign_out_at) {
    const how = d.transport === "bus" ? "Left on the bus" : a.picked_up_by ? `Picked up by ${a.picked_up_by}` : "Left";
    items.push({ at: a.sign_out_at, kind: "left", title: `${how} ${t(a.sign_out_at)}`, lines: [], tone: "ok" });
  }
  return items.sort((x, y) => Date.parse(x.at) - Date.parse(y.at));
}

/** One WhatsApp line for "TODAY": "Ada today: arrived 7:42 AM; Maths: in class; …". No line breaks. */
export function daySummary(first: string, items: TimelineItem[]): string {
  if (!items.length) return `${first} hasn't tapped in at school today.`;
  const parts = items.map((i) => {
    if (i.kind === "lesson") return i.title.replace(/ with [^,]+,/, ",");
    if (i.kind === "moment") return "a new Moment";
    return i.title.charAt(0).toLowerCase() + i.title.slice(1);
  });
  const still = items.some((i) => i.kind === "left") ? "" : "; still in school";
  return `${first} today: ${parts.join("; ")}${still}.`.replace(/\s+/g, " ");
}
