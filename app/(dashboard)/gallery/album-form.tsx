"use client";

import { useActionState, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { AUDIENCES, AUDIENCE_HINT, AUDIENCE_LABEL, type Audience } from "@/lib/gallery";
import { cn } from "@/lib/utils";

type Result = { ok: true } | { ok: false; error: string };
type Values = { title: string; note: string | null; event_date: string; audience: Audience; class_id: string | null; allow_download: boolean };

const input = "h-11 w-full rounded-xl border border-input bg-card px-3 text-sm text-ink";

/** Name, date, who sees it and downloads. Who sees it is fixed once the album is published. */
export function AlbumForm({ action, classes, values, locked = false, submit }: {
  action: (prev: Result | null, fd: FormData) => Promise<Result>;
  classes: { id: string; name: string }[];
  values?: Values;
  locked?: boolean;
  submit: string;
}) {
  const [state, act, pending] = useActionState(action, null);
  const [audience, setAudience] = useState<Audience>(values?.audience ?? "tagged");
  useEffect(() => { if (state?.ok) toast.success("Saved."); }, [state]);
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Africa/Lagos" });
  return (
    <form action={act} className="space-y-5" noValidate>
      <div className="grid gap-4">
        <label className="space-y-1.5 text-sm"><span className="font-medium text-ink">Album name</span>
          <input name="title" required maxLength={80} defaultValue={values?.title} placeholder="Inter-house Sports 2026" className={input} />
        </label>
        <label className="max-w-[220px] space-y-1.5 text-sm"><span className="font-medium text-ink">Date of the event</span>
          <input type="date" name="event_date" required defaultValue={values?.event_date ?? today} max={today} className={input} />
        </label>
      </div>
      <label className="block space-y-1.5 text-sm"><span className="font-medium text-ink">A short note for parents (optional)</span>
        <textarea name="note" maxLength={300} rows={2} defaultValue={values?.note ?? ""} placeholder="Thank you to every family who came to cheer!" className="w-full rounded-xl border border-input bg-card px-3 py-2 text-sm text-ink" />
      </label>

      <fieldset disabled={locked} className="space-y-2">
        <legend className="mb-1.5 text-sm font-medium text-ink">Who sees it</legend>
        <div className="grid gap-2">
          {AUDIENCES.map((a) => (
            <label key={a} className={cn("flex cursor-pointer items-start gap-3 rounded-xl border px-3 py-2.5 text-sm transition-colors", audience === a ? "border-brand bg-brand-light/60" : "border-border bg-card hover:bg-muted/50", locked && "cursor-not-allowed opacity-70")}>
              <input type="radio" name="audience" value={a} checked={audience === a} onChange={() => setAudience(a)} className="mt-0.5 size-4 shrink-0 accent-[var(--brand)]" />
              <span><span className="block font-medium text-ink">{AUDIENCE_LABEL[a]}</span>
                <span className="block text-xs text-muted-foreground">{AUDIENCE_HINT[a]}</span></span>
            </label>
          ))}
        </div>
        {audience === "class" && (
          <label className="block max-w-xs space-y-1.5 pt-1 text-sm"><span className="font-medium text-ink">Class</span>
            <select name="class_id" defaultValue={values?.class_id ?? classes[0]?.id ?? ""} className={input}>
              {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </label>
        )}
        {locked && <p className="text-xs text-muted-foreground">Unpublish the album to change who sees it.</p>}
      </fieldset>
      {locked && <input type="hidden" name="audience" value={audience} />}
      {locked && audience === "class" && <input type="hidden" name="class_id" value={values?.class_id ?? ""} />}

      <label className="flex items-start gap-3 rounded-xl border border-border bg-card p-3 text-sm">
        <input type="checkbox" name="allow_download" defaultChecked={values?.allow_download ?? false} className="mt-0.5 size-4 accent-[var(--brand)]" />
        <span><span className="font-medium text-ink">Parents can download</span>
          <span className="block text-xs text-muted-foreground">Off: no download button, and photos show the parent&apos;s name and the date. No website can stop a screenshot.</span></span>
      </label>

      {state && !state.ok && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800 dark:bg-red-950/40 dark:text-red-200">{state.error}</p>}
      <Button type="submit" disabled={pending}>{pending ? "Saving…" : submit}</Button>
    </form>
  );
}
