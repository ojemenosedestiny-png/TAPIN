"use client";

import { useRef, useState } from "react";
import { FileText, Paperclip, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { createClient } from "@/lib/supabase/client";
import { ASSIGNMENT_BUCKET, FILE_ACCEPT, FILE_HINT, MAX_FILES, MAX_FILE_BYTES, assignmentMime } from "@/lib/assignments";

type Start = (name: string, size: number) => Promise<{ ok: true; path: string; token: string } | { ok: false; error: string }>;
type Picked = { path: string; name: string; size: number };

const kb = (n: number) => (n > 1_000_000 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/**
 * Files sent straight from the browser to private storage (up to 20 MB each), listed in a hidden "files" field the
 * form sends with the rest. `onBusy` lets the form hold its submit button while a file is still uploading.
 */
export function FilePicker({ start, label = "Add files", onBusy }: { start: Start; label?: string; onBusy?: (busy: boolean) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<Picked[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const add = async (list: FileList) => {
    setError(null);
    const room = MAX_FILES - files.length;
    if (list.length > room) return setError(`You can add up to ${MAX_FILES} files.`);
    setBusy(true); onBusy?.(true);
    try {
      for (const file of Array.from(list)) {
        if (!assignmentMime(file.name)) { setError(FILE_HINT); break; }
        if (file.size > MAX_FILE_BYTES) { setError("Files can be up to 20 MB."); break; }
        const s = await start(file.name, file.size);
        if (!s.ok) { setError(s.error); break; }
        const { error: up } = await createClient().storage.from(ASSIGNMENT_BUCKET).uploadToSignedUrl(s.path, s.token, file, { contentType: assignmentMime(file.name) ?? undefined });
        if (up) { setError("The upload didn't finish. Check the connection and try again."); break; }
        setFiles((f) => [...f, { path: s.path, name: file.name, size: file.size }]);
      }
    } finally {
      setBusy(false); onBusy?.(false);
      if (input.current) input.current.value = "";
    }
  };

  return (
    <div className="space-y-2">
      <input type="hidden" name="files" value={JSON.stringify(files.map(({ path, name }) => ({ path, name })))} />
      <input ref={input} type="file" multiple accept={FILE_ACCEPT} className="sr-only" aria-label={label}
        onChange={(e) => { if (e.target.files?.length) void add(e.target.files); }} />
      {files.length > 0 && (
        <ul className="space-y-1.5">
          {files.map((f) => (
            <li key={f.path} className="flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm">
              <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1 truncate text-ink">{f.name}</span>
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{kb(f.size)}</span>
              <button type="button" className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-ink" aria-label={`Remove ${f.name}`}
                onClick={() => setFiles((all) => all.filter((x) => x.path !== f.path))}>
                <X className="size-4" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      {files.length < MAX_FILES && (
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => input.current?.click()}>
          <Paperclip className="size-4" aria-hidden /> {busy ? "Uploading…" : label}
        </Button>
      )}
      <p className="text-xs text-muted-foreground">{FILE_HINT}</p>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    </div>
  );
}
