"use client";

import { useActionState, useRef, useState } from "react";
import { Megaphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field, FormError, SelectField, useActionFeedback, type ActionState } from "@/components/forms/field";
import { Label } from "@/components/ui/label";
import { postAnnouncementAction } from "./actions";

const area =
  "w-full rounded-md border border-input bg-card px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-destructive";

export function AnnouncementForm({ classes }: { classes: { id: string; name: string }[] }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(postAnnouncementAction, {});
  const [audience, setAudience] = useState<"school" | "class">("school");
  const form = useRef<HTMLFormElement>(null);
  useActionFeedback(state, () => { form.current?.reset(); setAudience("school"); });
  const e = state.errors ?? {};
  return (
    <form ref={form} action={action} className="space-y-4">
      <FormError state={state} />
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField name="audience" label="Who sees it" value={audience} onChange={(x) => setAudience(x.target.value === "class" ? "class" : "school")}>
          <option value="school">Every parent</option>
          <option value="class">Parents of one class</option>
        </SelectField>
        {audience === "class" && (
          <SelectField name="classId" label="Class" error={e.classId} defaultValue="">
            <option value="" disabled>Choose a class</option>
            {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </SelectField>
        )}
      </div>
      <Field name="title" label="Title" maxLength={120} required error={e.title} placeholder="Mid-term break" />
      <div className="space-y-1.5">
        <Label htmlFor="body">Message</Label>
        <textarea id="body" name="body" rows={5} maxLength={2000} required className={area} aria-invalid={!!e.body} placeholder="School closes on Friday at 12 noon and resumes on Monday 3 March." />
        {e.body && <p className="text-sm text-red-700">{e.body}</p>}
      </div>
      <Button type="submit" disabled={pending}><Megaphone className="size-4" aria-hidden /> {pending ? "Posting…" : "Post announcement"}</Button>
    </form>
  );
}
