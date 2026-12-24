import Link from "next/link";
import { Award, BookOpen, CalendarCheck, CalendarDays, ChevronRight, ClipboardList, Clock, FileText, Home, LayoutGrid, Timer, type LucideIcon } from "lucide-react";
import { TileGrid, type Tile } from "@/components/portal/tiles";
import { SchoolLogo } from "@/components/brand/school-logo";
import type { SchoolBrand } from "@/lib/brand";
import type { StudentTab } from "@/lib/assignments";
import { cn } from "@/lib/utils";

/** The top of the student's pages: school colour flowing into navy, the portal's name, their greeting. */
export function StudentHeader({ brand, school, first, last, line }: { brand: SchoolBrand | null; school: string; first: string; last: string; line: string }) {
  return (
    <header className="bg-duo relative -mx-4 -mt-8 overflow-hidden rounded-b-[2.25rem] px-5 pb-20 pt-8 text-white sm:mx-0 sm:mt-0 sm:rounded-[2rem] sm:px-8 sm:pb-20 sm:pt-8 print:hidden">
      {/* Soft light shapes, as on the reference: a glow top-right and a ring bottom-left. */}
      <span aria-hidden className="pointer-events-none absolute -right-16 -top-20 size-64 rounded-full bg-white/10 blur-2xl" />
      <span aria-hidden className="pointer-events-none absolute -bottom-24 -left-10 size-56 rounded-full border-[28px] border-white/5" />
      <div className="relative flex items-center gap-3">
        {brand && <SchoolLogo brand={brand} className="size-10 rounded-xl ring-0" />}
        <span className="min-w-0">
          <span className="block font-heading text-lg font-bold leading-tight">Student Portal</span>
          <span className="block truncate text-xs font-medium text-white/80">{school}</span>
        </span>
        <span aria-hidden className="ml-auto flex size-12 shrink-0 items-center justify-center rounded-full bg-white/95 font-heading text-base font-bold text-royal-dark shadow-lg ring-4 ring-white/25">
          {first.charAt(0)}{last.charAt(0)}
        </span>
      </div>
      <h1 className="relative mt-7 font-heading text-[28px] font-bold leading-tight tracking-tight sm:text-[34px]">Hello, {first} <span aria-hidden>👋</span></h1>
      <p className="relative mt-1 text-[15px] text-white/85">{line}</p>
    </header>
  );
}

/** A white card that overlaps the bottom of the header (where the reference has its search box). */
export function HeaderCard({ children }: { children: React.ReactNode }) {
  return <div className="glass relative z-10 -mt-10 mb-6 rounded-2xl px-5 py-4 sm:mx-6">{children}</div>;
}

/** The quick-access tiles, three to a row. Only the pages this student actually has. */
export function QuickTiles({ portal, tests, quizzes }: { portal: boolean; tests: boolean; quizzes: boolean }) {
  const all: Tile[] = [
    ...(portal ? [
      { href: "/my-day?tab=timetable", label: "Timetable", hint: "This week's lessons", icon: CalendarDays, tone: "violet" },
      { href: "/my-day?tab=lessons", label: "Lessons", hint: "Notes and links", icon: BookOpen, tone: "orange" },
      { href: "/my-day?tab=assignments", label: "Assignments", hint: "Tasks and hand-ins", icon: ClipboardList, tone: "blue" },
    ] as Tile[] : []),
    ...(portal && tests ? [{ href: "/my-day?tab=tests", label: "Tests", hint: "Online tests", icon: Timer, tone: "pink" } as Tile] : []),
    ...(portal ? [{ href: "/my-day?tab=results", label: "Report card", hint: "Your results", icon: Award, tone: "amber" } as Tile] : []),
    ...(quizzes ? [{ href: "#upcoming-h", label: "Quizzes", hint: "After each lesson", icon: FileText, tone: "green" } as Tile] : []),
    { href: "#days-h", label: "Attendance", hint: "Your last 90 days", icon: CalendarCheck, tone: portal ? "green" : "blue" },
  ];
  return (
    <section aria-labelledby="quick-h" className="mb-6 scroll-mt-4">
      <h2 id="quick-h" className="mb-3 font-heading text-lg font-semibold text-ink">Quick access</h2>
      <TileGrid tiles={all} cols="grid-cols-3" compact />
    </section>
  );
}

export type UpcomingItem = { key: string; href: string; title: string; subject: string; day: string; time: string; pill: { label: string; tone: "live" | "soon" | "done" | "off" } };
const PILL = {
  live: "bg-brand text-white",
  soon: "bg-royal-light text-royal-dark dark:text-royal",
  done: "bg-emerald-50 text-emerald-800 dark:bg-emerald-500/10 dark:text-emerald-300",
  off: "bg-muted text-muted-foreground",
} as const;

/** Tests and quizzes in one list: a date block, the subject and times, and where each one stands. */
export function Upcoming({ items, tz, more }: { items: UpcomingItem[]; tz: string; more: boolean }) {
  const part = (iso: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { ...o, timeZone: tz }).format(new Date(iso));
  return (
    <section className="surface mt-4 scroll-mt-4 rounded-2xl p-5" aria-labelledby="upcoming-h" id="upcoming">
      <div className="mb-3 flex items-baseline justify-between">
        <h2 id="upcoming-h" className="font-heading text-lg font-semibold text-ink">Upcoming</h2>
        {more && <Link href="/my-day?tab=tests" className="text-sm font-medium text-brand">View all</Link>}
      </div>
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing coming up. Tests and quizzes show here when your teachers set them.</p>
      ) : (
        <ul className="space-y-2.5">
          {items.map((x) => (
            <li key={x.key}>
              <Link href={x.href} className={cn("group flex items-center gap-3 rounded-2xl border bg-card p-3 transition-colors hover:bg-muted/40", x.pill.tone === "live" ? "border-brand" : "border-border")}>
                <span aria-hidden className="flex w-14 shrink-0 flex-col items-center rounded-xl bg-royal-light py-1.5 text-royal-dark dark:text-royal">
                  <span className="text-[10px] font-semibold uppercase tracking-wide">{part(x.day, { month: "short" })}</span>
                  <span className="font-heading text-xl font-bold leading-6 tabular-nums">{part(x.day, { day: "numeric" })}</span>
                  <span className="text-[10px] font-medium">{part(x.day, { weekday: "short" })}</span>
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-start justify-between gap-2">
                    <span className="line-clamp-2 font-semibold leading-snug text-ink">{x.title}</span>
                    <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold", PILL[x.pill.tone])}>{x.pill.label}</span>
                  </span>
                  <span className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground"><BookOpen aria-hidden className="size-3.5 shrink-0" /><span className="min-w-0 truncate">{x.subject}</span></span>
                  <span className="mt-0.5 flex items-start gap-1.5 text-xs text-muted-foreground"><Clock aria-hidden className="mt-px size-3.5 shrink-0" />{x.time}</span>
                </span>
                <ChevronRight aria-hidden className="hidden size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5 sm:block" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Phones: the main pages within thumb reach. */
export function BottomBar({ tab }: { tab: StudentTab }) {
  const items: { key: StudentTab; label: string; icon: LucideIcon }[] = [
    { key: "today", label: "Home", icon: Home },
    { key: "timetable", label: "Timetable", icon: CalendarDays },
    { key: "assignments", label: "Tasks", icon: ClipboardList },
    { key: "results", label: "Results", icon: Award },
  ];
  const more = tab === "lessons" || tab === "tests";
  const item = (href: string, label: string, Icon: LucideIcon, on: boolean) => (
    <li key={label} className="flex-1">
      <Link href={href} aria-current={on ? "page" : undefined} className="flex min-h-15 flex-col items-center justify-center gap-1 text-[11px] font-medium">
        <span className={cn("flex h-7 w-12 items-center justify-center rounded-full transition-colors", on ? "bg-brand-light text-brand" : "text-muted-foreground")}><Icon aria-hidden className="size-5" /></span>
        <span className={on ? "font-semibold text-ink" : "text-muted-foreground"}>{label}</span>
      </Link>
    </li>
  );
  return (
    <nav aria-label="My pages" className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-white/95 pb-[env(safe-area-inset-bottom)] shadow-[0_-8px_24px_-16px_rgb(16_38_62/0.25)] backdrop-blur dark:bg-card/95 sm:hidden print:hidden">
      <ul className="flex">
        {items.map((i) => item(i.key === "today" ? "/my-day" : `/my-day?tab=${i.key}`, i.label, i.icon, tab === i.key))}
        {item("/my-day#quick-h", "More", LayoutGrid, more)}
      </ul>
    </nav>
  );
}
