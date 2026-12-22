import { Download, FileText } from "lucide-react";
import type { AssignmentFile } from "@/lib/assignments-server";

const kb = (n: number) => (n > 1_000_000 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** Files with 5-minute links (made on the server for this page view only). */
export function FileList({ files, links }: { files: AssignmentFile[]; links: Map<string, string> }) {
  if (!files.length) return null;
  return (
    <ul className="flex flex-wrap gap-2">
      {files.map((f) => {
        const href = links.get(f.path);
        return (
          <li key={f.id}>
            {href ? (
              <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex max-w-[260px] items-center gap-2 rounded-lg border border-border bg-card px-3 py-1.5 text-sm hover:bg-muted">
                <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="truncate text-ink">{f.name}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{kb(f.size)}</span>
                <Download className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              </a>
            ) : (
              <span className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-1.5 text-sm text-muted-foreground"><FileText className="size-4" aria-hidden /> {f.name}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
