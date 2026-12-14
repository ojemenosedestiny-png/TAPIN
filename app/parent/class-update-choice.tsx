"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { CLASS_UPDATE_MODES, MODE_HINT, MODE_LABEL, type ClassUpdateMode } from "@/lib/class-updates";
import { chooseClassUpdates } from "./class-update-actions";

/** Lesson updates on WhatsApp for one child: off, first lesson, every lesson (grouped), or only if something is unusual. */
export function ClassUpdateChoice({ studentId, first, current }: { studentId: string; first: string; current: ClassUpdateMode }) {
  const [value, setValue] = useState(current);
  const [pending, start] = useTransition();
  const choose = (m: ClassUpdateMode) => start(async () => {
    const prev = value;
    setValue(m);
    const r = await chooseClassUpdates(studentId, m);
    if (r.ok) toast.success(m === "off" ? `No lesson updates for ${first}.` : `Lesson updates for ${first}: ${MODE_LABEL[m].toLowerCase()}.`);
    else { setValue(prev); toast.error(r.error ?? "Couldn't save."); }
  });
  return (
    <div className="mt-5 rounded-xl border border-border p-4">
      <p id={`cu-${studentId}`} className="text-sm font-medium text-ink">Lesson updates on WhatsApp</p>
      <div role="radiogroup" aria-labelledby={`cu-${studentId}`} className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
        {CLASS_UPDATE_MODES.map((m) => (
          <button key={m} type="button" role="radio" aria-checked={value === m} disabled={pending} onClick={() => choose(m)}
            className={cn("motion-press rounded-xl px-3 py-2.5 text-left text-sm ring-1 ring-inset",
              value === m ? "bg-brand-light text-brand-dark ring-brand/30" : "bg-card text-muted-foreground ring-border hover:text-ink")}>
            <span className="block font-medium">{MODE_LABEL[m]}</span>
            <span className="block text-xs">{MODE_HINT[m]}</span>
          </button>
        ))}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">You can also reply UPDATES OFF, UPDATES FIRST, UPDATES ALL or UPDATES EXCEPTIONS on WhatsApp.</p>
    </div>
  );
}
