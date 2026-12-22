"use client";

import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { FormError, type ActionState } from "@/components/forms/field";
import { saveParentLinksAuto } from "./family-actions";

export function ParentLinksForm({ on, templateReady }: { on: boolean; templateReady: boolean }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(saveParentLinksAuto, {});
  return (
    <form action={action} className="space-y-4">
      <FormError state={state} />
      <label className="flex items-start gap-3 text-sm">
        <input type="checkbox" name="parent_links_auto" defaultChecked={on} disabled={!templateReady} className="mt-0.5 size-4 accent-[var(--brand)]" />
        <span>
          <span className="font-medium text-ink">Send each new parent their link automatically</span>
          <span className="block text-muted-foreground">
            {templateReady ? "When a parent is added to a student, or comes in with a spreadsheet import, TapIn sends their link by WhatsApp."
              : "Needs the parent link WhatsApp template first. Until then, send links from each student's page."}
          </span>
        </span>
      </label>
      {state.ok && <p role="status" className="text-sm text-ink">{state.ok}</p>}
      <Button type="submit" variant="outline" disabled={pending || !templateReady}>{pending ? "Saving…" : "Save"}</Button>
    </form>
  );
}
