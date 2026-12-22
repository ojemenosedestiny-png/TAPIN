"use client";

import { useActionState, useState } from "react";
import { SendHorizontal } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Field, FormError, SelectField, type ActionState } from "@/components/forms/field";
import { startConversation } from "./actions";

const area =
  "w-full rounded-xl border border-input bg-card px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-destructive";

export function NewMessage({ kids, preset }: { kids: { id: string; name: string }[]; preset?: string }) {
  const [state, action, pending] = useActionState<ActionState, FormData>(startConversation, {});
  const [kid, setKid] = useState(preset && kids.some((k) => k.id === preset) ? preset : kids[0]?.id ?? "");
  const e = state.errors ?? {};
  return (
    <form action={action} className="space-y-4">
      <FormError state={state} />
      <div className="grid gap-4 sm:grid-cols-2">
        {kids.length > 1 ? (
          <SelectField name="studentId" label="About" value={kid} onChange={(x) => setKid(x.target.value)} error={e.studentId}>
            {kids.map((k) => <option key={k.id} value={k.id}>{k.name}</option>)}
          </SelectField>
        ) : <input type="hidden" name="studentId" value={kid} />}
        <SelectField name="recipient" label="To" defaultValue="class_teacher" error={e.recipient}>
          <option value="class_teacher">Class teacher</option>
          <option value="office">School office</option>
        </SelectField>
      </div>
      <Field name="subject" label="Subject" maxLength={120} required error={e.subject} placeholder="Homework for this week" />
      <div className="space-y-1.5">
        <Label htmlFor="body">Message</Label>
        <textarea id="body" name="body" rows={5} maxLength={2000} required className={area} aria-invalid={!!e.body} />
        {e.body && <p className="text-sm text-red-700">{e.body}</p>}
      </div>
      <Button type="submit" disabled={pending} className="w-full sm:w-auto"><SendHorizontal className="size-4" aria-hidden /> {pending ? "Sending…" : "Send message"}</Button>
    </form>
  );
}
