"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { toast } from "sonner";
import { ScanText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SelectField } from "@/components/forms/field";
import { SheetReview, type Checked } from "../../../timetable/sheet-import";
import { importReadWeeks } from "../../../scheme/actions";
import { readSchemeDocument, readTimetableDocument, type SchemeRead } from "../../read-actions";

type Opt = { id: string; name: string };

function ReadButton({ busy, onClick, label }: { busy: boolean; onClick: () => void; label: string }) {
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button type="button" onClick={onClick} disabled={busy}><ScanText className="size-4" aria-hidden /> {busy ? "Reading… this can take a minute" : label}</Button>
      {!busy && <span className="text-sm text-muted-foreground">Nothing is saved until you check the draft and press Save.</span>}
    </div>
  );
}
const Failed = ({ text }: { text: string }) => <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800">{text}</p>;

/** Claude reads the class timetable into the same draft as the Excel import; the person checks it and saves. */
export function ReadTimetable({ docId, classId, className, week, weekLabel, subjects }: {
  docId: string; classId: string; className: string; week: string; weekLabel: string; subjects: Opt[];
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Checked | null>(null);
  const [saved, setSaved] = useState(false);
  const read = () => {
    setBusy(true); setError(null); setResult(null); setSaved(false);
    readTimetableDocument(docId, week)
      .then((r) => { if (r.ok) setResult(r); else setError(r.error); })
      .catch(() => setError("Couldn't read it this time. Please try again."))
      .finally(() => setBusy(false));
  };
  return (
    <section className="surface space-y-4 rounded-xl p-5" aria-label="Read the timetable">
      <p className="text-sm text-ink">TapIn reads {className}&apos;s lessons from the document and matches them to your periods and subjects. You check the draft before anything changes.</p>
      {!result && <ReadButton busy={busy} onClick={read} label={`Read ${className}'s timetable`} />}
      {error && <Failed text={error} />}
      {result && <SheetReview result={result} classId={classId} className={className} week={week} weekLabel={weekLabel} subjects={subjects}
        onDone={(ok) => { setResult(null); setSaved(ok); }} />}
      {saved && <p className="text-sm text-ink">Saved. <Link href={`/timetable?class=${classId}&week=${week}`} className="font-medium text-brand underline-offset-2 hover:underline">See {className}&apos;s timetable</Link></p>}
    </section>
  );
}

/** Claude reads the scheme's weeks; the person checks them, chooses whether to replace filled weeks, and saves. */
export function ReadScheme({ docId, classId, subjectId, className, subjectName, terms, defaultTerm }: {
  docId: string; classId: string; subjectId: string; className: string; subjectName: string; terms: Opt[]; defaultTerm: string;
}) {
  const [term, setTerm] = useState(defaultTerm);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Extract<SchemeRead, { ok: true }> | null>(null);
  const [replace, setReplace] = useState(false);
  const [saving, startSave] = useTransition();
  const [savedId, setSavedId] = useState<string | null>(null);

  const read = () => {
    setBusy(true); setError(null); setResult(null); setSavedId(null); setReplace(false);
    readSchemeDocument(docId, term)
      .then((r) => { if (r.ok) setResult(r); else setError(r.error); })
      .catch(() => setError("Couldn't read it this time. Please try again."))
      .finally(() => setBusy(false));
  };
  const filled = new Set(result?.filled ?? []);
  const kept = result ? result.weeks.filter((w) => filled.has(w.week_no)).length : 0;
  const toSave = result ? (replace ? result.weeks.length : result.weeks.length - kept) : 0;
  const save = () => startSave(async () => {
    if (!result) return;
    const r = await importReadWeeks({ term_id: term, class_id: classId, subject_id: subjectId, replace, weeks: result.weeks });
    if (r.ok) { toast.success(r.ok); setResult(null); setSavedId(r.schemeId ?? null); }
    else toast.error(r.errors?._form ?? "Could not save. Please try again.");
  });

  return (
    <section className="surface space-y-4 rounded-xl p-5" aria-label="Read the scheme of work">
      <p className="text-sm text-ink">TapIn reads the weeks of {subjectName} for {className} from the document. You check them before anything is saved.</p>
      <div className="max-w-xs">
        <SelectField id="read-term" name="term" label="Term" value={term} onChange={(e) => { setTerm(e.target.value); setResult(null); }} disabled={busy || saving}>
          {terms.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </SelectField>
      </div>
      {!result && <ReadButton busy={busy} onClick={read} label="Read the weeks" />}
      {error && <Failed text={error} />}

      {result && (
        <div className="space-y-4 border-t border-border pt-4">
          <h3 className="text-sm font-semibold text-ink">{result.weeks.length} week{result.weeks.length === 1 ? "" : "s"} read</h3>
          <ol className="divide-y divide-border rounded-lg border border-border">
            {result.weeks.map((w) => (
              <li key={w.week_no} className="px-3 py-2.5 text-sm">
                <p className="flex flex-wrap items-baseline justify-between gap-x-3">
                  <span className="font-medium text-ink">Week {w.week_no}: {w.topic}</span>
                  {filled.has(w.week_no) && <span className="text-xs text-amber-800">{replace ? "Replaces the week's topic" : "Already has a topic: kept"}</span>}
                </p>
                {w.objectives.length > 0 && (
                  <ul className="mt-1 list-disc space-y-0.5 pl-5 text-muted-foreground">{w.objectives.map((o, i) => <li key={i}>{o}</li>)}</ul>
                )}
                {w.notes && <p className="mt-1 line-clamp-3 whitespace-pre-line text-muted-foreground">{w.notes}</p>}
              </li>
            ))}
          </ol>
          {result.notes.length > 0 && <ul className="space-y-1 text-sm text-amber-800">{result.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
          {kept > 0 && (
            <label className="flex items-center gap-2 text-sm text-ink">
              <input type="checkbox" className="size-4 accent-brand" checked={replace} onChange={(e) => setReplace(e.target.checked)} />
              Replace the {kept} week{kept === 1 ? "" : "s"} that already {kept === 1 ? "has" : "have"} a topic
            </label>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="button" onClick={save} disabled={saving || toSave === 0}>{saving ? "Saving…" : `Save ${toSave} week${toSave === 1 ? "" : "s"} to the scheme`}</Button>
            <Button type="button" variant="ghost" onClick={() => setResult(null)} disabled={saving}>Cancel</Button>
          </div>
        </div>
      )}
      {savedId && <p className="text-sm text-ink">Saved. <Link href={`/scheme/${savedId}`} className="font-medium text-brand underline-offset-2 hover:underline">Open the scheme</Link></p>}
    </section>
  );
}
