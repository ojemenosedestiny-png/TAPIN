"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Bell, ChevronRight, ShieldCheck } from "lucide-react";
import { roleLabel, type OrgKind, type Role } from "@/lib/auth/roles";
import type { Membership } from "@/lib/team";
import { navFor } from "./nav";

/** The desktop bar above every page: where you are, the alerts bell and who you're signed in as. */
export function TopBar({ role, kind, title }: { role: Role; kind: OrgKind | null; title?: Membership["title"] }) {
  const pathname = usePathname();
  const items = navFor(role, kind ?? "school");
  const here = items
    .filter((i) => pathname === i.href || pathname.startsWith(`${i.href}/`))
    .sort((a, b) => b.href.length - a.href.length)[0];
  const alerts = items.some((i) => i.href === "/alerts");
  return (
    <div className="sticky top-0 z-20 hidden h-16 items-center justify-between border-b border-border bg-card/95 px-12 backdrop-blur lg:flex">
      <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-sm">
        <span className="text-muted-foreground">Workspace</span>
        {here && <>
          <ChevronRight aria-hidden className="size-3.5 text-muted-foreground" />
          <Link href={here.href} aria-current="page" className="font-medium text-ink hover:text-brand">{here.label}</Link>
        </>}
      </nav>
      <div className="flex items-center gap-3">
        {alerts && (
          <Link href="/alerts" aria-label="Alerts" className="flex size-9 items-center justify-center rounded-lg border border-border bg-card text-ink transition-colors hover:bg-muted">
            <Bell className="size-4" aria-hidden />
          </Link>
        )}
        <Link href="/account" className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm font-medium text-ink transition-colors hover:bg-muted">
          <span aria-hidden className="flex size-7 items-center justify-center rounded-md bg-brand-light text-brand"><ShieldCheck className="size-4" /></span>
          {roleLabel(role, kind ?? "school", title ?? undefined)}
        </Link>
      </div>
    </div>
  );
}
