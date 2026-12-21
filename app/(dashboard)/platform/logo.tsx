"use client";

import { startTransition, useActionState, useRef, useState } from "react";
import { ImagePlus } from "lucide-react";
import { toast } from "sonner";
import { Logo } from "@/components/brand/logo";
import { Button } from "@/components/ui/button";
import { useActionFeedback } from "@/components/forms/field";
import { logoPng } from "@/lib/image";
import { setLogo, type FormState } from "./actions";

const asDataUrl = (blob: Blob) => new Promise<string>((ok, no) => {
  const r = new FileReader();
  r.onload = () => ok(String(r.result));
  r.onerror = () => no(new Error("Could not read that picture."));
  r.readAsDataURL(blob);
});

/** Chooses a logo and shows it. Inside a form it goes along as the hidden field "logo". */
export function LogoPicker({ url = null, busy = false, error, onPick }: { url?: string | null; busy?: boolean; error?: string; onPick?: (dataUrl: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState("");
  const [working, setWorking] = useState(false);
  const choose = async (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      toast.error("Choose an image file (PNG or JPEG).");
      return;
    }
    setWorking(true);
    try {
      const data = await asDataUrl(await logoPng(file));
      setPicked(data);
      onPick?.(data);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setWorking(false);
    }
  };
  const shown = picked || url;
  return (
    <div className="flex items-center gap-4">
      <span className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-xl border border-border bg-white">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {shown ? <img src={shown} alt="School logo" className="size-full object-contain p-1" /> : <Logo className="size-10 opacity-40" title="No logo yet" />}
      </span>
      <div>
        <Button type="button" variant="outline" size="sm" disabled={working || busy} onClick={() => input.current?.click()}>
          <ImagePlus className="size-4" aria-hidden /> {working || busy ? "Working…" : shown ? "Change logo" : "Choose logo"}
        </Button>
        {error ? <p className="mt-1 text-sm text-red-700">{error}</p> : <p className="mt-1 text-xs text-muted-foreground">PNG with a transparent background looks best.</p>}
      </div>
      {!onPick && <input type="hidden" name="logo" value={picked} />}
      <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" tabIndex={-1} aria-hidden
        onChange={(e) => { void choose(e.target.files?.[0]); e.target.value = ""; }} />
    </div>
  );
}

/** Changes the logo straight away, on a school's page. */
export function SchoolLogoForm({ schoolId, url }: { schoolId: string; url: string | null }) {
  const [state, action, pending] = useActionState<FormState, FormData>(setLogo, {});
  useActionFeedback(state);
  return (
    <LogoPicker url={url} busy={pending} error={state.errors?._form} onPick={(data) => {
      const fd = new FormData();
      fd.set("id", schoolId);
      fd.set("logo", data);
      startTransition(() => action(fd));
    }} />
  );
}
