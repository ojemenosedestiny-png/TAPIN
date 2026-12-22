"use client";

import { useActionState, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Check, Send, Undo2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Field, FormError, SelectField, selectClass, useActionFeedback, type ActionState } from "@/components/forms/field";
import { ConfirmDelete } from "@/components/forms/confirm-delete";
import { createClient } from "@/lib/supabase/client";
import { MAX_RESOURCE_BYTES, RESOURCE_ACCEPT, resourceMime, type SchemeStatus } from "@/lib/scheme";
import {
  addLink, copyScheme, finishUpload, importWeeks, removeResource, saveTerm, saveWeek, setSchemeStatus, startScheme, startUpload,
} from "./actions";

const textareaClass =
  "w-full rounded-md border border-input bg-card px-3 py-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 aria-invalid:border-destructive";

// ------------------------------------------------------------------ terms

export function TermForm({ term }: { term?: { id: string; name: string; starts_on: string; ends_on: string; break_starts: string | null; break_ends: string | null } }) {
  const ref = useRef<HTMLFormElement>(null);
  const router = useRouter();
  const [state, action, pending] = useActionState(saveTerm, {});
  useActionFeedback(state, () => { if (!term) ref.current?.reset(); router.refresh(); });
  const e = state.errors ?? {};
  const k = term?.id ?? "new";
  return (
    <form ref={ref} action={action} className="space-y-4" noValidate>
      <FormError state={state} />
      {term && <input type="hidden" name="id" value={term.id} />}
      <Field id={`name-${k}`} name="name" label="Name" placeholder="2026/27 First term" defaultValue={term?.name} error={e.name} />
      <div className="grid grid-cols-2 gap-3">
        <Field id={`starts-${k}`} name="starts_on" label="Starts" type="date" defaultValue={term?.starts_on} error={e.starts_on} />
        <Field id={`ends-${k}`} name="ends_on" label="Ends" type="date" defaultValue={term?.ends_on} error={e.ends_on} />
      </div>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-ink">Mid-term break <span className="font-normal text-muted-foreground">(optional)</span></legend>
        <div className="grid grid-cols-2 gap-3">
          <Field id={`bs-${k}`} name="break_starts" label="From" type="date" defaultValue={term?.break_starts ?? ""} error={e.break_starts} />
          <Field id={`be-${k}`} name="break_ends" label="To" type="date" defaultValue={term?.break_ends ?? ""} error={e.break_ends} />
        </div>
      </fieldset>
      <Button type="submit" disabled={pending} className="w-full">{pending ? "Saving…" : term ? "Save term" : "Add term"}</Button>
    </form>
  );
}

// ------------------------------------------------------------------ starting a scheme

export function StartSchemeForm({ termId, classes, subjects, pairs }: {
  termId: string; classes: { id: string; name: string }[]; subjects: { id: string; name: string }[]; pairs: { classId: string; subjectId: string }[];
}) {
  const [state, action, pending] = useActionState(startScheme, {});
  const [classId, setClassId] = useState(classes[0]?.id ?? "");
  const mySubjects = subjects.filter((s) => pairs.some((p) => p.classId === classId && p.subjectId === s.id));
  const e = state.errors ?? {};
  return (
    <form action={action} className="space-y-4" noValidate>
      <FormError state={state} />
      <input type="hidden" name="term_id" value={termId} />
      <SelectField name="class_id" label="Class" value={classId} onChange={(ev) => setClassId(ev.target.value)} error={e.class_id}>
        {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </SelectField>
      <SelectField key={classId} name="subject_id" label="Subject" error={e.subject_id}>
        {mySubjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </SelectField>
      <Button type="submit" disabled={pending || !mySubjects.length} className="w-full">{pending ? "Opening…" : "Open the scheme"}</Button>
    </form>
  );
}

// ------------------------------------------------------------------ approval

export function StatusButtons({ id, status, approver }: { id: string; status: SchemeStatus; approver: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const go = (to: "submitted" | "approved" | "draft") => start(async () => {
    const r = await setSchemeStatus(id, to);
    if (r.ok) { toast.success(r.ok); router.refresh(); } else toast.error(r.errors?._form ?? "Could not change it.");
  });
  return (
    <>
      {status === "draft" && !approver && <Button size="sm" disabled={pending} onClick={() => go("submitted")}><Send className="size-4" aria-hidden /> Send for approval</Button>}
      {status !== "approved" && approver && <Button size="sm" disabled={pending} onClick={() => go("approved")}><Check className="size-4" aria-hidden /> Approve</Button>}
      {status !== "draft" && (approver || status === "submitted") && (
        <Button size="sm" variant="outline" disabled={pending} onClick={() => go("draft")}><Undo2 className="size-4" aria-hidden /> Back to draft</Button>
      )}
    </>
  );
}

// ------------------------------------------------------------------ one week

export function WeekForm({ schemeId, weekNo, topic, objectives, notes }: { schemeId: string; weekNo: number; topic: string; objectives: string; notes: string }) {
  const router = useRouter();
  const [state, action, pending] = useActionState(saveWeek, {});
  useActionFeedback(state, () => router.refresh());
  const e = state.errors ?? {};
  const k = `${schemeId}-${weekNo}`;
  return (
    <form action={action} className="space-y-4" noValidate>
      <FormError state={state} />
      <input type="hidden" name="scheme_id" value={schemeId} />
      <input type="hidden" name="week_no" value={weekNo} />
      <Field id={`topic-${k}`} name="topic" label="Topic" defaultValue={topic} error={e.topic} placeholder="e.g. Fractions: adding and subtracting" />
      <div className="space-y-1.5">
        <Label htmlFor={`obj-${k}`}>Objectives <span className="font-normal text-muted-foreground">(one per line)</span></Label>
        <textarea id={`obj-${k}`} name="objectives" rows={3} defaultValue={objectives} className={textareaClass}
          placeholder={"Students should be able to…\nadd fractions with the same denominator"} aria-invalid={!!e.objectives} />
        {e.objectives && <p className="text-sm text-red-700">{e.objectives}</p>}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`notes-${k}`}>Lesson notes</Label>
        <textarea id={`notes-${k}`} name="notes" rows={8} defaultValue={notes} className={textareaClass} aria-describedby={`notes-${k}-hint`} aria-invalid={!!e.notes} />
        <p id={`notes-${k}-hint`} className="text-xs text-muted-foreground">Start a line with ## to begin a new slide on the board, e.g. &ldquo;## Worked example&rdquo;.</p>
        {e.notes && <p className="text-sm text-red-700">{e.notes}</p>}
      </div>
      <Button type="submit" disabled={pending}>{pending ? "Saving…" : `Save week ${weekNo}`}</Button>
    </form>
  );
}

// ------------------------------------------------------------------ files and links

export function AddLinkForm({ weekId }: { weekId: string }) {
  const ref = useRef<HTMLFormElement>(null);
  const router = useRouter();
  const [state, action, pending] = useActionState(addLink, {});
  useActionFeedback(state, () => { ref.current?.reset(); router.refresh(); });
  const e = state.errors ?? {};
  return (
    <form ref={ref} action={action} className="space-y-2 rounded-lg border border-dashed border-border p-3" noValidate>
      <FormError state={state} />
      <input type="hidden" name="week_id" value={weekId} />
      <Field id={`lt-${weekId}`} name="title" label="Link name" placeholder="Video: fractions" error={e.title} />
      <Field id={`lu-${weekId}`} name="url" label="Web address" type="url" inputMode="url" placeholder="https://" error={e.url} />
      <Button type="submit" size="sm" variant="outline" disabled={pending}>{pending ? "Adding…" : "Add link"}</Button>
    </form>
  );
}

export function UploadResource({ weekId }: { weekId: string }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const upload = async (file: File) => {
    setError(null);
    if (!resourceMime(file.name)) return setError("Upload a PDF, a picture (JPG, PNG, WebP), an MP4 video or an MP3.");
    if (file.size > MAX_RESOURCE_BYTES) return setError("Files can be up to 20 MB.");
    setBusy(true);
    try {
      const start = await startUpload(weekId, file.name, file.size);
      if (!start.ok) return setError(start.error);
      const { error: upErr } = await createClient().storage.from("lesson-resources").uploadToSignedUrl(start.path, start.token, file, { contentType: resourceMime(file.name) ?? undefined });
      if (upErr) return setError("The upload didn't finish. Check the connection and try again.");
      const done = await finishUpload(weekId, start.path, file.name.replace(/\.[^.]+$/, ""));
      if (done.errors) return setError(done.errors._form ?? "Could not save the file.");
      toast.success(done.ok ?? "File added.");
      router.refresh();
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };

  return (
    <div className="flex flex-col justify-between gap-2 rounded-lg border border-dashed border-border p-3">
      <div>
        <p className="text-sm font-medium text-ink">Add a file</p>
        <p className="text-xs text-muted-foreground">PDF, picture, MP4 or MP3, up to 20 MB.</p>
      </div>
      <input ref={input} id={`file-${weekId}`} type="file" accept={RESOURCE_ACCEPT} className="sr-only"
        onChange={(ev) => { const f = ev.target.files?.[0]; if (f) void upload(f); }} />
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => input.current?.click()}>
        <Upload className="size-4" aria-hidden /> {busy ? "Uploading…" : "Choose a file"}
      </Button>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    </div>
  );
}

export function ResourceRemove({ id, title }: { id: string; title: string }) {
  return <ConfirmDelete action={removeResource} id={id} label={`Remove ${title}`} title={`Remove ${title}?`} body="It's taken off this week." variant="ghost" />;
}

// ------------------------------------------------------------------ filling a term faster

export function ImportWeeksForm({ schemeId }: { schemeId: string }) {
  const ref = useRef<HTMLFormElement>(null);
  const router = useRouter();
  const [state, action, pending] = useActionState(importWeeks, {});
  useActionFeedback(state, () => { ref.current?.reset(); router.refresh(); });
  const e = state.errors ?? {};
  return (
    <form ref={ref} action={action} className="space-y-3" noValidate>
      <FormError state={state} />
      <input type="hidden" name="scheme_id" value={schemeId} />
      <p className="text-xs text-muted-foreground">
        A CSV or Excel file with the headers <strong>Week</strong>, <strong>Topic</strong>, <strong>Objectives</strong> and <strong>Notes</strong>, one row per week.
        Separate objectives with semicolons.
      </p>
      <div className="space-y-1.5">
        <Label htmlFor={`imp-${schemeId}`}>File</Label>
        <input id={`imp-${schemeId}`} name="file" type="file" accept=".csv,.xlsx" className="block w-full text-sm" aria-invalid={!!e.file} />
        {e.file && <p className="text-sm text-red-700">{e.file}</p>}
      </div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="replace" /> Replace weeks that already have a topic</label>
      <Button type="submit" size="sm" disabled={pending}>{pending ? "Importing…" : "Import"}</Button>
    </form>
  );
}

type CopyProps =
  | { mode: "from"; termId: string; classId: string; sources: { id: string; label: string }[] }
  | { mode: "to"; termId: string; sourceId: string; classes: { id: string; name: string }[] };

export function CopySchemeForm(p: CopyProps) {
  const router = useRouter();
  const [state, action, pending] = useActionState(copyScheme, {});
  useActionFeedback(state, () => {
    const id = (state.data as { id?: string } | undefined)?.id;
    if (p.mode === "to" && id) router.push(`/scheme/${id}`);
    else router.refresh();
  });
  const e = state.errors ?? {};
  return (
    <form action={action} className="space-y-3" noValidate>
      <FormError state={state} />
      <input type="hidden" name="term_id" value={p.termId} />
      {p.mode === "from" ? (
        <>
          <input type="hidden" name="class_id" value={p.classId} />
          <div className="space-y-1.5">
            <Label htmlFor="copy-from">Copy from</Label>
            <select id="copy-from" name="source_id" className={selectClass}>{p.sources.map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}</select>
          </div>
        </>
      ) : (
        <>
          <input type="hidden" name="source_id" value={p.sourceId} />
          <SelectField name="class_id" label="Copy to" error={e.class_id}>{p.classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</SelectField>
        </>
      )}
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="replace" /> Replace weeks that already have a topic</label>
      <Button type="submit" size="sm" disabled={pending}>{pending ? "Copying…" : "Copy weeks, files and links"}</Button>
    </form>
  );
}
