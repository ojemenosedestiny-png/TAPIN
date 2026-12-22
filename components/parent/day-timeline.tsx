import { BookOpen, Bus, Camera, ClipboardCheck, DoorOpen, HeartPulse, LogIn, ShoppingBag, UtensilsCrossed, CircleSlash } from "lucide-react";
import { MomentImage } from "./moment-image";
import { cn } from "@/lib/utils";
import type { TimelineItem } from "@/lib/timeline";

const ICON = { arrived: LogIn, lesson: BookOpen, purchase: ShoppingBag, no_lunch: UtensilsCrossed, sick_bay: HeartPulse, left: DoorOpen, absent: CircleSlash, moment: Camera, quiz: ClipboardCheck } as const;

function Items({ items }: { items: TimelineItem[] }) {
  return (
    <ol className="relative mt-3 space-y-3 border-l border-border pl-5">
      {items.map((i, n) => {
        const Icon = i.kind === "left" && i.title.startsWith("Left on the bus") ? Bus : ICON[i.kind];
        return (
          <li key={`${i.at}-${n}`} className="relative">
            <span aria-hidden className={cn("absolute -left-[31px] flex size-5 items-center justify-center rounded-full ring-4 ring-card",
              i.tone === "warn" ? "bg-amber-100 text-amber-800" : i.tone === "info" ? "bg-slate-100 text-slate-700" : "bg-brand-light text-brand-dark")}>
              <Icon className="size-3" />
            </span>
            <p className={cn("text-sm", i.tone === "warn" ? "font-medium text-amber-900" : "text-ink")}>{i.title}</p>
            {i.lines.map((l, k) => <p key={k} className="text-xs text-muted-foreground">{l}</p>)}
            {i.image && i.momentId && <MomentImage src={i.image} momentId={i.momentId} />}
          </li>
        );
      })}
    </ol>
  );
}

const dayName = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-NG", { weekday: "long", day: "numeric", month: "short", timeZone: "UTC" });

/** Today's day, then earlier days (folded). */
export function DayTimeline({ days, first }: { days: { date: string; items: TimelineItem[] }[]; first: string }) {
  const [today, ...earlier] = days;
  const past = earlier.filter((d) => d.items.length);
  return (
    <div className="mt-5 rounded-xl border border-border p-4">
      <p className="text-sm font-medium text-ink">{first}&apos;s day</p>
      {today && today.items.length ? <Items items={today.items} /> : <p className="mt-2 text-sm text-muted-foreground">Nothing yet today.</p>}
      {past.length > 0 && (
        <div className="mt-4 divide-y divide-border border-t border-border">
          {past.map((d) => (
            <details key={d.date} className="group py-2">
              <summary className="cursor-pointer text-sm text-muted-foreground hover:text-ink">{dayName(d.date)}</summary>
              <Items items={d.items} />
            </details>
          ))}
        </div>
      )}
    </div>
  );
}
