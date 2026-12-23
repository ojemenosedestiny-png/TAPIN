import Link from "next/link";
import { Award, BookOpen, CalendarCheck, ChevronRight, Images, MessageSquare, Receipt, ShieldCheck, Wallet } from "lucide-react";
import type { SchoolBrand } from "@/lib/brand";
import type { ChildTab } from "@/lib/parent-portal";
import { SchoolLogo } from "@/components/brand/school-logo";
import { PersonAvatar } from "@/components/dashboard/person-avatar";
import { AttendancePill } from "@/components/dashboard/status-pill";
import type { DayStatus } from "@/lib/reports";
import type { Tile } from "@/components/portal/tiles";

/** The parent home's greeting: the school's colour running into blue, as on the student home. */
export function ParentHeader({ brand, school, name, line }: { brand: SchoolBrand | null; school: string; name: string | null; line: string }) {
  const first = name?.trim().split(/\s+/)[0] ?? null;
  const initials = (name ?? "").trim().split(/\s+/).slice(0, 2).map((w) => w.charAt(0)).join("").toUpperCase();
  return (
    <header className="bg-duo relative -mx-4 -mt-6 overflow-hidden rounded-b-[2rem] px-5 pb-16 pt-7 text-white sm:mx-0 sm:mt-0 sm:rounded-[2rem] sm:px-8 print:hidden">
      <span aria-hidden className="pointer-events-none absolute -right-16 -top-20 size-64 rounded-full bg-white/10 blur-2xl" />
      <span aria-hidden className="pointer-events-none absolute -bottom-24 -left-10 size-56 rounded-full border-[28px] border-white/5" />
      <div className="relative flex items-center gap-3">
        {brand && <SchoolLogo brand={brand} className="size-10 rounded-xl ring-0" />}
        <p className="min-w-0 truncate text-sm font-medium text-white/85">{school}</p>
        {initials && (
          <span aria-hidden className="ml-auto flex size-12 shrink-0 items-center justify-center rounded-full bg-white/95 font-heading text-base font-bold text-royal-dark shadow-lg ring-4 ring-white/25">{initials}</span>
        )}
      </div>
      <h1 className="relative mt-5 font-heading text-[28px] font-bold leading-tight tracking-tight sm:text-[34px]">{first ? `Hello, ${first}` : "Hello"}</h1>
      <p className="relative mt-1 text-[15px] text-white/85">{line}</p>
    </header>
  );
}

export type KidToday = { id: string; name: string; className: string | null; photo: string | null; status: DayStatus | null };

/** The card over the header's edge: every child and how their day is going, each a way into their page. */
export function ChildrenCard({ kids }: { kids: KidToday[] }) {
  return (
    <nav aria-label="Your children" className="glass relative z-10 -mt-10 mb-6 rounded-2xl p-2 sm:mx-6">
      <ul className="divide-y divide-border/60">
        {kids.map((k) => (
          <li key={k.id}>
            <Link href={`/parent/child/${k.id}`} className="flex items-center gap-3 rounded-xl px-3 py-2.5 transition-colors hover:bg-royal-light/60">
              <PersonAvatar name={k.name} src={k.photo} size="sm" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold text-ink">{k.name}</span>
                <span className="block truncate text-xs text-muted-foreground">{k.className ?? "No class"}</span>
              </span>
              {k.status ? <AttendancePill status={k.status} /> : <span className="text-xs text-muted-foreground">No school today</span>}
              <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

const TAB_TILE: Partial<Record<ChildTab, Omit<Tile, "href">>> = {
  fees: { label: "Fees", hint: "Bills and receipts", icon: Receipt, tone: "violet" },
  wallet: { label: "Wallet", hint: "Pocket money", icon: Wallet, tone: "blue" },
  pickup: { label: "Pick-up", hint: "Who can collect", icon: ShieldCheck, tone: "teal" },
  photos: { label: "Moments", hint: "Photos from school", icon: Images, tone: "pink" },
  results: { label: "Results", hint: "Report cards", icon: Award, tone: "amber" },
  learning: { label: "Learning", hint: "Lessons and quizzes", icon: BookOpen, tone: "orange" },
  attendance: { label: "Attendance", hint: "Days in school", icon: CalendarCheck, tone: "green" },
};
const ORDER: ChildTab[] = ["fees", "wallet", "pickup", "photos", "results", "learning", "attendance"];

/** A child's pages as tiles (only the ones their school has switched on). */
export function childTiles(id: string, tabs: ChildTab[]): Tile[] {
  return ORDER.filter((t) => tabs.includes(t)).map((t) => ({ ...TAB_TILE[t]!, href: `/parent/child/${id}?tab=${t}` }));
}

export function messagesTile(unread: number): Tile {
  return { href: "/parent/messages", label: "Messages", hint: unread ? `${unread} new ${unread === 1 ? "reply" : "replies"}` : "Write to the school", icon: MessageSquare, tone: "blue", badge: unread };
}

/** Whole rows only: drop Attendance when the count is odd (each child's card shows attendance anyway). */
export function evenTiles(tiles: Tile[]): Tile[] {
  return tiles.length % 2 ? tiles.filter((t) => t.label !== "Attendance") : tiles;
}
