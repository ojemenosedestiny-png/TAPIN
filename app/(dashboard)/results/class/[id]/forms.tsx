"use client";

import { useActionState, useState } from "react";
import { Save } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Field, FormError, useActionFeedback, type ActionState } from "@/components/forms/field";
import { MAX_COMMENT, TRAIT_SCALE } from "@/lib/results";
import { saveClassInfoAction, saveCommentsAction } from "../../actions";
import { cn } from "@/lib/utils";

const textarea = "w-full rounded-md border border-input bg-card px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:bg-muted/40";

type Row = { id: string; name: string; average: number | null; grade: string | null; teacher: string; head: string; traits: Record<string, number> };

export function CommentsForm({ ids, rows, admin, traits, locked, headTitle }: {
  ids: { term_id: string; class_id: string }; rows: Row[]; admin: boolean; traits: string[] | null; locked: boolean; headTitle: string;
}) {
  const [vals, setVals] = useState(() => Object.fromEntries(rows.map((r) => [r.id, { teacher: r.teacher, head: r.head, traits: Object.fromEntries(Object.entries(r.traits).map(([k, v]) => [k, String(v)])) }])));
  const [state, action, pending] = useActionState<ActionState, FormData>(saveCommentsAction, {});
  useActionFeedback(state);
  const set = (id: string, patch: Partial<(typeof vals)[string]>) => setVals((x) => ({ ...x, [id]: { ...x[id], ...patch } }));
  return (
    <form action={action} className="space-y-4">
      <FormError state={state} />
      {Object.entries(ids).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <input type="hidden" name="rows" value={JSON.stringify(Object.fromEntries(Object.entries(vals).map(([id, v]) => [id, { teacher: v.teacher, ...(admin ? { head: v.head } : {}), ...(traits ? { traits: v.traits } : {}) }])))} />
      <ul className="space-y-3">
        {rows.map((r) => (
          <li key={r.id} className="surface rounded-xl p-4">
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
              <p className="font-medium text-ink">{r.name}</p>
              <p className="text-sm tabular-nums text-muted-foreground">{r.average == null ? "No scores yet" : `Average ${r.average}%${r.grade ? ` · ${r.grade}` : ""}`}</p>
            </div>
            <div className={cn("grid gap-3", admin && "md:grid-cols-2")}>
              <div className="space-y-1">
                <Label htmlFor={`t-${r.id}`}>Class teacher&apos;s comment</Label>
                <textarea id={`t-${r.id}`} rows={2} maxLength={MAX_COMMENT} disabled={locked} className={textarea} value={vals[r.id].teacher}
                  onChange={(e) => set(r.id, { teacher: e.target.value })} placeholder="A short, specific comment on the term" />
              </div>
              {admin && (
                <div className="space-y-1">
                  <Label htmlFor={`h-${r.id}`}>{headTitle}&apos;s comment <span className="font-normal text-muted-foreground">(blank: the class comment)</span></Label>
                  <textarea id={`h-${r.id}`} rows={2} maxLength={MAX_COMMENT} disabled={locked} className={textarea} value={vals[r.id].head}
                    onChange={(e) => set(r.id, { head: e.target.value })} />
                </div>
              )}
            </div>
            {traits && traits.length > 0 && (
              <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-3">
                {traits.map((t) => (
                  <label key={t} className="min-w-0 text-sm">
                    <span className="mb-1 block truncate text-xs font-medium text-muted-foreground">{t}</span>
                    <select aria-label={`${r.name}, ${t}`} disabled={locked} value={vals[r.id].traits[t] ?? ""} className="h-9 w-full rounded-md border border-input bg-card px-2 text-sm"
                      onChange={(e) => set(r.id, { traits: { ...vals[r.id].traits, [t]: e.target.value } })}>
                      <option value="">—</option>
                      {[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{n} {TRAIT_SCALE[n]}</option>)}
                    </select>
                  </label>
                ))}
              </div>
            )}
          </li>
        ))}
      </ul>
      {!locked && (
        <div className="sticky bottom-0 z-10 -mx-1 flex justify-end border-t border-border bg-background/95 px-1 py-3 backdrop-blur">
          <Button type="submit" disabled={pending}><Save className="size-4" aria-hidden /> {pending ? "Saving…" : "Save comments"}</Button>
        </div>
      )}
    </form>
  );
}

export function ClassInfoForm({ ids, headComment, nextTermOn, headTitle, locked }: { ids: { term_id: string; class_id: string }; headComment: string; nextTermOn: string; headTitle: string; locked: boolean }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(saveClassInfoAction, {});
  useActionFeedback(state);
  const e = state.errors ?? {};
  return (
    <form action={action} className="space-y-3">
      <FormError state={state} />
      {Object.entries(ids).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <div className="space-y-1">
        <Label htmlFor="head_comment">{headTitle}&apos;s comment for every card</Label>
        <textarea id="head_comment" name="head_comment" rows={3} maxLength={MAX_COMMENT} disabled={locked} defaultValue={headComment} className={textarea} placeholder="Used on any card without its own comment" />
        {e.head_comment && <p className="text-sm text-red-700">{e.head_comment}</p>}
      </div>
      <Field name="next_term_on" label="Next term begins" type="date" defaultValue={nextTermOn} disabled={locked} error={e.next_term_on} />
      {!locked && <Button type="submit" size="sm" variant="outline" disabled={pending}>{pending ? "Saving…" : "Save"}</Button>}
    </form>
  );
}
