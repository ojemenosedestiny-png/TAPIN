"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Camera } from "lucide-react";
import { Button } from "@/components/ui/button";
import { BLOCKED_PLACES, MAX_SIDE, MOMENT_PLACES, PLACE_LABEL } from "@/lib/moments";
import { takeMoment } from "./actions";

/** Shrinks the photo on the phone first (quicker on mobile data); the server checks and cleans it again. */
async function shrink(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, MAX_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("no image"))), "image/jpeg", 0.85));
}

const select = "h-10 w-full rounded-md border border-input bg-card px-3 text-sm";

export function TakeMomentForm({ classes }: { classes: { id: string; name: string }[] }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const file = form.get("photo");
    if (!(file instanceof File) || !file.size) { setError("Take or choose a photo."); return; }
    start(async () => {
      setError(null);
      try {
        form.set("photo", new File([await shrink(file)], "moment.jpg", { type: "image/jpeg" }));
      } catch { setError("That photo couldn't be read. Try another."); return; }
      const r = await takeMoment(form);
      if (!r.ok) { setError(r.error); return; }
      toast.success("Now tap each child's face to tag them.");
      router.push(`/moments/${r.id}`);
    });
  };
  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="space-y-1.5 text-sm"><span className="font-medium text-ink">Class</span>
          <select name="class_id" className={select} defaultValue={classes[0]?.id ?? ""}>{classes.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
        </label>
        <label className="space-y-1.5 text-sm"><span className="font-medium text-ink">Where</span>
          <select name="place" className={select} defaultValue="classroom">{MOMENT_PLACES.map((p) => <option key={p} value={p}>{PLACE_LABEL[p]}</option>)}</select>
        </label>
      </div>
      <label className="block space-y-1.5 text-sm"><span className="font-medium text-ink">Caption (optional)</span>
        <input name="caption" maxLength={140} placeholder="Science practical: making a volcano" className="h-10 w-full rounded-md border border-input bg-card px-3" />
      </label>
      <label className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border-2 border-dashed border-border px-4 py-8 text-sm text-muted-foreground hover:bg-muted/50">
        <Camera className="size-5" aria-hidden /> Take or choose a photo
        <input type="file" name="photo" accept="image/*" capture="environment" className="sr-only" />
      </label>
      <label className="flex items-start gap-2 text-sm text-ink">
        <input type="checkbox" name="not_blocked" className="mt-0.5 size-4" />
        <span>This wasn&apos;t taken in {BLOCKED_PLACES.join(", ").replace(/, ([^,]*)$/, " or $1")}.</span>
      </label>
      {error && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}
      <Button type="submit" disabled={pending}>{pending ? "Uploading…" : "Next: tag the children"}</Button>
    </form>
  );
}
