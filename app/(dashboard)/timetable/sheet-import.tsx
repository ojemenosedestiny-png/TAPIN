"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Download, FileSpreadsheet, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { selectClass } from "@/components/forms/field";
import { DAYS } from "@/lib/lesson-loop";
import { resolveCells, type CellChoice } from "@/lib/timetable-sheet";
import { applyTimetableSheet, checkTimetableSheet, type SheetCheck } from "./actions";

type Opt = { id: string; name: string };
export type Checked = Extract<SheetCheck, { ok: true }>;

const dayName = (d: number) => DAYS.find((x) => x.day === d)?.name ?? "";

/** Download the class's week as Excel, fill it in, upload it, see what changes, then save. */
export function SheetImport({ classId, className, week, weekLabel, subjects }: {
  classId: string; className: string; week: string; weekLabel: string; subjects: Opt[];
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [checking, setChecking] = useState(false);
  const [fileName, setFileName] = useState("");
  const [result, setResult] = useState<Checked | null>(null);
  const [error, setError] = useState<string | null>(null);

  const check = () => {
    const file = fileRef.current?.files?.[0];
    if (!file) { setError("Choose the filled-in file."); return; }
    const fd = new FormData();
    fd.set("class_id", classId); fd.set("week", week); fd.set("file", file);
    setError(null); setResult(null);
    setChecking(true);
    checkTimetableSheet(fd)
      .then((r) => { if (r.ok) setResult(r); else setError(r.error); })
      .catch(() => setError("Could not read that. Please try again."))
      .finally(() => setChecking(false));
  };
  const reset = (saved: boolean) => {
    setResult(null);
    if (saved) { if (fileRef.current) fileRef.current.value = ""; setFileName(""); }
  };

  return (
    <section className="surface mb-8 rounded-xl p-5" aria-labelledby="sheet-title">
      <h2 id="sheet-title" className="flex items-center gap-2 font-semibold text-ink"><FileSpreadsheet className="size-4 text-brand" aria-hidden /> Fill {className} from Excel</h2>
      <p className="mb-4 text-sm text-muted-foreground">
        Download the sheet, type or pick a subject in each period, then upload it. You&apos;ll see what changes before anything is saved.
      </p>
      <ol className="space-y-4 text-sm">
        <li className="flex items-start gap-3">
          <span className="mt-1 flex size-6 shrink-0 items-center justify-center rounded-full bg-brand-light text-xs font-semibold text-brand">1</span>
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <Button asChild variant="outline" size="sm">
              <a href={`/timetable/template?class=${classId}&week=${week}`}><Download className="size-4" aria-hidden /> Download {className}&apos;s sheet</a>
            </Button>
            <span className="text-muted-foreground">It has this week&apos;s lessons in it already.</span>
          </div>
        </li>
        <li className="flex items-start gap-3">
          <span className="mt-1 flex size-6 shrink-0 items-center justify-center rounded-full bg-brand-light text-xs font-semibold text-brand">2</span>
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
            <label htmlFor={`sheet-${classId}`}
              className="inline-flex h-8 cursor-pointer items-center gap-2 rounded-md border border-border bg-card px-3 text-sm font-medium text-ink hover:bg-muted focus-within:ring-2 focus-within:ring-brand">
              <Upload className="size-4" aria-hidden /> {fileName ? "Choose another file" : "Choose the filled-in sheet"}
              <input id={`sheet-${classId}`} ref={fileRef} type="file" accept=".xlsx,.csv" className="sr-only"
                onChange={(e) => { setFileName(e.currentTarget.files?.[0]?.name ?? ""); setResult(null); setError(null); }} />
            </label>
            {fileName && <span className="min-w-0 truncate text-ink">{fileName}</span>}
            <Button type="button" size="sm" onClick={check} disabled={checking || !fileName}>{checking ? "Reading…" : "Check file"}</Button>
          </div>
        </li>
      </ol>
      {error && <p role="alert" className="mt-4 rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}

      {result && (
        <div className="mt-5 border-t border-border pt-4">
          <SheetReview key={result.cells.map((c) => c.period_id).join()} result={result} classId={classId} className={className}
            week={week} weekLabel={weekLabel} subjects={subjects} onDone={reset} />
        </div>
      )}
    </section>
  );
}

/**
 * The draft of a class's week (from a spreadsheet or a read document): names to map, the periods that will change,
 * notes, and Save. Saving runs the Timetable page's own checks.
 */
export function SheetReview({ result, classId, className, week, weekLabel, subjects, onDone }: {
  result: Checked; classId: string; className: string; week: string; weekLabel: string; subjects: Opt[];
  onDone: (saved: boolean) => void;
}) {
  const router = useRouter();
  const [saving, startSave] = useTransition();
  const [picks, setPicks] = useState<Record<string, string>>({});

  const label = (c: CellChoice | undefined) => !c ? "No lesson" : c === "free" ? "Free period" : subjects.find((s) => s.id === c)?.name ?? "Unknown";
  const plan = resolveCells(result.cells, picks);
  const where = new Map(result.cells.map((c) => [c.period_id, c]));
  const changes = plan.filter((p) => (result.current[p.period_id] ?? "") !== p.choice).map((p) => ({ ...p, cell: where.get(p.period_id)! }));

  const save = () => startSave(async () => {
    const r = await applyTimetableSheet({ class_id: classId, week, cells: plan });
    if (r.ok) { toast.success(r.ok); onDone(true); router.refresh(); }
    else toast.error(r.errors?._form ?? "Could not save. Please try again.");
  });

  return (
    <div className="space-y-4">
      {result.unknown.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold text-ink">Not a subject at your school</h3>
          <p className="text-sm text-muted-foreground">Choose what each one means. &ldquo;Leave out&rdquo; keeps what those periods have now.</p>
          <ul className="space-y-2">
            {result.unknown.map((u) => (
              <li key={u.text} className="grid gap-2 sm:grid-cols-[1fr_16rem] sm:items-center">
                <span className="text-sm text-ink">&ldquo;{u.text}&rdquo; <span className="text-muted-foreground">· {u.count} period{u.count === 1 ? "" : "s"}</span></span>
                <select aria-label={`What “${u.text}” means`} className={selectClass} value={picks[u.text] ?? "skip"}
                  onChange={(e) => setPicks((p) => ({ ...p, [u.text]: e.target.value }))}>
                  <option value="skip">Leave out</option>
                  <option value="free">Free period</option>
                  {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div>
        <h3 className="text-sm font-semibold text-ink">
          {changes.length ? `${changes.length} period${changes.length === 1 ? "" : "s"} will change` : "Nothing will change"}
        </h3>
        <p className="text-sm text-muted-foreground">From the week of {weekLabel}. Teachers come from who teaches each subject to {className}.</p>
        {changes.length > 0 && (
          <ul className="mt-2 divide-y divide-border rounded-lg border border-border">
            {changes.map((c) => (
              <li key={c.period_id} className="flex flex-wrap justify-between gap-x-4 gap-y-0.5 px-3 py-2 text-sm">
                <span className="text-muted-foreground">{dayName(c.cell.day)} · {c.cell.period}</span>
                <span className="text-ink"><span className="text-muted-foreground line-through decoration-1">{label(result.current[c.period_id])}</span> → {label(c.choice)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {result.notes.length > 0 && (
        <ul className="space-y-1 text-sm text-amber-800">{result.notes.map((n) => <li key={n}>{n}</li>)}</ul>
      )}

      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={save} disabled={saving || !changes.length}>{saving ? "Saving…" : "Save to timetable"}</Button>
        <Button type="button" variant="ghost" onClick={() => onDone(false)} disabled={saving}>Cancel</Button>
      </div>
    </div>
  );
}
