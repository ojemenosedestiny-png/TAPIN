import { ExternalLink, FileText, ImageIcon } from "lucide-react";
import { KIND_LABEL } from "@/lib/class-documents";
import type { ClassDocument } from "@/lib/class-documents-server";

const size = (b: number) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const when = (iso: string, tz: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: tz });

/** Uploaded documents, each opening in a new tab through its short-lived link. `action` adds a button (e.g. Remove). */
export function DocumentList({ docs, tz, showClass = true, showUploader = false, action }: {
  docs: ClassDocument[]; tz: string; showClass?: boolean; showUploader?: boolean; action?: (d: ClassDocument) => React.ReactNode;
}) {
  return (
    <ul className="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card">
      {docs.map((d) => {
        const Icon = d.mime === "application/pdf" ? FileText : ImageIcon;
        const bits = [
          KIND_LABEL[d.kind],
          showClass ? (d.class_name ?? "Whole school") : null,
          d.subject_name, d.term_name,
          `${d.mime === "application/pdf" ? "PDF" : "Picture"}, ${size(d.size_bytes)}`,
          `${showUploader && d.uploader ? `${d.uploader}, ` : ""}${when(d.created_at, tz)}`,
        ].filter(Boolean);
        return (
          <li key={d.id} className="flex items-center gap-3 px-4 py-3">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-brand-light text-brand"><Icon className="size-5" aria-hidden /></span>
            <div className="min-w-0 flex-1">
              {d.url
                ? <a href={d.url} target="_blank" rel="noopener noreferrer" className="line-clamp-2 font-medium text-ink underline-offset-4 hover:underline">{d.title}</a>
                : <span className="line-clamp-2 font-medium text-ink">{d.title}</span>}
              <p className="line-clamp-2 text-xs text-muted-foreground">{bits.join(" · ")}</p>
            </div>
            {d.url && (
              <a href={d.url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${d.title}`}
                className="hidden min-h-9 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-sm font-medium text-brand hover:bg-muted sm:inline-flex">
                Open <ExternalLink className="size-3.5" aria-hidden />
              </a>
            )}
            {action?.(d)}
          </li>
        );
      })}
    </ul>
  );
}
