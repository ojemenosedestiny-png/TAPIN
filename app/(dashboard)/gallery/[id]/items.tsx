"use client";

import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { EyeOff, Images, Play, Search, Star, Tag, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import { coverAction, deleteItemAction, itemDetailsAction } from "../actions";

type Item = { id: string; kind: "photo" | "video"; caption: string | null; hidden: boolean; tags: string[]; thumb: string | null; src: string | null };
type Kid = { id: string; name: string; className: string | null };

export function ItemGrid({ albumId, items, kids, coverId, tagged }: { albumId: string; items: Item[]; kids: Kid[]; coverId: string | null; tagged: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  const item = items.find((i) => i.id === open) ?? null;
  if (!items.length) {
    return <p className="flex items-center gap-2 rounded-2xl border border-dashed border-border bg-card px-5 py-10 text-sm text-muted-foreground"><Images className="size-5" aria-hidden /> Nothing here yet. Add photos and videos above.</p>;
  }
  return (
    <>
      <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4 lg:grid-cols-5">
        {items.map((i) => (
          <li key={i.id}>
            <button type="button" onClick={() => setOpen(i.id)} className="group relative block aspect-square w-full overflow-hidden rounded-xl bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
              aria-label={`${i.kind === "video" ? "Video" : "Photo"}${i.caption ? `: ${i.caption}` : ""}. ${i.tags.length} tagged. Open to tag and edit.`}>
              {i.thumb ? <img src={i.thumb} alt="" loading="lazy" className={cn("size-full object-cover transition-transform duration-300 group-hover:scale-[1.04]", i.hidden && "opacity-40")} /> : <span className="absolute inset-0 flex items-center justify-center bg-ink/80 text-white/80"><Play className="size-7" aria-hidden /></span>}
              {i.kind === "video" && i.thumb && <span className="absolute inset-0 m-auto flex size-10 items-center justify-center rounded-full bg-black/50 text-white"><Play className="size-5 translate-x-px" aria-hidden /></span>}
              <span className="absolute bottom-1.5 left-1.5 flex gap-1">
                {i.tags.length > 0 && <span className="flex items-center gap-0.5 rounded-full bg-black/60 px-1.5 py-0.5 text-[10px] font-medium text-white"><Tag className="size-2.5" aria-hidden />{i.tags.length}</span>}
                {i.id === coverId && <span className="flex items-center gap-0.5 rounded-full bg-[#f8dc82] px-1.5 py-0.5 text-[10px] font-semibold text-ink"><Star className="size-2.5" aria-hidden />Cover</span>}
              </span>
              {i.hidden && <span className="absolute right-1.5 top-1.5 flex items-center gap-1 rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-semibold text-white"><EyeOff className="size-2.5" aria-hidden />Reported</span>}
              {tagged && i.tags.length === 0 && !i.hidden && <span className="absolute right-1.5 top-1.5 rounded-full bg-white/90 px-1.5 py-0.5 text-[10px] font-medium text-ink">Tag</span>}
            </button>
          </li>
        ))}
      </ul>
      <Dialog open={!!item} onOpenChange={(o) => !o && setOpen(null)}>
        {item && <Editor key={item.id} albumId={albumId} item={item} kids={kids} isCover={item.id === coverId} onClose={() => setOpen(null)} />}
      </Dialog>
    </>
  );
}

function Editor({ albumId, item, kids, isCover, onClose }: { albumId: string; item: Item; kids: Kid[]; isCover: boolean; onClose: () => void }) {
  const [pending, start] = useTransition();
  const [caption, setCaption] = useState(item.caption ?? "");
  const [chosen, setChosen] = useState<Set<string>>(new Set(item.tags.filter((t) => kids.some((k) => k.id === t))));
  const [q, setQ] = useState("");
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return kids.filter((k) => !s || k.name.toLowerCase().includes(s) || (k.className ?? "").toLowerCase().includes(s));
  }, [kids, q]);
  const toggle = (id: string) => setChosen((c) => { const n = new Set(c); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const save = () => start(async () => {
    const r = await itemDetailsAction(item.id, albumId, caption, [...chosen]);
    if (r.ok) { toast.success("Saved."); onClose(); } else toast.error(r.error);
  });
  const cover = () => start(async () => { const r = await coverAction(item.id, albumId); if (r.ok) toast.success("Cover changed."); else toast.error(r.error); });
  const remove = () => start(async () => {
    if (!confirm("Delete this from the album?")) return;
    const r = await deleteItemAction(item.id, albumId);
    if (r.ok) { toast.success("Deleted."); onClose(); } else toast.error(r.error);
  });
  return (
    <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-3xl">
      <DialogHeader>
        <DialogTitle>{item.kind === "video" ? "Video" : "Photo"}</DialogTitle>
        <DialogDescription>Tag the children in it. Only children whose parents said yes to photos are listed.</DialogDescription>
      </DialogHeader>
      <div className="grid gap-5 md:grid-cols-[1.1fr_1fr]">
        <div className="space-y-3">
          <div className="overflow-hidden rounded-xl bg-black">
            {item.kind === "video" && item.src
              ? <video src={item.src} poster={item.thumb ?? undefined} controls playsInline preload="metadata" className="max-h-[50dvh] w-full" />
              : item.thumb ? <img src={item.thumb} alt="" className="max-h-[50dvh] w-full object-contain" /> : null}
          </div>
          <label className="block space-y-1.5 text-sm"><span className="font-medium text-ink">Caption (optional)</span>
            <input value={caption} onChange={(e) => setCaption(e.target.value)} maxLength={140} placeholder="The relay final" className="h-11 w-full rounded-xl border border-input bg-card px-3 text-sm text-ink" />
          </label>
          <div className="flex flex-wrap gap-2">
            {item.kind === "photo" && !isCover && <Button type="button" variant="outline" size="sm" disabled={pending} onClick={cover}><Star className="size-4" aria-hidden /> Make cover</Button>}
            <Button type="button" variant="outline" size="sm" disabled={pending} onClick={remove} className="text-red-700 dark:text-red-300"><Trash2 className="size-4" aria-hidden /> Delete</Button>
          </div>
        </div>
        <div className="flex min-h-0 flex-col">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-sm font-medium text-ink">Children in it</span>
            <span className="text-xs text-muted-foreground">{chosen.size} tagged</span>
          </div>
          <label className="relative mb-2 block">
            <span className="sr-only">Search children</span>
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search by name or class" className="h-10 w-full rounded-xl border border-input bg-card pl-9 pr-3 text-sm text-ink" />
          </label>
          {kids.length === 0 ? <p className="rounded-xl bg-muted/50 p-3 text-sm text-muted-foreground">No children can be tagged yet: no parent has said yes to photos.</p> : (
            <ul className="max-h-72 flex-1 space-y-0.5 overflow-y-auto rounded-xl border border-border p-1.5">
              {shown.map((k) => (
                <li key={k.id}>
                  <label className={cn("flex cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 text-sm", chosen.has(k.id) ? "bg-brand-light/70" : "hover:bg-muted/50")}>
                    <input type="checkbox" checked={chosen.has(k.id)} onChange={() => toggle(k.id)} className="size-4 accent-[var(--brand)]" />
                    <span className="min-w-0 flex-1 truncate text-ink">{k.name}</span>
                    {k.className && <span className="text-xs text-muted-foreground">{k.className}</span>}
                  </label>
                </li>
              ))}
              {shown.length === 0 && <li className="px-2 py-3 text-sm text-muted-foreground">No one matches.</li>}
            </ul>
          )}
          <Button type="button" className="mt-3" disabled={pending} onClick={save}>{pending ? "Saving…" : "Save"}</Button>
        </div>
      </div>
    </DialogContent>
  );
}
