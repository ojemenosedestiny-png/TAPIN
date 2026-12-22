import type { Week } from "@/lib/teach-server";
import { cn } from "@/lib/utils";

const dayNum = (d: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${d}T12:00:00Z`));

/**
 * A week of periods: columns of days on a laptop, one day under another on a phone. `show` picks the second line of each
 * period: the class (a teacher's week) or the teacher (a class's week).
 */
export function WeekGrid({ week, today, show }: { week: Week; today: string; show: "class" | "teacher" }) {
  const days = week.days.filter((d) => d.cells.length || d.day <= 5);
  return (
    <div className={cn("grid grid-cols-1 gap-3", days.length > 5 ? "md:grid-cols-3 xl:grid-cols-6" : "md:grid-cols-5")}>
      {days.map((d) => (
        <section key={d.day} aria-label={d.name} className={cn("rounded-xl border bg-card p-3", d.date === today ? "border-primary ring-1 ring-primary/30" : "border-border")}>
          <h3 className="flex items-baseline justify-between text-sm font-semibold text-ink">
            {d.name}
            <span className={cn("text-xs font-normal", d.date === today ? "text-primary" : "text-muted-foreground")}>{d.date === today ? "Today" : dayNum(d.date)}</span>
          </h3>
          {d.cells.length === 0 ? (
            <p className="mt-3 text-xs text-muted-foreground">No periods</p>
          ) : (
            <ol className="mt-2 space-y-1.5">
              {d.cells.map((c) => (
                <li key={`${c.period}-${c.startsAt}-${c.classId}`} className={cn("rounded-lg px-2.5 py-2", c.subjectId ? "bg-primary/[0.06]" : "bg-muted/60")}>
                  <p className="text-[11px] tabular-nums text-muted-foreground">{c.startsAt}–{c.endsAt}</p>
                  <p className="truncate text-sm font-medium text-ink">{c.subject}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {show === "class" ? c.className : c.teacher ?? (c.subjectId ? "Teacher to be set" : "")}{c.room ? ` · ${c.room}` : ""}
                  </p>
                </li>
              ))}
            </ol>
          )}
        </section>
      ))}
    </div>
  );
}
