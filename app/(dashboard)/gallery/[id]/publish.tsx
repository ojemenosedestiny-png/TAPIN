"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Globe, Lock, ShieldAlert, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Audience } from "@/lib/gallery";
import { deleteAlbumAction, publishAction, unpublishAction } from "../actions";

type NoPhotos = { saidNo: { id: string; name: string; className: string | null }[]; notAnswered: number } | null;

/** Publishing. A whole-school or class album first shows the children whose parents said no to photos. */
export function PublishPanel({ albumId, published, audience, count, taggedCount, noPhotos }: { albumId: string; published: boolean; audience: Audience; count: number; taggedCount: number; noPhotos: NoPhotos }) {
  const [pending, start] = useTransition();
  const [ok, setOk] = useState(false);
  const publish = () => start(async () => {
    const r = await publishAction(albumId, ok);
    if (r.ok) toast.success("Published. Parents can see it now."); else toast.error(r.error);
  });
  const unpublish = () => start(async () => {
    if (!confirm("Unpublish? Parents won't see it until you publish again.")) return;
    const r = await unpublishAction(albumId);
    if (r.ok) toast.success("Unpublished."); else toast.error(r.error);
  });
  const remove = () => start(async () => {
    if (!confirm("Delete the whole album, with every photo and video in it? This can't be undone.")) return;
    const r = await deleteAlbumAction(albumId);
    if (r && !r.ok) toast.error(r.error);
  });

  return (
    <section className="surface rounded-2xl p-6 shadow-sm" aria-labelledby="publish-h">
      <h2 id="publish-h" className="flex items-center gap-2 font-semibold text-ink">
        {published ? <Globe className="size-4 text-brand" aria-hidden /> : <Lock className="size-4 text-muted-foreground" aria-hidden />}
        {published ? "Published" : "Not published yet"}
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        {published ? "Parents can see it in their portal, under Photos." : "Only the media team can see it. Publish when it's ready."}
      </p>

      {!published && audience === "tagged" && (
        <p className="mt-4 rounded-xl bg-muted/50 p-3 text-sm text-ink">{taggedCount} of {count} tagged. Each parent sees only the photos their own child is tagged in; untagged photos stay with the school.</p>
      )}

      {!published && noPhotos && (
        <div className="mt-4 space-y-3 rounded-xl border border-amber-200 bg-amber-50/70 p-4 dark:border-amber-900 dark:bg-amber-950/30">
          <p className="flex items-center gap-2 text-sm font-semibold text-ink"><ShieldAlert className="size-4 text-amber-600" aria-hidden /> Parents who said no to photos</p>
          {noPhotos.saidNo.length === 0 ? <p className="text-sm text-ink">No parent {audience === "class" ? "in this class " : ""}has said no.</p> : (
            <ul className="max-h-40 space-y-0.5 overflow-y-auto text-sm text-ink">
              {noPhotos.saidNo.map((k) => <li key={k.id}>{k.name}{k.className && audience === "school" ? <span className="text-muted-foreground"> · {k.className}</span> : null}</li>)}
            </ul>
          )}
          {noPhotos.notAnswered > 0 && <p className="text-xs text-muted-foreground">{noPhotos.notAnswered} more {noPhotos.notAnswered === 1 ? "child's parents haven't" : "children's parents haven't"} answered yet. Take care with close-ups of children you don&apos;t know about.</p>}
          {noPhotos.saidNo.length > 0 && (
            <label className="flex items-start gap-2 text-sm text-ink">
              <input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} className="mt-0.5 size-4 accent-[var(--brand)]" />
              <span>I&apos;ve checked: none of these children appear in this album.</span>
            </label>
          )}
          {noPhotos.saidNo.length === 0 && (
            <label className="flex items-start gap-2 text-sm text-ink">
              <input type="checkbox" checked={ok} onChange={(e) => setOk(e.target.checked)} className="mt-0.5 size-4 accent-[var(--brand)]" />
              <span>I&apos;ve checked the photos are right for every parent {audience === "class" ? "in the class" : "at the school"} to see.</span>
            </label>
          )}
        </div>
      )}

      <div className="mt-5 flex flex-wrap gap-2">
        {published
          ? <Button type="button" variant="outline" disabled={pending} onClick={unpublish}>Unpublish</Button>
          : <Button type="button" disabled={pending || count === 0 || (audience !== "tagged" && !ok)} onClick={publish}>{pending ? "Publishing…" : "Publish to parents"}</Button>}
        <Button type="button" variant="ghost" disabled={pending} onClick={remove} className="text-red-700 dark:text-red-300"><Trash2 className="size-4" aria-hidden /> Delete album</Button>
      </div>
    </section>
  );
}
