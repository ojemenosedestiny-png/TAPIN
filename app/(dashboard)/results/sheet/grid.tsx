"use client";

import { useActionState, useMemo, useRef, useState } from "react";
import { Download, Lock, Save, Send, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmAction } from "@/components/forms/confirm-action";
import { FormError, useActionFeedback, type ActionState } from "@/components/forms/field";
import { gradeFor, parseScore, type GradeBand, type ResultPart } from "@/lib/results";
import { importScoresAction, reopenSheetAction, saveSheetAction } from "../actions";
import { cn } from "@/lib/utils";

type Student = { id: string; name: string; admission_no: string | null };
type Ids = { term_id: string; class_id: string; subject_id: string };

export function ScoreGrid({ ids, students, parts, initial, grades, locked, lockReason, canReopen }: {
  ids: Ids; students: Student[]; parts: ResultPart[]; initial: Record<string, Record<string, number>>; grades: GradeBand[];
  locked: boolean; lockReason: string | null; canReopen: boolean;
}) {
  const [vals, setVals] = useState<Record<string, Record<string, string>>>(() =>
    Object.fromEntries(students.map((s) => [s.id, Object.fromEntries(parts.map((p) => [p.key, initial[s.id]?.[p.key] != null ? String(initial[s.id][p.key]) : ""]))])));
  const [dirty, setDirty] = useState(false);
  const [state, action, pending] = useActionState<ActionState, FormData>(async (prev, fd) => {
    const r = await saveSheetAction(prev, fd);
    if (r.ok) setDirty(false);
    return r;
  }, {});
  useActionFeedback(state);
  const intent = useRef<HTMLInputElement>(null);

  const rows = useMemo(() => students.map((s) => {
    let total = 0, any = false, bad = false, all = true;
    for (const p of parts) {
      const r = parseScore(vals[s.id]?.[p.key] ?? "", p.max);
      if (!r.ok) bad = true;
      else if (r.value != null) { total += r.value; any = true; } else all = false;
    }
    const t = any && !bad ? Math.round(total * 10) / 10 : null;
    return { s, total: t, bad, partial: t != null && !all, grade: gradeFor(t, grades) };
  }), [students, parts, vals, grades]);
  const entered = rows.filter((r) => r.total != null).length;
  const anyBad = rows.some((r) => r.bad);
  const set = (sid: string, key: string, v: string) => {
    setVals((x) => ({ ...x, [sid]: { ...x[sid], [key]: v.replace(/[^\d.]/g, "").slice(0, 5) } }));
    setDirty(true);
  };
  const move = (e: React.KeyboardEvent<HTMLInputElement>, row: number, col: number) => {
    const to = e.key === "Enter" || e.key === "ArrowDown" ? [row + 1, col] : e.key === "ArrowUp" ? [row - 1, col] : null;
    if (!to) return;
    e.preventDefault();
    document.getElementById(`c-${to[0]}-${to[1]}`)?.focus();
  };
  const hidden = Object.entries(ids).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />);
  const template = `/results/sheet/template?term=${ids.term_id}&class=${ids.class_id}&subject=${ids.subject_id}`;

  return (
    <div className="space-y-4">
      {locked && (
        <div className="surface flex flex-col gap-3 rounded-xl p-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="flex items-center gap-2 text-sm text-ink"><Lock className="size-4 text-muted-foreground" aria-hidden /> {lockReason}</p>
          {canReopen && !lockReason?.startsWith("Published") && (
            <ConfirmAction action={reopenSheetAction} fields={ids} destructive={false} confirmLabel="Send back"
              title="Send this sheet back?" description="The subject teacher can change the scores again, then submit them."
              trigger={<Button variant="outline" size="sm">Send back</Button>} />
          )}
        </div>
      )}

      <form action={action} className="space-y-4">
        <FormError state={state} />
        {hidden}
        <input ref={intent} type="hidden" name="intent" value="save" />
        <input type="hidden" name="scores" value={JSON.stringify(vals)} />
        <div className="surface overflow-x-auto rounded-xl">
          <table className="w-full min-w-[480px] border-collapse text-sm">
            <thead className="border-b border-border bg-muted/40">
              <tr>
                <th className="sticky left-0 z-10 bg-muted/90 px-3 py-2 text-left text-xs font-medium text-muted-foreground backdrop-blur">Student</th>
                {parts.map((p) => <th key={p.key} className="px-2 py-2 text-center text-xs font-medium text-muted-foreground">{p.name}<span className="block font-normal">/{p.max}</span></th>)}
                <th className="px-2 py-2 text-center text-xs font-medium text-muted-foreground">Total<span className="block font-normal">/100</span></th>
                <th className="px-3 py-2 text-left text-xs font-medium text-muted-foreground">Grade</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.map(({ s, total, bad, partial, grade }, ri) => (
                <tr key={s.id} className={cn(bad && "bg-red-50")}>
                  <td className="sticky left-0 z-10 bg-card px-3 py-1.5">
                    <span className="block max-w-[11rem] truncate font-medium text-ink sm:max-w-none">{s.name}</span>
                    {s.admission_no && <span className="block text-xs tabular-nums text-muted-foreground">{s.admission_no}</span>}
                  </td>
                  {parts.map((p, ci) => {
                    const v = vals[s.id]?.[p.key] ?? "";
                    const ok = parseScore(v, p.max).ok;
                    return (
                      <td key={p.key} className="px-1.5 py-1.5 text-center">
                        <input id={`c-${ri}-${ci}`} value={v} disabled={locked} inputMode="decimal" autoComplete="off" aria-label={`${s.name}, ${p.name} out of ${p.max}`} aria-invalid={!ok}
                          onChange={(e) => set(s.id, p.key, e.target.value)} onKeyDown={(e) => move(e, ri, ci)}
                          className={cn("h-9 w-16 rounded-md border border-input bg-card text-center tabular-nums shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:bg-muted/40 disabled:text-ink",
                            !ok && "border-red-500 text-red-700")} />
                      </td>
                    );
                  })}
                  <td className="px-2 py-1.5 text-center font-semibold tabular-nums text-ink">{total ?? "—"}</td>
                  {partial ? <td className="px-3 py-1.5 text-xs text-muted-foreground">Not complete</td> : (
                    <td className={cn("px-3 py-1.5 font-medium", grade && /^f/i.test(grade.grade) ? "text-red-700" : "text-ink")}>{grade ? grade.grade : ""}<span className="ml-1 hidden text-xs font-normal text-muted-foreground sm:inline">{grade?.remark}</span></td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">{entered} of {students.length} have scores{dirty ? " · unsaved changes" : ""}{anyBad ? " · fix the scores in red" : ""}</p>
          {!locked && (
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="outline" disabled={pending || anyBad} onClick={() => { if (intent.current) intent.current.value = "save"; }}>
                <Save className="size-4" aria-hidden /> {pending ? "Saving…" : "Save"}
              </Button>
              <Button type="submit" disabled={pending || anyBad || entered === 0} onClick={(e) => {
                if (!window.confirm(`Submit ${entered} of ${students.length} scores? The sheet locks; the class teacher can send it back.`)) { e.preventDefault(); return; }
                if (intent.current) intent.current.value = "submit";
              }}>
                <Send className="size-4" aria-hidden /> Save and submit
              </Button>
            </div>
          )}
        </div>
      </form>

      {!locked && <ExcelBox ids={ids} template={template} />}
    </div>
  );
}

function ExcelBox({ ids, template }: { ids: Ids; template: string }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(importScoresAction, {});
  useActionFeedback(state);
  return (
    <form action={action} className="surface flex flex-col gap-3 rounded-xl p-4 sm:flex-row sm:items-center">
      {Object.entries(ids).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <div className="flex-1">
        <p className="text-sm font-medium text-ink">Prefer Excel?</p>
        <p className="text-sm text-muted-foreground">Download the sheet with your students listed, fill in the scores, and upload it. Columns left out keep their scores.</p>
        <FormError state={state} />
        {state.errors?.file && <p className="text-sm text-red-700">{state.errors.file}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button asChild variant="outline" size="sm"><a href={template}><Download className="size-4" aria-hidden /> Download</a></Button>
        <label className="inline-flex cursor-pointer items-center gap-2 rounded-md border border-input bg-card px-3 py-1.5 text-sm font-medium shadow-xs hover:bg-muted">
          <Upload className="size-4" aria-hidden /> {pending ? "Uploading…" : "Upload"}
          <input type="file" name="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className="sr-only" disabled={pending}
            onChange={(e) => e.currentTarget.form?.requestSubmit()} />
        </label>
      </div>
    </form>
  );
}
