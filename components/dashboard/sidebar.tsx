"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { LogOut, Menu, X } from "lucide-react";
import { Wordmark } from "@/components/brand/logo";
import { SchoolWordmark } from "@/components/brand/school-logo";
import type { SchoolBrand } from "@/lib/brand";
import { ThemeToggle } from "@/components/theme/theme";
import { cn } from "@/lib/utils";
import { logout } from "@/app/(auth)/login/actions";
import { OPEN_WHEN_SUSPENDED, roleLabel, type OrgKind, type Role } from "@/lib/auth/roles";
import type { Membership } from "@/lib/team";
import { RoleSwitcher } from "./role-switcher";
import { initials } from "./person-avatar";
import { navFor } from "./nav";
import type { Feature } from "@/lib/plans";

/** Menu headings, in order. A link not listed here goes under Workspace. */
const GROUPS = ["Workspace", "People", "Teaching", "Safety", "Money", "Communication", "TapIn", "Preferences"] as const;
const GROUP_OF: Record<string, (typeof GROUPS)[number]> = {
  "/students": "People", "/staff": "People", "/families": "People", "/classes": "People", "/cards": "People", "/enroll": "People", "/rooms": "People", "/services": "People",
  "/lessons": "Teaching", "/teach": "Teaching", "/scheme": "Teaching", "/lesson": "Teaching", "/quiz": "Teaching", "/results": "Teaching", "/tests": "Teaching",
  "/timetable": "Teaching", "/documents": "Teaching", "/notes": "Teaching", "/room": "Teaching", "/my-report": "Teaching",
  "/pickup": "Safety", "/emergency": "Safety", "/safety": "Safety", "/sick-bay": "Safety", "/incident-report": "Safety", "/transport": "Safety", "/devices": "Safety", "/alerts": "Safety",
  "/wallet": "Money", "/fees": "Money", "/expenses": "Money", "/payroll": "Money", "/my-pay": "Money", "/orders": "Money",
  "/messages": "Communication", "/announcements": "Communication", "/moments": "Communication", "/gallery": "Communication", "/website": "Communication", "/admissions": "Communication",
  "/platform": "TapIn", "/platform/billing": "TapIn", "/platform/health": "TapIn", "/platform/payouts": "TapIn", "/platform/pricing": "TapIn", "/platform/quotes": "TapIn", "/platform/subscriptions": "TapIn",
  "/settings": "Preferences", "/help": "Preferences",
};

export function Sidebar({ role, name, schoolName, kind = "school", features, safety = false, pay = false, gallery = false, memberships = [], current = "", parentHere = false, brand: look = null, suspended = false, badges = {} }: { role: Role; name: string; schoolName: string | null; kind?: OrgKind | null; features?: Record<Feature, boolean>; safety?: boolean; /** May see the school's pay. */ pay?: boolean; /** On the media team (or an admin). */ gallery?: boolean; memberships?: Membership[]; current?: string; parentHere?: boolean; brand?: SchoolBrand | null; suspended?: boolean; /** Unread counts by menu link. */ badges?: Record<string, number> }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  // A feature that's switched off for the school is hidden from the menu (TapIn staff see everything).
  const items = navFor(role, kind).filter((i) => (!i.feature || role === "super_admin" || !features || features[i.feature]) && (!i.safetyOnly || safety) && (!i.payOnly || pay) && (!i.galleryOnly || gallery) && (!suspended || OPEN_WHEN_SUSPENDED.includes(i.area)));

  const matches = (h: string) => pathname === h || pathname.startsWith(`${h}/`);
  const groups = GROUPS.map((g) => ({ g, links: items.filter((i) => (GROUP_OF[i.href] ?? "Workspace") === g) })).filter((x) => x.links.length);
  const nav = (
    <nav aria-label="Main" className="flex flex-1 flex-col gap-4 overflow-y-auto px-3 py-2">
      {groups.map(({ g, links }) => (
      <div key={g} className="flex flex-col gap-0.5">
      <p className="px-3 pb-1.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#8294ad]">{g}</p>
      {links.map(({ href, label, icon: Icon }) => {
        const active = matches(href) && !items.some((o) => o.href.length > href.length && matches(o.href));
        return (
          <Link
            key={href}
            href={href}
            onClick={() => setOpen(false)}
            aria-current={active ? "page" : undefined}
            className={cn(
              "group relative flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors duration-150",
              "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
              active ? "bg-sidebar-accent text-white" : "text-sidebar-foreground hover:bg-white/[0.06] hover:text-white",
            )}
          >
            <Icon aria-hidden className={cn("size-[18px] shrink-0", active ? "text-white" : "text-sidebar-foreground group-hover:text-white")} />
            {label}
            {badges[href] ? <span className="ml-auto min-w-5 rounded-full bg-sidebar-primary px-1.5 text-center text-[11px] font-semibold leading-5 text-white tabular-nums" aria-label={`${badges[href]} unread`}>{badges[href]! > 99 ? "99+" : badges[href]}</span> : null}
          </Link>
        );
      })}
      </div>
      ))}
    </nav>
  );

  const footer = (
    <div className="space-y-3 border-t border-sidebar-border p-4">
      <RoleSwitcher memberships={memberships} current={current} parentHere={parentHere} />
      <ThemeToggle />
      <div className="flex items-center gap-3">
        <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-brand to-brand-dark text-xs font-semibold text-white ring-2 ring-card dark:from-brand-light dark:to-muted dark:text-brand">
          {initials(name)}
        </span>
        <div className="min-w-0 flex-1">
          <Link href="/account" onClick={() => setOpen(false)} className="block truncate text-sm font-semibold text-ink hover:text-brand">{name}</Link>
          <p className="truncate text-xs text-muted-foreground">{roleLabel(role, kind, memberships.find((m) => `${m.schoolId}:${m.role}` === current)?.title)}</p>
        </div>
        <form action={logout}>
          <button type="submit" aria-label="Sign out" title="Sign out"
            className="flex size-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-ring">
            <LogOut className="size-4" aria-hidden />
          </button>
        </form>
      </div>
    </div>
  );

  // A school with its own address has its own mark at the top; "Powered by TapIn" stays at the foot of every page.
  const own = look?.slug ? look : null;
  // On navy: TapIn's mark at the top, then the school in a card (its own logo and name when it has an address).
  const brand = (
    <div className="space-y-4 px-4 pb-3 pt-5">
      <div className="px-2"><Wordmark className="text-base" onDark /></div>
      {own ? (
        <div className="min-w-0 rounded-xl bg-white/[0.06] px-3 py-2.5 ring-1 ring-inset ring-white/10">
          <SchoolWordmark brand={{ ...own, motto: null }} logoClassName="size-8 rounded-lg text-sm" />
        </div>
      ) : schoolName ? (
        <p className="flex items-center gap-2 truncate rounded-xl bg-white/[0.06] px-3 py-2.5 text-xs font-medium text-white ring-1 ring-inset ring-white/10">
          <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-[#65d9a4]" />
          <span className="truncate">{schoolName}</span>
        </p>
      ) : null}
    </div>
  );

  return (
    <>
      {/* Mobile top bar */}
      <header className="side-scope sticky top-0 z-30 flex items-center justify-between bg-sidebar px-4 py-3 lg:hidden">
        {own ? <SchoolWordmark brand={{ ...own, motto: null }} className="pr-3" logoClassName="size-8 rounded-lg text-sm" /> : <Wordmark className="text-sm" markClassName="size-8" onDark />}
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label="Open menu"
          aria-expanded={open}
          className="rounded-lg p-2 text-white hover:bg-white/10"
        >
          <Menu className="size-5" />
        </button>
      </header>

      {/* Mobile drawer */}
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="absolute inset-0 bg-black/40 backdrop-blur-[2px]" onClick={() => setOpen(false)} />
          <div className="side-scope motion-rise absolute inset-y-0 left-0 flex w-72 max-w-[85vw] flex-col bg-sidebar shadow-2xl">
            <div className="flex items-start justify-between pr-3">
              {brand}
              <button type="button" onClick={() => setOpen(false)} aria-label="Close menu" className="mt-5 rounded-lg p-2 text-white hover:bg-white/10">
                <X className="size-5" />
              </button>
            </div>
            {nav}
            {footer}
          </div>
        </div>
      )}

      {/* Desktop sidebar */}
      <aside className="side-scope sticky top-0 hidden h-dvh w-[17rem] shrink-0 flex-col bg-sidebar lg:flex">
        {brand}
        {nav}
        {footer}
      </aside>
    </>
  );
}
