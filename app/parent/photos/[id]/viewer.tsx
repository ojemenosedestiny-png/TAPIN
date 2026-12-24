"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { ChevronLeft, ChevronRight, Download, Flag, Loader2, Play, X } from "lucide-react";
import type { FamilyItem } from "@/lib/gallery-server";
import { reportGalleryAction } from "@/app/parent/gallery-actions";

/** The album's grid, and a full-screen viewer with swipe, arrow keys and (when the school allows) downloads. */
export function AlbumViewer({ items, title, downloads }: { items: FamilyItem[]; title: string; downloads: boolean }) {
  const [at, setAt] = useState<number | null>(null);
  const [reporting, setReporting] = useState(false);
  const [pending, start] = useTransition();
  const touch = useRef<number | null>(null);
  const close = useCallback(() => { setAt(null); setReporting(false); }, []);
  const go = useCallback((d: number) => setAt((i) => (i === null ? i : (i + d + items.length) % items.length)), [items.length]);
  useEffect(() => {
    if (at === null) return;
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") close(); if (e.key === "ArrowRight") go(1); if (e.key === "ArrowLeft") go(-1); };
    document.addEventListener("keydown", key);
    document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", key); document.body.style.overflow = ""; };
  }, [at, close, go]);
  const item = at === null ? null : items[at]!;
  const noSave = downloads ? undefined : (e: React.MouseEvent) => e.preventDefault();
  const report = (fd: FormData) => start(async () => {
    if (!item) return;
    const r = await reportGalleryAction(item.id, String(fd.get("reason") ?? ""));
    if (r.ok) { toast.success("Thank you. It's hidden until the school has looked at it."); close(); } else toast.error(r.error ?? "Couldn't send.");
  });

  return (
    <>
      <ul className="grid grid-cols-3 gap-1.5 sm:grid-cols-4 sm:gap-2">
        {items.map((it, i) => (
          <li key={it.id}>
            <button type="button" onClick={() => setAt(i)} className="group relative block aspect-square w-full overflow-hidden rounded-xl bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              aria-label={`Open ${it.kind === "video" ? "video" : "photo"} ${i + 1} of ${items.length}${it.caption ? `: ${it.caption}` : ""}`}>
              {it.thumb ? <img src={it.thumb} alt="" loading="lazy" onContextMenu={noSave} className="size-full object-cover transition-transform duration-300 group-hover:scale-[1.04]" /> : <span className="absolute inset-0 bg-ink/80" />}
              {it.kind === "video" && <span className="absolute inset-0 m-auto flex size-10 items-center justify-center rounded-full bg-black/55 text-white"><Play className="size-5 translate-x-px" aria-hidden /></span>}
            </button>
          </li>
        ))}
      </ul>
      {!downloads && <p className="text-xs text-muted-foreground">The school has turned downloads off for this album. Photos show your name and today&apos;s date.</p>}

      {item && (
        <div role="dialog" aria-modal="true" aria-label={`${title}: ${at! + 1} of ${items.length}`} className="fixed inset-0 z-50 flex flex-col bg-black text-white"
          onTouchStart={(e) => { touch.current = e.touches[0]?.clientX ?? null; }}
          onTouchEnd={(e) => { const s = touch.current, x = e.changedTouches[0]?.clientX; if (s != null && x != null && Math.abs(x - s) > 50) go(x < s ? 1 : -1); touch.current = null; }}>
          <div className="flex items-center justify-between gap-2 px-3 py-3 sm:px-5">
            <span className="text-sm text-white/70 tabular-nums">{at! + 1} / {items.length}</span>
            <div className="flex items-center gap-1">
              {item.download && <a href={item.download} className="flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-2 text-sm font-medium hover:bg-white/20"><Download className="size-4" aria-hidden /> Download</a>}
              <button type="button" onClick={() => setReporting((r) => !r)} className="flex items-center gap-1.5 rounded-full px-3 py-2 text-sm text-white/80 hover:bg-white/10"><Flag className="size-4" aria-hidden /> Report</button>
              <button type="button" onClick={close} aria-label="Close" className="rounded-full p-2 hover:bg-white/10"><X className="size-5" aria-hidden /></button>
            </div>
          </div>
          <div className="relative flex min-h-0 flex-1 items-center justify-center px-2 sm:px-16">
            <Loader2 aria-hidden className="absolute size-7 animate-spin text-white/40" />
            {item.kind === "video"
              ? <video key={item.id} src={item.full} poster={item.thumb ?? undefined} controls autoPlay playsInline controlsList={downloads ? undefined : "nodownload"} onContextMenu={noSave} className="relative max-h-full max-w-full rounded-lg bg-black" />
              : <img key={item.id} src={item.full} alt={item.caption ?? `Photo ${at! + 1} of ${items.length}`} onContextMenu={noSave} className="relative max-h-full max-w-full rounded-lg object-contain" />}
            {items.length > 1 && <>
              <button type="button" onClick={() => go(-1)} aria-label="Previous" className="absolute left-2 top-1/2 hidden -translate-y-1/2 rounded-full bg-white/10 p-2.5 hover:bg-white/20 sm:block"><ChevronLeft className="size-6" aria-hidden /></button>
              <button type="button" onClick={() => go(1)} aria-label="Next" className="absolute right-2 top-1/2 hidden -translate-y-1/2 rounded-full bg-white/10 p-2.5 hover:bg-white/20 sm:block"><ChevronRight className="size-6" aria-hidden /></button>
            </>}
          </div>
          <div className="px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 text-center">
            {item.caption && <p className="text-sm text-white/90">{item.caption}</p>}
            {reporting && (
              <form action={report} className="mx-auto mt-3 flex max-w-md flex-col gap-2 rounded-2xl bg-white/10 p-3 text-left">
                <label className="text-sm font-medium" htmlFor="reason">What&apos;s wrong with it?</label>
                <textarea id="reason" name="reason" required minLength={2} maxLength={300} rows={2} placeholder="For example: my child shouldn't be in this photo." className="rounded-xl bg-white px-3 py-2 text-sm text-ink" />
                <button type="submit" disabled={pending} className="self-end rounded-full bg-white px-4 py-2 text-sm font-semibold text-ink disabled:opacity-60">{pending ? "Sending…" : "Send to the school"}</button>
                <p className="text-xs text-white/60">It&apos;s hidden from everyone until the school has looked at it.</p>
              </form>
            )}
          </div>
        </div>
      )}
    </>
  );
}
