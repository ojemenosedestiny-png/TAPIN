/**
 * A class's week as a spreadsheet: one row per period name, one column per day. Pure (no server code), so the
 * layout, the reading and the matching are unit-tested and the same on both sides.
 *
 * The template TapIn hands out is filled in with the class's current timetable. Reading it back is forgiving:
 * headers may be "Mon" or "Monday", periods are matched by name, subjects by name ignoring case and punctuation,
 * and "Free" marks a free period. An empty cell clears the lesson.
 */
import { DAYS } from "@/lib/lesson-loop";

export type SheetPeriod = { id: string; day: number; name: string; starts_at: string; ends_at: string; kind: string };
export type SheetSubject = { id: string; name: string };

/** What a cell asks for: nothing, a free period, or a subject. */
export type CellChoice = "" | "free" | string;

export type SheetRow = { key: string; name: string; time: string; cells: Record<number, SheetPeriod | null> };
export type SheetLayout = { days: { day: number; name: string }[]; rows: SheetRow[] };

const squash = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "");
const hm = (t: string) => t.slice(0, 5);
export const FREE_WORDS = new Set(["free", "freeperiod", "nolesson", "study", "privatestudy"]);
export const MAX_SHEET_ROWS = 40;
const DASHES = new Set(["-", "–", "—"]);

/** Rows: the school's period names in the order of the day, columns: the days that have periods (Mon–Fri at least). */
export function sheetLayout(periods: SheetPeriod[]): SheetLayout {
  const days = DAYS.filter((d) => d.day <= 5 || periods.some((p) => p.day === d.day)).map((d) => ({ day: d.day, name: d.name }));
  const byKey = new Map<string, SheetRow & { first: string }>();
  for (const p of [...periods].sort((a, b) => a.starts_at.localeCompare(b.starts_at) || a.day - b.day)) {
    const key = squash(p.name) || p.id;
    let row = byKey.get(key);
    if (!row) {
      row = { key, name: p.name.trim(), time: `${hm(p.starts_at)}–${hm(p.ends_at)}`, first: p.starts_at, cells: {} };
      byKey.set(key, row);
    }
    if (!row.cells[p.day]) row.cells[p.day] = p;
  }
  const rows = [...byKey.values()].sort((a, b) => a.first.localeCompare(b.first)).map((r) => ({ key: r.key, name: r.name, time: r.time, cells: r.cells }));
  // When a period name runs at different times on different days, the Time column says "varies".
  for (const r of rows) {
    const times = new Set(Object.values(r.cells).filter(Boolean).map((p) => `${hm(p!.starts_at)}–${hm(p!.ends_at)}`));
    if (times.size > 1) r.time = "varies";
  }
  for (const r of rows) for (const d of days) if (!(d.day in r.cells)) r.cells[d.day] = null;
  return { days, rows };
}

/** The text a cell shows in the template for what the class has now. */
export function cellText(choice: CellChoice | undefined, subjects: SheetSubject[]): string {
  if (!choice) return "";
  if (choice === "free") return "Free";
  return subjects.find((s) => s.id === choice)?.name ?? "";
}

/** A subject by name: exact (ignoring case and punctuation), else the one subject the text starts or is started by. */
export function matchSubject(text: string, subjects: SheetSubject[]): SheetSubject | null {
  const t = squash(text);
  if (!t) return null;
  const exact = subjects.filter((s) => squash(s.name) === t);
  if (exact.length === 1) return exact[0]!;
  if (t.length < 4) return null;
  const near = subjects.filter((s) => { const n = squash(s.name); return n.length >= 4 && (n.startsWith(t) || t.startsWith(n)); });
  return near.length === 1 ? near[0]! : null;
}

/** What a non-empty cell asks for: "free", a subject id, or null for a name TapIn doesn't know. */
export function choiceFor(text: string, subjects: SheetSubject[]): CellChoice | null {
  if (FREE_WORDS.has(squash(text))) return "free";
  return matchSubject(text, subjects)?.id ?? null;
}

export type ReadCell = { period_id: string; day: number; period: string; text: string; choice: CellChoice | null };
export type ReadResult = {
  /** Every lesson period the sheet covers, with what it asks for (choice null: a subject TapIn doesn't know). */
  cells: ReadCell[];
  /** Short, plain notes about anything that was skipped. */
  notes: string[];
};

/** A day number from "Mon", "Monday", "monday" …; null when it isn't a day. */
export const dayOf = (header: string): number | null => {
  const h = squash(header);
  if (h.length < 3) return null;
  const d = DAYS.find((x) => squash(x.name) === h || squash(x.short) === h || squash(x.name).startsWith(h));
  return d?.day ?? null;
};

/**
 * Reads a filled-in sheet against the layout. The header row is the first row that names at least two days; the
 * period's name is in the first column. Returns a string when the sheet can't be read at all.
 */
export function readTimetableSheet(grid: string[][], layout: SheetLayout, subjects: SheetSubject[]): ReadResult | string {
  const headerAt = grid.findIndex((r) => r.filter((c) => dayOf(c ?? "") != null).length >= 2);
  if (headerAt < 0) return "Couldn't find the row with the days (Monday, Tuesday, …). Download the template and fill that in.";
  const header = grid[headerAt]!;
  const dayCols = new Map<number, number>();
  header.forEach((c, i) => { const d = dayOf(c ?? ""); if (d != null && !dayCols.has(d)) dayCols.set(d, i); });
  const body = grid.slice(headerAt + 1).filter((r) => r.some((c) => (c ?? "").trim()));
  if (body.length > MAX_SHEET_ROWS) return "That's more rows than a school day has periods.";

  const rowsByKey = new Map(layout.rows.map((r) => [r.key, r]));
  const cells = new Map<string, ReadCell>();
  const notes: string[] = [];
  const unknownRows: string[] = [];
  let noSuchPeriod = 0, onBreak = 0;

  for (const line of body) {
    const name = (line[0] ?? "").trim();
    const row = rowsByKey.get(squash(name));
    if (!row) { if (name) unknownRows.push(name); continue; }
    for (const [day, col] of dayCols) {
      const raw = (line[col] ?? "").trim();
      const text = DASHES.has(raw) ? "" : raw;
      const p = row.cells[day];
      if (!p) { if (text) noSuchPeriod++; continue; }
      if (p.kind !== "lesson") { if (text && !/^break$/i.test(text)) onBreak++; continue; }
      const choice = text ? choiceFor(text, subjects) : "";
      cells.set(p.id, { period_id: p.id, day, period: row.name, text, choice });
    }
  }
  if (unknownRows.length) notes.push(`Skipped ${unknownRows.length === 1 ? "a row" : `${unknownRows.length} rows`} with a period TapIn doesn't have: ${unknownRows.slice(0, 4).join(", ")}${unknownRows.length > 4 ? ", …" : ""}. Add the period first, or use the period's name from the template.`);
  if (noSuchPeriod) notes.push(`Skipped ${noSuchPeriod} cell${noSuchPeriod === 1 ? "" : "s"} on a day without that period.`);
  if (onBreak) notes.push(`Skipped ${onBreak} cell${onBreak === 1 ? "" : "s"} written in a break.`);
  if (!cells.size) return notes[0] ?? "No lessons found under the days.";
  const order = (c: ReadCell) => layout.rows.findIndex((r) => r.cells[c.day]?.id === c.period_id) * 10 + c.day;
  return { cells: [...cells.values()].sort((a, b) => order(a) - order(b)), notes };
}

/** The cells with the names of subjects TapIn doesn't know, each with how many cells use it. */
export function unknownNames(cells: ReadCell[]): { text: string; count: number }[] {
  const m = new Map<string, { text: string; count: number }>();
  for (const c of cells) if (c.choice === null) {
    const k = squash(c.text);
    const e = m.get(k);
    if (e) e.count++; else m.set(k, { text: c.text, count: 1 });
  }
  return [...m.values()];
}

/**
 * Applies the choices made for unknown names (by name, ignoring case: a subject id, "free", or "skip") and drops
 * cells still unknown or skipped; skipped cells keep what the class has now.
 */
export function resolveCells(cells: ReadCell[], picks: Record<string, string | undefined>): { period_id: string; choice: CellChoice }[] {
  const byName = new Map(Object.entries(picks).map(([k, v]) => [squash(k), v]));
  const out: { period_id: string; choice: CellChoice }[] = [];
  for (const c of cells) {
    const choice = c.choice ?? byName.get(squash(c.text));
    if (choice === undefined || choice === null || choice === "skip" || (c.choice === null && choice === "")) continue;
    out.push({ period_id: c.period_id, choice });
  }
  return out;
}
