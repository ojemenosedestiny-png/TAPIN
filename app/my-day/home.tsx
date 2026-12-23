import Link from "next/link";
import { Award, BookOpen, CalendarCheck, CalendarDays, ClipboardList, FileText, Home, Timer, type LucideIcon } from "lucide-react";
import { TileGrid, type Tile } from "@/components/portal/tiles";
import { SchoolLogo } from "@/components/brand/school-logo";
import type { SchoolBrand } from "@/lib/brand";
import type { StudentTab } from "@/lib/assignments";
import { cn } from "@/lib/utils";

/** The top of the student's pages: school colour flowing into blue, their greeting and today's arrival. */
export function StudentHeader({ brand, school, first, last, line }: { brand: SchoolBrand | null; school: string; first: string; last: string; line: string }) {
  return (
    <header className="bg-duo relative -mx-4 -mt-8 overflow-hidden rounded-b-[2rem] px-5 pb-16 pt-8 text-white sm:mx-0 sm:mt-0 sm:rounded-[2rem] sm:px-8 sm:pb-16 sm:pt-8 print:hidden">
      {/* Soft light shapes, as on the reference: a glow top-right and a ring bottom-left. */}
      <span aria-hidden className="pointer-events-none absolute -right-16 -top-20 size-64 rounded-full bg-white/10 blur-2xl" />
      <span aria-hidden className="pointer-events-none absolute -bottom-24 -left-10 size-56 rounded-full border-[28px] border-white/5" />
      <div className="relative flex items-center gap-3">
        {brand && <SchoolLogo brand={brand} className="size-10 rounded-xl ring-0" />}
        <p className="min-w-0 truncate text-sm font-medium text-white/85">{school}</p>
        <span aria-hidden className="ml-auto flex size-12 shrink-0 items-center justify-center rounded-full bg-white/95 font-heading text-base font-bold text-royal-dark shadow-lg ring-4 ring-white/25">
          {first.charAt(0)}{last.charAt(0)}
        </span>
      </div>
      <h1 className="relative mt-5 font-heading text-[28px] font-bold leading-tight tracking-tight sm:text-[34px]">Hello, {first}</h1>
      <p className="relative mt-1 text-[15px] text-white/85">{line}</p>
    </header>
  );
}

/** A white card that overlaps the bottom of the header (where the reference has its search box). */
export function HeaderCard({ children }: { children: React.ReactNode }) {
  return <div className="glass relative z-10 -mt-10 mb-6 rounded-2xl px-5 py-4 sm:mx-6">{children}</div>;
}

/** The quick-access tiles. Only the pages this student actually has. */
export function QuickTiles({ portal, tests, quizzes }: { portal: boolean; tests: boolean; quizzes: boolean }) {
  const all: Tile[] = [
    ...(portal ? [
      { href: "/my-day?tab=timetable", label: "Timetable", hint: "This week's lessons", icon: CalendarDays, tone: "violet" },
      { href: "/my-day?tab=lessons", label: "Lessons", hint: "Notes and links", icon: BookOpen, tone: "orange" },
      { href: "/my-day?tab=assignments", label: "Assignments", hint: "Tasks and hand-ins", icon: ClipboardList, tone: "blue" },
    ] as Tile[] : []),
    ...(portal && tests ? [{ href: "/my-day?tab=tests", label: "Tests", hint: "Online tests", icon: Timer, tone: "pink" } as Tile] : []),
    ...(portal ? [{ href: "/my-day?tab=results", label: "Report card", hint: "Your results", icon: Award, tone: "amber" } as Tile] : []),
    ...(quizzes ? [{ href: "#quiz-h", label: "Quizzes", hint: "After each lesson", icon: FileText, tone: "green" } as Tile] : []),
    { href: "#days-h", label: "Attendance", hint: "Your last 90 days", icon: CalendarCheck, tone: portal ? "green" : "blue" },
  ];
  // Whole rows only: an odd tile out is Attendance (its list is just below the tiles anyway).
  const tiles = all.length % 2 ? all.filter((t) => t.label !== "Attendance") : all;
  return (
    <section aria-labelledby="quick-h" className="mb-6">
      <h2 id="quick-h" className="mb-3 font-heading text-lg font-semibold text-ink">Quick access</h2>
      <TileGrid tiles={tiles} />
    </section>
  );
}

/** Phones: the main pages within thumb reach. */
export function BottomBar({ tab, tests }: { tab: StudentTab; tests: boolean }) {
  const items: { key: StudentTab; label: string; icon: LucideIcon }[] = [
    { key: "today", label: "Home", icon: Home },
    { key: "timetable", label: "Timetable", icon: CalendarDays },
    { key: "assignments", label: "Tasks", icon: ClipboardList },
    ...(tests ? [{ key: "tests" as const, label: "Tests", icon: Timer }] : []),
    { key: "results", label: "Results", icon: Award },
  ];
  return (
    <nav aria-label="My pages" className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-card/95 pb-[env(safe-area-inset-bottom)] backdrop-blur sm:hidden print:hidden">
      <ul className="flex">
        {items.map((i) => (
          <li key={i.key} className="flex-1">
            <Link href={i.key === "today" ? "/my-day" : `/my-day?tab=${i.key}`} aria-current={tab === i.key ? "page" : undefined}
              className={cn("flex min-h-14 flex-col items-center justify-center gap-0.5 text-[11px] font-medium", tab === i.key ? "text-royal" : "text-muted-foreground")}>
              <i.icon aria-hidden className="size-5" />{i.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
