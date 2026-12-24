import Link from "next/link";
import { ChevronRight, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

export const TILE_TONE = {
  violet: ["bg-violet-50 dark:bg-violet-500/10", "bg-violet-600"],
  orange: ["bg-orange-50 dark:bg-orange-500/10", "bg-orange-500"],
  blue: ["bg-royal-light dark:bg-royal/10", "bg-royal"],
  green: ["bg-emerald-50 dark:bg-emerald-500/10", "bg-emerald-600"],
  pink: ["bg-rose-50 dark:bg-rose-500/10", "bg-rose-500"],
  amber: ["bg-amber-50 dark:bg-amber-500/10", "bg-amber-500"],
  teal: ["bg-teal-50 dark:bg-teal-500/10", "bg-teal-600"],
} as const;
export type TileTone = keyof typeof TILE_TONE;
export type Tile = { href: string; label: string; hint: string; icon: LucideIcon; tone: TileTone; badge?: number };

/** Soft tinted tiles with a round colour icon: the portals' quick access. */
export function TileGrid({ tiles, cols = "grid-cols-2 sm:grid-cols-3", compact = false }: { tiles: Tile[]; cols?: string; compact?: boolean }) {
  return (
    <ul className={cn("grid gap-3", cols)}>
      {tiles.map((t) => (
        <li key={t.label}>
          <Link href={t.href} className={cn("group relative flex h-full flex-col rounded-2xl ring-1 ring-black/[0.04] transition-all hover:-translate-y-0.5 hover:shadow-[var(--shadow-lift)] focus-visible:outline-2 focus-visible:outline-ring dark:ring-white/5", compact ? "p-3" : "p-4", TILE_TONE[t.tone][0])}>
            {!!t.badge && <span className="absolute right-3 top-3 rounded-full bg-royal px-2 text-xs font-semibold leading-5 text-white tabular-nums">{t.badge}<span className="sr-only"> new</span></span>}
            <span aria-hidden className={cn("flex items-center justify-center rounded-full text-white shadow-[0_8px_18px_-6px_rgb(16_38_62/0.45)] ring-4 ring-white/70 dark:ring-white/5", compact ? "size-10" : "size-11", TILE_TONE[t.tone][1])}><t.icon className={compact ? "size-[18px]" : "size-5"} /></span>
            <span className={cn("font-semibold leading-tight text-ink", compact ? "mt-2.5 text-[13px]" : "mt-3")}>{t.label}</span>
            <span className={cn("mt-0.5 flex items-center justify-between gap-1 text-muted-foreground", compact ? "text-[11px]" : "text-xs")}>
              <span className="line-clamp-2 min-w-0">{t.hint}</span><ChevronRight aria-hidden className="size-4 shrink-0 transition-transform group-hover:translate-x-0.5" />
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
