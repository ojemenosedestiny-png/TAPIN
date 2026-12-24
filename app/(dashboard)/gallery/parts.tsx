"use client";

import { useActionState, useEffect, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { KEEP_MONTHS } from "@/lib/gallery";
import { reviewAction, saveSettingsAction } from "./actions";

export function ReportButtons({ reportId }: { reportId: string }) {
  const [pending, start] = useTransition();
  const go = (d: "restore" | "delete") => start(async () => {
    if (d === "delete" && !confirm("Delete this photo for everyone?")) return;
    const r = await reviewAction(reportId, d);
    if (r.ok) toast.success(d === "delete" ? "Deleted." : "Shown to families again."); else toast.error(r.error);
  });
  return (
    <span className="flex gap-2">
      <Button size="sm" variant="outline" disabled={pending} onClick={() => go("restore")}>Show again</Button>
      <Button size="sm" variant="outline" disabled={pending} onClick={() => go("delete")}>Delete</Button>
    </span>
  );
}

export function TeamForm({ candidates, team, keepMonths }: { candidates: { id: string; name: string; role: string }[]; team: string[]; keepMonths: number }) {
  const [state, act, pending] = useActionState(saveSettingsAction, null);
  useEffect(() => { if (state?.ok) toast.success("Saved."); }, [state]);
  return (
    <form action={act} className="space-y-4">
      {candidates.length === 0 ? <p className="text-sm text-muted-foreground">Add staff on the Staff page first.</p> : (
        <fieldset>
          <legend className="sr-only">Media team</legend>
          <ul className="max-h-64 space-y-1 overflow-y-auto rounded-xl border border-border p-2">
            {candidates.map((c) => (
              <li key={c.id}>
                <label className="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 text-sm hover:bg-muted/50">
                  <input type="checkbox" name="team" value={c.id} defaultChecked={team.includes(c.id)} className="size-4 accent-[var(--brand)]" />
                  <span className="min-w-0 flex-1 truncate text-ink">{c.name}</span>
                  <span className="text-xs text-muted-foreground">{c.role}</span>
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
      )}
      <label className="block max-w-xs space-y-1.5 text-sm"><span className="font-medium text-ink">Keep albums for</span>
        <select name="keep_months" defaultValue={keepMonths} className="h-11 w-full rounded-xl border border-input bg-card px-3 text-sm text-ink">
          {KEEP_MONTHS.map((m) => <option key={m} value={m}>{m === 24 ? "2 years" : m === 12 ? "1 year" : `${m} months`}</option>)}
        </select>
        <span className="block text-xs text-muted-foreground">From the day an album is published. Then its photos and videos are deleted.</span>
      </label>
      {state && !state.ok && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800 dark:bg-red-950/40 dark:text-red-200">{state.error}</p>}
      <Button type="submit" variant="outline" disabled={pending}>{pending ? "Saving…" : "Save"}</Button>
    </form>
  );
}
