"use client";

import { useActionState } from "react";
import { useRouter } from "next/navigation";
import { Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Field, FormError, useActionFeedback } from "@/components/forms/field";
import { saveQuizSettings, sendToMore } from "./actions";

export function QuizSettingsForm({ closesAt, parentsSee }: { closesAt: string; parentsSee: boolean }) {
  const router = useRouter();
  const [state, action, pending] = useActionState(saveQuizSettings, {});
  useActionFeedback(state, () => router.refresh());
  return (
    <form action={action} className="space-y-4" noValidate>
      <FormError state={state} />
      <Field id="closes_at" name="closes_at" type="time" label="Quizzes close at" defaultValue={closesAt} error={state.errors?.closes_at}
        hint="On the day of the lesson. A lesson that ends late keeps its quiz open for at least 2 hours." />
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="parents_see" defaultChecked={parentsSee} className="mt-0.5 size-4" />
        <span>Parents see their child&apos;s quiz scores in the parent portal</span>
      </label>
      <Button type="submit" size="sm" disabled={pending}>{pending ? "Saving…" : "Save"}</Button>
    </form>
  );
}

export function SendToMore({ quizId, students }: { quizId: string; students: { id: string; name: string }[] }) {
  const router = useRouter();
  const [state, action, pending] = useActionState(sendToMore, {});
  useActionFeedback(state, () => router.refresh());
  return (
    <form action={action} className="space-y-3">
      <FormError state={state} />
      <input type="hidden" name="quiz_id" value={quizId} />
      <ul className="max-h-72 space-y-1 overflow-y-auto">
        {students.map((s) => (
          <li key={s.id}>
            <label className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm hover:bg-muted/60">
              <input type="checkbox" name="student" value={s.id} defaultChecked className="size-4" /> {s.name}
            </label>
          </li>
        ))}
      </ul>
      <Button type="submit" size="sm" disabled={pending}><Send className="size-4" aria-hidden /> {pending ? "Sending…" : "Send the quiz"}</Button>
    </form>
  );
}
