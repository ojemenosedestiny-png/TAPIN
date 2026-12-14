"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { deleteMomentAction, shareMomentAction } from "../actions";

type Kid = { id: string; name: string; consent: boolean };
type Tag = { studentId: string; x: number; y: number; r: number };

/**
 * The teacher taps each child's face, picks the child, and sizes the circle. Only children with a parent's photo
 * consent can be picked. Everything outside the circles is blurred in every copy.
 */
export function Tagger({ id, src, width, height, kids, initial, caption: initialCaption, shared }: {
  id: string; src: string; width: number; height: number; kids: Kid[]; initial: Tag[]; caption: string; shared: boolean;
}) {
  const router = useRouter();
  const box = useRef<HTMLDivElement>(null);
  const [tags, setTags] = useState<Tag[]>(initial);
  const [spot, setSpot] = useState<{ x: number; y: number } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [caption, setCaption] = useState(initialCaption);
  const [pending, start] = useTransition();
  const name = (sid: string) => kids.find((k) => k.id === sid)?.name ?? "";
  const minSide = Math.min(width, height);

  const onTap = (e: React.MouseEvent<HTMLDivElement>) => {
    const r = box.current!.getBoundingClientRect();
    setSpot({ x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height });
  };
  const pick = (sid: string) => {
    if (!spot) return;
    setTags((t) => [...t.filter((x) => x.studentId !== sid), { studentId: sid, x: spot.x, y: spot.y, r: 0.08 }]);
    setSelected(sid);
    setSpot(null);
  };
  const share = () => start(async () => {
    const r = await shareMomentAction(id, tags, caption);
    if (!r.ok) { toast.error(r.error ?? "Couldn't share."); return; }
    toast.success(r.copies ? `Shared: ${r.copies} ${r.copies === 1 ? "family sees their child" : "families see their own child"}.` : "Shared, with no one tagged: nobody sees it yet.");
    router.push("/moments");
  });
  const remove = () => start(async () => {
    if (!confirm("Delete this Moment and its photo?")) return;
    const r = await deleteMomentAction(id);
    if (!r.ok) { toast.error(r.error ?? "Couldn't delete."); return; }
    router.push("/moments");
  });
  const sel = tags.find((t) => t.studentId === selected) ?? null;

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
      <div>
        <div ref={box} onClick={onTap} className="relative cursor-crosshair overflow-hidden rounded-xl bg-black" style={{ aspectRatio: `${width} / ${height}` }}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={src} alt="The photo to tag" className="pointer-events-none size-full select-none object-contain" draggable={false} />
          {tags.map((t) => (
            <button key={t.studentId} type="button" onClick={(e) => { e.stopPropagation(); setSelected(t.studentId); }}
              className={cn("absolute -translate-x-1/2 -translate-y-1/2 rounded-full border-2", selected === t.studentId ? "border-amber-300" : "border-white")}
              style={{ left: `${t.x * 100}%`, top: `${t.y * 100}%`, width: `${(t.r * minSide * 2 / width) * 100}%`, aspectRatio: "1" }}
              aria-label={`Tag: ${name(t.studentId)}`}>
              <span className="absolute left-1/2 top-full mt-1 -translate-x-1/2 whitespace-nowrap rounded bg-black/70 px-1.5 py-0.5 text-xs text-white">{name(t.studentId).split(" ")[0]}</span>
            </button>
          ))}
          {spot && <span className="absolute size-6 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-amber-300" style={{ left: `${spot.x * 100}%`, top: `${spot.y * 100}%` }} />}
        </div>
        <p className="mt-2 text-sm text-muted-foreground">Tap a child&apos;s face, then choose who it is. Everything outside the circles is blurred, and each family sees only their own child&apos;s circle clear.</p>
      </div>

      <div className="space-y-5">
        {spot && (
          <div className="surface rounded-xl p-4">
            <p className="text-sm font-medium text-ink">Who is this?</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {kids.map((k) => (
                <button key={k.id} type="button" disabled={!k.consent} onClick={() => pick(k.id)} title={k.consent ? undefined : "No photo consent: they stay blurred"}
                  className={cn("rounded-full border px-3 py-1 text-sm", k.consent ? "border-border text-ink hover:border-brand" : "cursor-not-allowed border-dashed border-border text-muted-foreground line-through")}>
                  {k.name}
                </button>
              ))}
            </div>
            <button type="button" onClick={() => setSpot(null)} className="mt-3 text-sm text-muted-foreground hover:text-ink">Cancel</button>
          </div>
        )}
        {sel && (
          <div className="surface rounded-xl p-4">
            <p className="text-sm font-medium text-ink">{name(sel.studentId)}</p>
            <label className="mt-2 block text-sm text-muted-foreground">Circle size
              <input type="range" min={0.03} max={0.3} step={0.01} value={sel.r} onChange={(e) => setTags((t) => t.map((x) => (x.studentId === sel.studentId ? { ...x, r: Number(e.target.value) } : x)))} className="mt-1 w-full" />
            </label>
            <button type="button" onClick={() => { setTags((t) => t.filter((x) => x.studentId !== sel.studentId)); setSelected(null); }} className="mt-2 text-sm text-red-700 hover:underline">Remove this tag</button>
          </div>
        )}
        <div className="surface rounded-xl p-4">
          <p className="text-sm text-ink">{tags.length ? `Tagged: ${tags.map((t) => name(t.studentId).split(" ")[0]).join(", ")}` : "Nobody tagged yet."}</p>
          <p className="mt-1 text-xs text-muted-foreground">Children without a parent&apos;s photo consent can&apos;t be tagged and stay blurred in every copy.</p>
          <label className="mt-4 block text-sm"><span className="font-medium text-ink">Caption (optional)</span>
            <input value={caption} onChange={(e) => setCaption(e.target.value)} maxLength={140} className="mt-1 h-10 w-full rounded-md border border-input bg-card px-3" />
          </label>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button type="button" onClick={share} disabled={pending}>{pending ? "Working…" : shared ? "Save and update copies" : "Share with these families"}</Button>
            <Button type="button" variant="outline" onClick={remove} disabled={pending}>Delete</Button>
          </div>
          <p className="mt-2 text-xs text-muted-foreground">Nothing is shared until you press Share. You can fix tags for 24 hours; then the unblurred photo is deleted.</p>
        </div>
      </div>
    </div>
  );
}
