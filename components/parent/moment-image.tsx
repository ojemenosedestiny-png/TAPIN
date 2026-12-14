"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { reportMomentAction } from "@/app/parent/moment-actions";

/** A Moment in the parent's timeline: no download button, and any parent can report it (hidden at once). */
export function MomentImage({ src, momentId }: { src: string; momentId: string }) {
  const [hidden, setHidden] = useState(false);
  const [pending, start] = useTransition();
  if (hidden) return <p className="mt-1 text-xs text-muted-foreground">Reported. It&apos;s hidden until the school has looked at it.</p>;
  const report = () => {
    const reason = prompt("What's wrong with this photo? The school will look at it; it's hidden for everyone until then.");
    if (!reason || reason.trim().length < 2) return;
    start(async () => {
      const r = await reportMomentAction(momentId, reason.trim().slice(0, 300));
      if (r.ok) { setHidden(true); toast.success("Thank you. The photo is hidden until the school reviews it."); }
      else toast.error(r.error ?? "Couldn't send.");
    });
  };
  return (
    <div className="mt-2">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} alt="A photo from school, with other children blurred" loading="lazy" draggable={false} onContextMenu={(e) => e.preventDefault()}
        className="max-h-80 w-full max-w-md select-none rounded-lg object-contain" />
      <button type="button" onClick={report} disabled={pending} className="mt-1 text-xs text-muted-foreground underline-offset-2 hover:underline">Report this photo</button>
    </div>
  );
}
