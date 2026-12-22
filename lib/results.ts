/**
 * Results and report cards: score parts, the grade scale, totals, positions and the report card itself.
 * Pure (no database), so pages, actions and the tests share it. The database checks scores again and totals them.
 */
import { z } from "zod";

export type ResultPart = { key: string; name: string; max: number };
export type GradeBand = { min: number; grade: string; remark: string };
export type ResultSettings = {
  parts: ResultPart[]; grades: GradeBand[]; showPosition: boolean; headTitle: string; holdForFees: boolean;
  traitsOn: boolean; traits: string[];
};

export const DEFAULT_PARTS: ResultPart[] = [
  { key: "ca1", name: "CA 1", max: 20 }, { key: "ca2", name: "CA 2", max: 20 }, { key: "exam", name: "Exam", max: 60 },
];
export const DEFAULT_GRADES: GradeBand[] = [
  { min: 70, grade: "A", remark: "Excellent" }, { min: 60, grade: "B", remark: "Very good" }, { min: 50, grade: "C", remark: "Good" },
  { min: 45, grade: "D", remark: "Fair" }, { min: 40, grade: "E", remark: "Pass" }, { min: 0, grade: "F", remark: "Fail" },
];
export const DEFAULT_TRAITS = ["Punctuality", "Neatness", "Politeness", "Attentiveness", "Relationship with others", "Handwriting", "Sports", "Creativity"];
export const DEFAULT_SETTINGS: ResultSettings = {
  parts: DEFAULT_PARTS, grades: DEFAULT_GRADES, showPosition: false, headTitle: "Principal", holdForFees: false, traitsOn: false, traits: DEFAULT_TRAITS,
};
export const TRAIT_SCALE: Record<number, string> = { 5: "Excellent", 4: "Very good", 3: "Good", 2: "Fair", 1: "Poor" };
export const HEAD_TITLES = ["Principal", "Head teacher", "Head of school", "Director", "Proprietor"] as const;
export const MAX_COMMENT = 400;

// ------------------------------------------------------------------ settings

/** A short, stable key for a part name ("CA 1" → "ca_1"), unique among those already used. */
export function partKey(name: string, used: Set<string>): string {
  const base = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 10) || "part";
  let key = base, n = 2;
  while (used.has(key)) key = `${base.slice(0, 9)}${n++}`.slice(0, 12);
  used.add(key);
  return key;
}

export const partsSchema = z.array(z.object({
  key: z.string().regex(/^[a-z0-9_]{1,12}$/),
  name: z.string().trim().min(1, "Give each part a name.").max(20, "Keep part names short (20 characters)."),
  max: z.number().int("Use whole numbers.").min(1, "Each part needs at least 1 mark.").max(100),
})).min(1, "Add at least one part.").max(6, "At most 6 parts.")
  .refine((p) => new Set(p.map((x) => x.key)).size === p.length, "Two parts have the same name.")
  .superRefine((p, ctx) => {
    const sum = p.reduce((s, x) => s + x.max, 0);
    if (sum !== 100) ctx.addIssue({ code: "custom", message: `The parts add up to ${sum}. They must add up to 100.` });
  });

export const gradesSchema = z.array(z.object({
  min: z.number().int("Use whole numbers.").min(0).max(100),
  grade: z.string().trim().min(1, "Give each band a grade.").max(3, "Grades are up to 3 characters (A1, B+...)."),
  remark: z.string().trim().max(30, "Keep remarks short (30 characters)."),
})).min(2, "Add at least two grades.").max(12, "At most 12 grades.")
  .refine((g) => g.every((b, i) => i === 0 || b.min < g[i - 1].min), "List the grades from highest to lowest, each starting lower than the one above.")
  .refine((g) => g.length > 0 && g[g.length - 1].min === 0, "The lowest grade must start at 0.");

export const traitsSchema = z.array(z.string().trim().min(2, "Each rating needs a name.").max(30)).max(12, "At most 12 ratings.")
  .refine((t) => new Set(t.map((x) => x.toLowerCase())).size === t.length, "Two ratings have the same name.");

/** Reads a stored settings row (or none) into settings, falling back to the defaults. */
export function toSettings(row: Record<string, unknown> | null | undefined): ResultSettings {
  if (!row) return DEFAULT_SETTINGS;
  const parts = partsSchema.safeParse(row.parts), grades = gradesSchema.safeParse(row.grades), traits = traitsSchema.safeParse(row.traits);
  return {
    parts: parts.success ? parts.data : DEFAULT_PARTS,
    grades: grades.success ? grades.data : DEFAULT_GRADES,
    showPosition: row.show_position === true,
    headTitle: typeof row.head_title === "string" && row.head_title.trim() ? row.head_title : "Principal",
    holdForFees: row.hold_for_fees === true,
    traitsOn: row.traits_on === true,
    traits: traits.success ? traits.data : DEFAULT_TRAITS,
  };
}

// ------------------------------------------------------------------ scores

/** A typed score: blank is "not entered"; otherwise 0 to the part's maximum, at most one decimal place. */
export function parseScore(raw: string, max: number): { ok: true; value: number | null } | { ok: false; error: string } {
  const s = raw.trim();
  if (!s) return { ok: true, value: null };
  if (!/^\d{1,3}(\.\d)?$/.test(s)) return { ok: false, error: "Use a number, with at most one decimal place." };
  const v = Number(s);
  if (v > max) return { ok: false, error: `The most is ${max}.` };
  return { ok: true, value: v };
}

export type Scores = Record<string, number>;

/** The total of the parts given (null when none are). Rounded to one decimal place, like the database. */
export function totalOf(scores: Scores | null | undefined, parts: ResultPart[]): number | null {
  if (!scores) return null;
  let sum = 0, any = false;
  for (const p of parts) {
    const v = scores[p.key];
    if (typeof v === "number" && Number.isFinite(v)) { sum += v; any = true; }
  }
  return any ? Math.round(sum * 10) / 10 : null;
}

export function gradeFor(total: number | null, grades: GradeBand[]): GradeBand | null {
  if (total == null) return null;
  return grades.find((g) => total >= g.min) ?? grades[grades.length - 1] ?? null;
}

/** Standard competition ranking: equal averages share a position, and the next one skips (1, 1, 3). */
export function positions(rows: { id: string; average: number | null }[]): Map<string, number> {
  const ranked = rows.filter((r) => r.average != null).sort((a, b) => (b.average as number) - (a.average as number));
  const out = new Map<string, number>();
  ranked.forEach((r, i) => out.set(r.id, i > 0 && ranked[i - 1].average === r.average ? out.get(ranked[i - 1].id)! : i + 1));
  return out;
}

export function ordinal(n: number): string {
  const s = n % 100;
  if (s >= 11 && s <= 13) return `${n}th`;
  return `${n}${({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th"}`;
}

/** A test score scaled to a part's maximum, to one decimal place (14 of 20 into CA 1 out of 10 → 7). */
export function scaleScore(score: number, total: number, max: number): number {
  if (total <= 0) return 0;
  return Math.min(max, Math.round((score / total) * max * 10) / 10);
}

const round1 = (n: number) => Math.round(n * 10) / 10;

// ------------------------------------------------------------------ the report card

export type CardSheet = { id: string; subject: string; parts: ResultPart[] };
export type CardScore = { sheet_id: string; student_id: string; scores: Scores; total: number | null };
export type CardSubject = {
  subject: string; parts: ResultPart[]; scores: Scores; total: number | null; grade: string | null; remark: string | null;
  classAverage: number | null; highest: number | null; lowest: number | null;
};
export type Card = {
  studentId: string; subjects: CardSubject[]; totalScore: number | null; average: number | null;
  grade: string | null; position: number | null; classSize: number;
};

/** Every student's card for one class and term: their subjects in order, class figures, average and position. */
export function buildCards(o: { students: { id: string }[]; sheets: CardSheet[]; scores: CardScore[]; grades: GradeBand[] }): Map<string, Card> {
  const bySheet = new Map<string, CardScore[]>();
  for (const s of o.scores) bySheet.set(s.sheet_id, [...(bySheet.get(s.sheet_id) ?? []), s]);
  const stats = new Map<string, { avg: number | null; hi: number | null; lo: number | null }>();
  for (const sh of o.sheets) {
    const totals = (bySheet.get(sh.id) ?? []).map((s) => totalOf(s.scores, sh.parts)).filter((t): t is number => t != null);
    stats.set(sh.id, totals.length ? { avg: round1(totals.reduce((a, b) => a + b, 0) / totals.length), hi: Math.max(...totals), lo: Math.min(...totals) } : { avg: null, hi: null, lo: null });
  }
  const sheets = [...o.sheets].sort((a, b) => a.subject.localeCompare(b.subject));
  const cards = new Map<string, Card>();
  for (const st of o.students) {
    const subjects: CardSubject[] = [];
    for (const sh of sheets) {
      const row = (bySheet.get(sh.id) ?? []).find((s) => s.student_id === st.id);
      if (!row) continue;
      const total = totalOf(row.scores, sh.parts);
      if (total == null) continue;
      const g = gradeFor(total, o.grades), s = stats.get(sh.id)!;
      subjects.push({ subject: sh.subject, parts: sh.parts, scores: row.scores, total, grade: g?.grade ?? null, remark: g?.remark ?? null, classAverage: s.avg, highest: s.hi, lowest: s.lo });
    }
    const totals = subjects.map((s) => s.total as number);
    const totalScore = totals.length ? round1(totals.reduce((a, b) => a + b, 0)) : null;
    const average = totals.length ? round1(totalScore! / totals.length) : null;
    cards.set(st.id, { studentId: st.id, subjects, totalScore, average, grade: gradeFor(average, o.grades)?.grade ?? null, position: null, classSize: 0 });
  }
  const pos = positions([...cards.values()].map((c) => ({ id: c.studentId, average: c.average })));
  const size = [...cards.values()].filter((c) => c.average != null).length;
  for (const c of cards.values()) { c.position = pos.get(c.studentId) ?? null; c.classSize = size; }
  return cards;
}

/** The columns a card's table needs: every part used, in order, by key. */
export function cardColumns(subjects: { parts: ResultPart[] }[]): ResultPart[] {
  const seen = new Map<string, ResultPart>();
  for (const s of subjects) for (const p of s.parts) if (!seen.has(p.key)) seen.set(p.key, p);
  return [...seen.values()];
}

// ------------------------------------------------------------------ Excel

/** Score sheet rows read from Excel (header → cell text), matched to students by admission number. */
export function scoreRowsFromSheet(
  rows: { row: number; values: Record<string, string> }[],
  parts: ResultPart[],
  students: { id: string; admission_no: string | null }[],
): { updates: { studentId: string; scores: Scores }[]; errors: string[] } {
  const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, "");
  const byAdm = new Map(students.filter((s) => s.admission_no).map((s) => [norm(s.admission_no!), s.id]));
  const updates: { studentId: string; scores: Scores }[] = [], errors: string[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    const values = new Map(Object.entries(r.values).map(([k, v]) => [norm(k), v]));
    const adm = values.get("admissionno") ?? values.get("admissionnumber") ?? "";
    if (!adm.trim()) continue;
    const studentId = byAdm.get(norm(adm));
    if (!studentId) { errors.push(`Row ${r.row}: admission number ${adm} isn't in this class.`); continue; }
    if (seen.has(studentId)) { errors.push(`Row ${r.row}: admission number ${adm} appears twice.`); continue; }
    seen.add(studentId);
    const scores: Scores = {};
    let bad = false;
    for (const p of parts) {
      const raw = values.get(norm(p.name));
      if (raw == null) continue;
      const v = parseScore(raw, p.max);
      if (!v.ok) { errors.push(`Row ${r.row}, ${p.name}: ${v.error}`); bad = true; break; }
      if (v.value != null) scores[p.key] = v.value;
    }
    if (!bad) updates.push({ studentId, scores });
  }
  return { updates, errors };
}

export const CLASS_STATUS_LABEL = { open: "Collecting scores", ready: "Ready to publish", published: "Published" } as const;
export type ClassStatus = keyof typeof CLASS_STATUS_LABEL;
export const CLASS_TONE: Record<ClassStatus, string> = {
  open: "bg-muted text-muted-foreground", ready: "bg-amber-100 text-amber-900", published: "bg-emerald-100 text-emerald-900",
};
