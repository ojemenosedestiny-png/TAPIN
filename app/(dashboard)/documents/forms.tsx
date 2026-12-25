"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { selectClass } from "@/components/forms/field";
import { ConfirmDelete } from "@/components/forms/confirm-delete";
import { createClient } from "@/lib/supabase/client";
import { DOC_ACCEPT, DOC_KINDS, KIND_LABEL, MAX_DOC_BYTES, docMime, type DocKind } from "@/lib/class-documents";
import { finishDocumentUpload, removeDocument, startDocumentUpload } from "./actions";

type Opt = { id: string; name: string };

/**
 * Upload a timetable, scheme of work or other document as a PDF or a picture. Admins may choose "Whole school";
 * teachers see only the classes they teach. The file goes straight to storage through a one-time link.
 */
export function UploadDocument({ classes, subjects, terms, wholeSchool, defaultClass, defaultKind }: {
  classes: Opt[]; subjects: Opt[]; terms: Opt[]; wholeSchool: boolean; defaultClass?: string; defaultKind?: DocKind;
}) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState<DocKind>(defaultKind ?? "timetable");
  const [classId, setClassId] = useState(defaultClass ?? (wholeSchool ? "" : classes[0]?.id ?? ""));
  const [subjectId, setSubjectId] = useState("");
  const [termId, setTermId] = useState("");
  const [title, setTitle] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pick = (f: File | undefined) => {
    setError(null);
    if (!f) return setFile(null);
    if (!docMime(f.name)) { setFile(null); return setError("Upload a PDF or a picture (JPG, PNG or WebP)."); }
    if (f.size > MAX_DOC_BYTES) { setFile(null); return setError("Files can be up to 20 MB."); }
    setFile(f);
  };

  const upload = async () => {
    if (!file) return setError("Choose a file first.");
    if (!wholeSchool && !classId) return setError("Choose a class.");
    setError(null);
    setBusy(true);
    const meta = { kind, classId, subjectId: kind === "scheme" ? subjectId : "", termId, title };
    try {
      const start = await startDocumentUpload(meta, file.name, file.size);
      if (!start.ok) return setError(start.error);
      const { error: upErr } = await createClient().storage.from("school-documents").uploadToSignedUrl(start.path, start.token, file, { contentType: docMime(file.name) ?? undefined });
      if (upErr) return setError("The upload didn't finish. Check the connection and try again.");
      const done = await finishDocumentUpload(meta, start.path, file.name);
      if (done.errors) return setError(done.errors._form ?? "Could not save the document.");
      toast.success(done.ok ?? "Document uploaded.");
      setFile(null); setTitle("");
      if (input.current) input.current.value = "";
      router.refresh();
    } finally {
      setBusy(false);
    }
  };

  if (!wholeSchool && !classes.length) {
    return <p className="text-sm text-muted-foreground">You can upload documents once you are given a class or a subject to teach (Lessons → Setup).</p>;
  }

  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="doc-kind">What is it?</Label>
          <select id="doc-kind" className={selectClass} value={kind} onChange={(e) => setKind(e.target.value as DocKind)}>
            {DOC_KINDS.map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
          </select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="doc-class">For</Label>
          <select id="doc-class" className={selectClass} value={classId} onChange={(e) => setClassId(e.target.value)}>
            {wholeSchool && <option value="">Whole school</option>}
            {classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </div>
        {kind === "scheme" && (
          <div className="space-y-1.5">
            <Label htmlFor="doc-subject">Subject</Label>
            <select id="doc-subject" className={selectClass} value={subjectId} onChange={(e) => setSubjectId(e.target.value)}>
              <option value="">All subjects</option>
              {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
        )}
        {terms.length > 0 && (
          <div className="space-y-1.5">
            <Label htmlFor="doc-term">Term (optional)</Label>
            <select id="doc-term" className={selectClass} value={termId} onChange={(e) => setTermId(e.target.value)}>
              <option value="">Any term</option>
              {terms.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </div>
        )}
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="doc-title">Title (optional)</Label>
          <Input id="doc-title" value={title} maxLength={120} placeholder="e.g. First term timetable" onChange={(e) => setTitle(e.target.value)} />
        </div>
      </div>
      <div className="flex flex-col gap-3 rounded-lg border border-dashed border-border p-4 sm:flex-row sm:items-center">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium text-ink">{file ? file.name : "No file chosen"}</p>
          <p className="text-xs text-muted-foreground">PDF, or a photo or scan (JPG, PNG, WebP), up to 20 MB.</p>
        </div>
        <input ref={input} id="doc-file" type="file" accept={DOC_ACCEPT} className="sr-only" onChange={(e) => pick(e.target.files?.[0])} />
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => input.current?.click()}>Choose a file</Button>
        <Button type="button" size="sm" disabled={busy || !file} onClick={() => void upload()}>
          <Upload className="size-4" aria-hidden /> {busy ? "Uploading…" : "Upload"}
        </Button>
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    </div>
  );
}

export function RemoveDocument({ id, title }: { id: string; title: string }) {
  return <ConfirmDelete action={removeDocument} id={id} label={`Remove ${title}`} title={`Remove ${title}?`} body="Students and parents will no longer see it." variant="ghost" />;
}
