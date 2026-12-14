"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { setPhotoConsent } from "./moment-actions";

/**
 * Photo consent for Moments, with a short explanation. No answer counts as no. Saying no (or changing to no) removes
 * the child's copies, and they stay blurred in everyone else's photos.
 */
export function PhotoConsent({ studentId, first, current }: { studentId: string; first: string; current: "yes" | "no" | null }) {
  const [value, setValue] = useState(current);
  const [pending, start] = useTransition();
  const choose = (a: "yes" | "no") => start(async () => {
    if (a === "no" && value === "yes" && !confirm(`Stop Moments for ${first}? Their photos will be deleted within 24 hours.`)) return;
    const prev = value;
    setValue(a);
    const r = await setPhotoConsent(studentId, a);
    if (r.ok) toast.success(a === "yes" ? `${first} can appear in Moments.` : `${first} won't appear in Moments, and stays blurred.`);
    else { setValue(prev); toast.error(r.error ?? "Couldn't save."); }
  });
  return (
    <div className="mt-5 rounded-xl border border-border p-4">
      <p id={`pc-${studentId}`} className="text-sm font-medium text-ink">Photos in Moments</p>
      <p className="mt-1 text-xs text-muted-foreground">
        Teachers share a few photos a day. With your yes, you see {first} clearly in their photos; every other child is blurred, and other
        families see {first} blurred. Without it, {first} is blurred in every photo, including yours. Photos are deleted after a few weeks (never more than 90 days), and you
        can change your mind at any time. We never use face recognition. <a href="/privacy" className="underline">Privacy notice</a>
      </p>
      <div role="radiogroup" aria-labelledby={`pc-${studentId}`} className="mt-3 grid grid-cols-2 gap-2 sm:max-w-sm">
        {(["yes", "no"] as const).map((a) => (
          <button key={a} type="button" role="radio" aria-checked={value === a} disabled={pending} onClick={() => choose(a)}
            className={cn("rounded-xl px-3 py-2.5 text-sm font-medium ring-1 ring-inset", value === a ? "bg-brand-light text-brand-dark ring-brand/30" : "bg-card text-muted-foreground ring-border hover:text-ink")}>
            {a === "yes" ? "Yes" : "No"}
          </button>
        ))}
      </div>
      {value === null && <p className="mt-2 text-xs text-muted-foreground">You haven&apos;t answered yet, so {first} is blurred.</p>}
    </div>
  );
}
