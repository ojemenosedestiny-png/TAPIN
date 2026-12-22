"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ChevronLeft, ChevronRight, EyeOff, Eye, FileText, Link2, Presentation } from "lucide-react";
import { Button } from "@/components/ui/button";
import { createClient } from "@/lib/supabase/client";
import { COVERAGE, type BoardResource, type BoardState } from "@/lib/lesson-loop";
import type { Coverage } from "@/lib/scheme";
import type { ActionState } from "@/components/forms/field";
import { cn } from "@/lib/utils";
import { controlBoard, endMyLesson, rateLesson } from "./actions";

/** Refreshes the page when this teacher's lesson changes elsewhere (a tap at the reader, the board, the 5-minute job). */
export function LessonPing({ channel }: { channel: string }) {
  const router = useRouter();
  useEffect(() => {
    const sb = createClient();
    const ch = sb.channel(channel).on("broadcast", { event: "refresh" }, () => router.refresh()).subscribe();
    const poll = setInterval(() => router.refresh(), 60_000);
    return () => { clearInterval(poll); void sb.removeChannel(ch); };
  }, [channel, router]);
  return null;
}

const report = (r: ActionState) => { if (!r.ok) toast.error(r.errors?._form ?? "That didn't work. Please try again."); };

export function BoardControls({ lessonId, state, slides, resources, hasBoard }: {
  lessonId: string; state: BoardState; slides: number; resources: BoardResource[]; hasBoard: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const act = (input: Parameters<typeof controlBoard>[1]) => start(async () => { const r = await controlBoard(lessonId, input); report(r); if (r.ok) router.refresh(); });
  if (!hasBoard) return <p className="text-sm text-muted-foreground">This lesson has no classroom board. Set the class&apos;s home room on the Devices page.</p>;
  return (
    <div className="space-y-4" aria-busy={pending}>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="outline" disabled={pending || state.resourceId === null && state.slide <= 0} onClick={() => act({ kind: "slide", slide: Math.max(0, state.slide - 1) })}>
          <ChevronLeft className="size-4" /> Previous
        </Button>
        <p className="min-w-24 text-center text-sm text-ink" aria-live="polite">{state.resourceId ? "Showing a resource" : slides ? `Slide ${state.slide + 1} of ${slides}` : "Topic and objectives"}</p>
        <Button type="button" variant="outline" disabled={pending || (state.resourceId === null && state.slide >= slides - 1)} onClick={() => act({ kind: "slide", slide: state.resourceId ? state.slide : Math.min(slides - 1, state.slide + 1) })}>
          Next <ChevronRight className="size-4" />
        </Button>
        <Button type="button" variant={state.blank ? "default" : "outline"} disabled={pending} onClick={() => act({ kind: "blank", blank: !state.blank })} className="ml-auto">
          {state.blank ? <><Eye className="size-4" /> Show the board</> : <><EyeOff className="size-4" /> Blank the board</>}
        </Button>
      </div>
      {resources.length > 0 && (
        <ul className="space-y-2">
          {resources.map((r) => {
            const on = state.resourceId === r.id;
            return (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-3 py-2">
                <span className="flex min-w-0 items-center gap-2 text-sm text-ink">
                  {r.kind === "link" ? <Link2 className="size-4 shrink-0 text-muted-foreground" aria-hidden /> : <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
                  <span className="truncate">{r.title}</span>
                </span>
                <Button type="button" size="sm" variant={on ? "default" : "outline"} disabled={pending} onClick={() => act({ kind: "resource", resourceId: on ? null : r.id })}>
                  <Presentation className="size-4" /> {on ? "Back to slides" : "Show on board"}
                </Button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function CoverageForm({ submit, label }: { submit: (c: Coverage, note: string | null) => Promise<ActionState>; label: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [coverage, setCoverage] = useState<Coverage | null>(null);
  const [note, setNote] = useState("");
  return (
    <div className="space-y-3">
      <div className="grid gap-2 sm:grid-cols-3" role="group" aria-label="How much of the topic was covered">
        {COVERAGE.map((c) => (
          <button key={c.value} type="button" aria-pressed={coverage === c.value} onClick={() => setCoverage(c.value)}
            className={cn("min-h-10 rounded-lg border px-3 text-sm font-medium", coverage === c.value ? "border-brand bg-brand-light text-brand-dark" : "border-border text-ink hover:bg-muted")}>
            {c.label}
          </button>
        ))}
      </div>
      {coverage && coverage !== "full" && (
        <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="What's left? (optional)" aria-label="What's left (optional)"
          className="h-9 w-full rounded-md border border-input bg-card px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50" />
      )}
      <Button type="button" disabled={!coverage || pending} onClick={() => start(async () => {
        const r = await submit(coverage!, note.trim() || null);
        report(r);
        if (r.ok) { toast.success(r.ok); router.refresh(); }
      })}>{pending ? "Saving…" : label}</Button>
    </div>
  );
}

export function EndLesson({ lessonId }: { lessonId: string }) {
  return <CoverageForm label="End lesson" submit={(coverage, note) => endMyLesson(lessonId, { coverage, note })} />;
}

export function RateLesson({ lessonId }: { lessonId: string }) {
  return <CoverageForm label="Save" submit={(coverage, note) => rateLesson(lessonId, { coverage, note })} />;
}
