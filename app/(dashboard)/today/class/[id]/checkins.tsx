"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import type { Checkin } from "@/lib/wellbeing-server";
import { answerCheckinAction } from "../../checkin-actions";

/** Quiet notes for the class teacher: a child's pattern changed this week. No details, no parents. */
export function Checkins({ items }: { items: Checkin[] }) {
  const [answered, setAnswered] = useState<Record<string, Checkin["answer"]>>({});
  const [pending, start] = useTransition();
  const answer = (id: string, a: "checked_fine" | "raised") => start(async () => {
    const r = await answerCheckinAction(id, a);
    if (r.ok) { setAnswered((x) => ({ ...x, [id]: a })); toast.success(a === "raised" ? "Raised with the safety lead." : "Thank you. Marked as checked."); }
    else toast.error(r.error ?? "Couldn't save.");
  });
  return (
    <section className="surface mt-6 rounded-xl p-5" aria-labelledby="checkins">
      <h2 id="checkins" className="text-base font-semibold text-ink">Check-ins</h2>
      <p className="mt-1 text-sm text-muted-foreground">Only you see these. Have a quiet word, then mark what you found.</p>
      <ul className="mt-3 divide-y divide-border">
        {items.map((c) => {
          const a = answered[c.id] ?? c.answer;
          return (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
              <span className="text-sm text-ink">{c.note}</span>
              {a ? <span className="text-xs text-muted-foreground">{a === "raised" ? "Raised with the safety lead" : "Checked, fine"}</span> : (
                <span className="flex gap-2">
                  <Button size="sm" variant="outline" disabled={pending} onClick={() => answer(c.id, "checked_fine")}>Checked, fine</Button>
                  <Button size="sm" variant="outline" disabled={pending} onClick={() => answer(c.id, "raised")}>Raise with safety lead</Button>
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
