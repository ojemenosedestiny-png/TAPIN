"use client";

import { useActionState, useState } from "react";
import { useRouter } from "next/navigation";
import { Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { FormError, useActionFeedback, type ActionState } from "@/components/forms/field";
import { FilePicker } from "@/components/assignments/file-picker";
import { handInWork, startStudentUpload } from "../actions";

const area =
  "w-full rounded-xl border border-input bg-card px-4 py-3 text-base shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-destructive";

export function HandInForm({ assignmentId, body, late }: { assignmentId: string; body: string; late: boolean }) {
  const router = useRouter();
  const [state, action, pending] = useActionState<ActionState, FormData>(handInWork, {});
  const [uploading, setUploading] = useState(false);
  const [key, setKey] = useState(0);
  useActionFeedback(state, () => { setKey((k) => k + 1); router.refresh(); });
  const e = state.errors ?? {};
  return (
    <form action={action} className="space-y-4" key={key}>
      <FormError state={state} />
      <input type="hidden" name="assignment_id" value={assignmentId} />
      <div className="space-y-1.5">
        <Label htmlFor="body">Your answer</Label>
        <textarea id="body" name="body" rows={7} maxLength={4000} defaultValue={body} className={area} aria-invalid={!!e.body} placeholder="Type your answer here, or add a photo or file of your work." />
        {e.body && <p className="text-sm text-red-700">{e.body}</p>}
      </div>
      <FilePicker start={startStudentUpload} label="Add a photo or file" onBusy={setUploading} />
      {late && <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-950">This was due already. You can still hand it in; your teacher will see it was late.</p>}
      <Button type="submit" className="h-12 w-full text-base" disabled={pending || uploading}>
        <Send className="size-5" aria-hidden /> {pending ? "Handing in…" : uploading ? "Waiting for the upload…" : "Hand in"}
      </Button>
    </form>
  );
}
