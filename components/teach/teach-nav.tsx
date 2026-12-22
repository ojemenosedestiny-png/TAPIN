import Link from "next/link";
import { cn } from "@/lib/utils";

const TABS = [
  { href: "/teach", label: "Overview" },
  { href: "/teach/timetable", label: "My timetable" },
  { href: "/teach/lessons", label: "Lesson history" },
] as const;

/** The teacher portal's own tabs. Scheme of work and quizzes stay on their existing pages. */
export function TeachNav({ current, extra }: { current: (typeof TABS)[number]["href"]; extra?: { scheme: boolean; quiz: boolean } }) {
  return (
    <nav aria-label="My teaching" className="-mx-1 mb-6 flex gap-1 overflow-x-auto px-1 pb-1">
      {TABS.map((t) => (
        <Link key={t.href} href={t.href} aria-current={current === t.href ? "page" : undefined}
          className={cn("shrink-0 rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors",
            current === t.href ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted hover:text-ink")}>
          {t.label}
        </Link>
      ))}
      {extra?.scheme && <Link href="/scheme" className="shrink-0 rounded-full px-3.5 py-1.5 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-ink">Scheme of work</Link>}
      {extra?.quiz && <Link href="/quiz" className="shrink-0 rounded-full px-3.5 py-1.5 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-ink">Quizzes</Link>}
    </nav>
  );
}

export const COVERAGE_TEXT = { full: "Covered fully", partial: "Partly covered", none: "Not covered" } as const;
export const COVERAGE_TONE = { full: "bg-emerald-50 text-emerald-800", partial: "bg-amber-50 text-amber-900", none: "bg-red-50 text-red-800" } as const;
