"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { CheckCircle2, CircleAlert, ImagePlus, Loader2 } from "lucide-react";
import { createClient } from "@/lib/supabase/client";
import { GALLERY_BUCKET, PHOTO_SIDE, VIDEO_TYPES, sizeError } from "@/lib/gallery";
import { finishUploadAction, refreshAlbum, startUploadAction } from "../actions";

type Row = { name: string; state: "waiting" | "working" | "done" | "failed"; error?: string };

/** Photos are shrunk on the phone first (quicker on mobile data); the server cleans them again. */
async function shrink(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, PHOTO_SIDE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("no image"))), "image/jpeg", 0.88));
}

/** A still from early in the video, for its tile. Optional: some phones' videos can't be read here. */
async function poster(file: File): Promise<Blob | null> {
  const url = URL.createObjectURL(file);
  try {
    const v = document.createElement("video");
    v.muted = true; v.playsInline = true; v.preload = "auto"; v.src = url;
    await new Promise<void>((res, rej) => { v.onloadeddata = () => res(); v.onerror = () => rej(new Error("video")); setTimeout(() => rej(new Error("slow")), 8000); });
    v.currentTime = Math.min(1, (v.duration || 2) / 2);
    await new Promise<void>((res) => { v.onseeked = () => res(); setTimeout(res, 3000); });
    const scale = Math.min(1, 640 / Math.max(v.videoWidth, v.videoHeight));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(v.videoWidth * scale)); c.height = Math.max(1, Math.round(v.videoHeight * scale));
    c.getContext("2d")!.drawImage(v, 0, 0, c.width, c.height);
    return await new Promise((res) => c.toBlob((b) => res(b), "image/jpeg", 0.8));
  } catch { return null; } finally { URL.revokeObjectURL(url); }
}

export function Uploader({ albumId }: { albumId: string }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const set = (i: number, r: Partial<Row>) => setRows((all) => all.map((x, j) => (j === i ? { ...x, ...r } : x)));

  async function one(file: File, i: number) {
    set(i, { state: "working" });
    const ext = file.name.toLowerCase().split(".").pop() ?? "";
    const video = file.type.startsWith("video/") || ext in VIDEO_TYPES;
    let body: Blob = file, name = file.name, type = file.type, still: Blob | null = null;
    if (video) {
      if (!(ext in VIDEO_TYPES)) return set(i, { state: "failed", error: "Use MP4, WebM or MOV." });
      const big = sizeError("video", file.size);
      if (big) return set(i, { state: "failed", error: big });
      type = VIDEO_TYPES[ext]!;
      still = await poster(file);
    } else {
      try { body = await shrink(file); } catch { return set(i, { state: "failed", error: "This photo can't be read here. Try a JPG." }); }
      name = name.replace(/\.[^.]+$/, "") + ".jpg"; type = "image/jpeg";
    }
    const s = await startUploadAction(albumId, name, type, body.size);
    if (!s.ok) return set(i, { state: "failed", error: s.error });
    const { error } = await createClient().storage.from(GALLERY_BUCKET).uploadToSignedUrl(s.path, s.token, body, { contentType: type });
    if (error) return set(i, { state: "failed", error: "The upload stopped. Check your connection and try again." });
    let fd: FormData | null = null;
    if (still) { fd = new FormData(); fd.set("poster", new File([still], "poster.jpg", { type: "image/jpeg" })); }
    const f = await finishUploadAction(albumId, s.path, fd);
    set(i, f.ok ? { state: "done" } : { state: "failed", error: f.error });
  }

  async function pick(files: FileList | null) {
    if (!files?.length || busy) return;
    const list = [...files];
    setRows(list.map((f) => ({ name: f.name, state: "waiting" })));
    setBusy(true);
    // Two at a time: quick on Wi-Fi, still fine on mobile data.
    let next = 0;
    await Promise.all([0, 1].map(async () => { while (next < list.length) { const i = next++; await one(list[i]!, i).catch(() => set(i, { state: "failed", error: "Something went wrong." })); } }));
    setBusy(false);
    if (input.current) input.current.value = "";
    await refreshAlbum(albumId);
    router.refresh();
    toast.success("Upload finished.");
  }

  const done = rows.filter((r) => r.state === "done").length;
  return (
    <div className="space-y-3">
      <label className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground transition-colors hover:border-brand/50 hover:bg-brand-light/30 ${busy ? "pointer-events-none opacity-60" : ""}`}
        onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void pick(e.dataTransfer.files); }}>
        <ImagePlus className="size-7 text-brand" aria-hidden />
        <span className="font-medium text-ink">Choose photos and videos</span>
        <span>or drop them here · photos of any size · videos up to 50 MB (MP4 plays on every phone)</span>
        <input ref={input} type="file" multiple accept="image/*,video/mp4,video/webm,video/quicktime,.mov" className="sr-only" onChange={(e) => void pick(e.target.files)} disabled={busy} />
      </label>
      {rows.length > 0 && (
        <div className="rounded-xl border border-border bg-card p-3" aria-live="polite">
          <p className="mb-2 text-sm font-medium text-ink">{busy ? `Uploading ${done} of ${rows.length}…` : `${done} of ${rows.length} added`}</p>
          <div className="mb-2 h-1.5 overflow-hidden rounded-full bg-muted"><div className="h-full rounded-full bg-brand transition-all" style={{ width: `${(done / rows.length) * 100}%` }} /></div>
          <ul className="max-h-48 space-y-1 overflow-y-auto text-xs">
            {rows.map((r, i) => (
              <li key={i} className="flex items-center gap-2">
                {r.state === "done" ? <CheckCircle2 className="size-3.5 text-brand" aria-hidden /> : r.state === "failed" ? <CircleAlert className="size-3.5 text-red-600" aria-hidden /> : r.state === "working" ? <Loader2 className="size-3.5 animate-spin text-muted-foreground" aria-hidden /> : <span className="size-3.5" />}
                <span className="min-w-0 flex-1 truncate text-ink">{r.name}</span>
                {r.error && <span className="text-red-700 dark:text-red-300">{r.error}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
