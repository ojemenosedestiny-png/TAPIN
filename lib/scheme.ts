/**
 * The scheme of work: term weeks, objectives, links, slides and spreadsheet rows. No database, no server: safe anywhere.
 * termWeek() follows public.term_week() in supabase/migrations/20270117000001_scheme_of_work.sql.
 */

export type Term = { starts_on: string; ends_on: string; break_starts: string | null; break_ends: string | null };
export type SchemeStatus = "draft" | "submitted" | "approved";
export type Coverage = "full" | "partial" | "none";

export const MAX_WEEKS = 20;
export const MAX_OBJECTIVES = 12;
export const MAX_NOTES = 20_000;
export const MAX_RESOURCE_BYTES = 20 * 1024 * 1024;

export const STATUS_LABEL: Record<SchemeStatus, string> = { draft: "Draft", submitted: "Waiting for approval", approved: "Approved" };

/** File types a week's resources may be, by extension (the storage bucket refuses anything else). */
export const RESOURCE_TYPES: Record<string, string> = {
  pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", mp4: "video/mp4", mp3: "audio/mpeg",
};
export const RESOURCE_ACCEPT = ".pdf,.jpg,.jpeg,.png,.webp,.mp4,.mp3";

const DAY = 86_400_000;
const toDay = (iso: string) => Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);
/** The Monday on or before a date, in days since 1970. */
const monday = (t: number) => t - ((new Date(t).getUTCDay() + 6) % 7) * DAY;

/**
 * The term week a date (YYYY-MM-DD) falls in. Week 1 is the week (Monday to Sunday) the term starts in. A week the
 * mid-term break covers from Monday to Friday isn't counted (nor its weekend). Outside the term or in the break: null.
 */
export function termWeek(term: Term, date: string): number | null {
  const d = toDay(date), s = toDay(term.starts_on), e = toDay(term.ends_on);
  if (!Number.isFinite(d) || d < s || d > e) return null;
  const bs = term.break_starts ? toDay(term.break_starts) : null;
  const be = term.break_ends ? toDay(term.break_ends) : null;
  if (bs !== null && be !== null && d >= bs && d <= be) return null;
  let week = Math.round((monday(d) - monday(s)) / (7 * DAY)) + 1;
  if (bs !== null && be !== null) {
    for (let m = monday(bs); m <= be; m += 7 * DAY) {
      if (m < bs || m + 4 * DAY > be) continue; // not a full week of break
      if (m === monday(d)) return null; // the weekend of a full break week
      if (m < monday(d)) week--;
    }
  }
  return week;
}

/** How many teaching weeks a term has (at least 1, at most MAX_WEEKS). */
export function weeksInTerm(term: Term): number {
  return Math.min(MAX_WEEKS, Math.max(1, termWeek(term, term.ends_on) ?? 1));
}

/** The Monday of a term week, for "Week 3 · from 18 Jan". Null when the week is past the term's end. */
export function weekStarts(term: Term, week: number): string | null {
  // The first day of each calendar week that is in the term and not in the break.
  for (let t = monday(toDay(term.starts_on)); t <= toDay(term.ends_on); t += 7 * DAY) {
    for (let d = t; d < t + 7 * DAY; d += DAY) {
      const iso = new Date(d).toISOString().slice(0, 10);
      const w = termWeek(term, iso);
      if (w === null) continue;
      if (w === week) return iso;
      break;
    }
  }
  return null;
}

/** "One per line" (or separated by semicolons), bullets and numbers removed. */
export function parseObjectives(text: string): string[] {
  return text
    .split(/\r?\n|;/)
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").replace(/\s+/g, " ").trim())
    .filter((l) => l.length > 0)
    .map((l) => l.slice(0, 300))
    .slice(0, MAX_OBJECTIVES);
}

/** A web link a teacher pasted, as a safe https address, or null. "youtube.com/…" gets https:// added. */
export function cleanLink(raw: string): string | null {
  const t = raw.trim();
  if (!t || t.length > 500 || /\s/.test(t)) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(t) ? t : `https://${t}`;
  try {
    const u = new URL(withScheme);
    if (u.protocol !== "https:" || !u.hostname.includes(".") || u.username || u.password) return null;
    return u.href.length <= 500 ? u.href : null;
  } catch {
    return null;
  }
}

/** A file's type from its name, if it is one a week may hold. */
export function resourceMime(fileName: string): string | null {
  const ext = fileName.toLowerCase().split(".").pop() ?? "";
  return RESOURCE_TYPES[ext] ?? null;
}

export type Slide = { title: string; body: string };

/** Lesson notes as board slides: each "# " or "## " heading starts one. Notes with no headings are one slide. */
export function splitSlides(notes: string, topic = ""): Slide[] {
  const slides: Slide[] = [];
  let cur: (Slide & { heading: boolean }) | null = null;
  for (const line of notes.replace(/\r\n/g, "\n").split("\n")) {
    const h = /^#{1,2}\s+(.+)$/.exec(line.trim());
    if (h) {
      if (cur) slides.push(cur);
      cur = { title: h[1].trim(), body: "", heading: true };
    } else {
      cur ??= { title: topic, body: "", heading: false };
      cur.body += (cur.body ? "\n" : "") + line;
    }
  }
  if (cur) slides.push(cur);
  // A heading makes a slide even with nothing under it; text before the first heading only if there is some.
  return (slides as (Slide & { heading: boolean })[])
    .map((s) => ({ title: s.title, body: s.body.trim(), heading: s.heading }))
    .filter((s) => s.heading || s.body)
    .map(({ title, body }) => ({ title, body }));
}

// ------------------------------------------------------------------ a whole term from a spreadsheet

export type SheetWeek = { week_no: number; topic: string; objectives: string[]; notes: string };
export type SheetResult = { weeks: SheetWeek[]; problems: { row: number; message: string }[] };

const HEADERS: Record<string, keyof SheetWeek> = {
  week: "week_no", "week no": "week_no", "week number": "week_no", wk: "week_no",
  topic: "topic", title: "topic",
  objectives: "objectives", objective: "objectives", "learning objectives": "objectives",
  notes: "notes", "lesson notes": "notes", note: "notes",
};

/** Rows of a CSV or the first Excel sheet: row 1 is the headers (Week, Topic, Objectives, Notes). */
export function parseSchemeSheet(grid: string[][], maxWeek = MAX_WEEKS): SheetResult {
  const problems: SheetResult["problems"] = [];
  const header = (grid[0] ?? []).map((h) => HEADERS[h.trim().toLowerCase()] ?? null);
  if (!header.includes("week_no") || !header.includes("topic")) {
    return { weeks: [], problems: [{ row: 1, message: "Row 1 needs the headers Week and Topic (and Objectives and Notes if you have them)." }] };
  }
  const seen = new Map<number, number>();
  const weeks: SheetWeek[] = [];
  grid.slice(1).forEach((cells, i) => {
    const row = i + 2;
    const get = (k: keyof SheetWeek) => { const at = header.indexOf(k); return at < 0 ? "" : (cells[at] ?? "").trim(); };
    if (cells.every((c) => !c?.trim())) return;
    const weekRaw = get("week_no").replace(/^week\s*/i, "");
    const week = /^\d{1,2}$/.test(weekRaw) ? Number(weekRaw) : NaN;
    const topic = get("topic").replace(/\s+/g, " ");
    if (!Number.isInteger(week) || week < 1 || week > maxWeek) return problems.push({ row, message: `Week must be a number from 1 to ${maxWeek}.` });
    if (topic.length < 2 || topic.length > 200) return problems.push({ row, message: "Topic must be 2 to 200 characters." });
    if (seen.has(week)) return problems.push({ row, message: `Week ${week} is already on row ${seen.get(week)}.` });
    const notes = get("notes");
    if (notes.length > MAX_NOTES) return problems.push({ row, message: "Notes are too long." });
    seen.set(week, row);
    weeks.push({ week_no: week, topic, objectives: parseObjectives(get("objectives")), notes });
  });
  weeks.sort((a, b) => a.week_no - b.week_no);
  return { weeks, problems };
}

/** A CSV file as rows of cells (quotes, commas and new lines inside quotes handled). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell); rows.push(row); row = []; cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
