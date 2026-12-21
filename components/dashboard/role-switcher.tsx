"use client";

import { useEffect } from "react";
import { Baby } from "lucide-react";
import { openParentPortal, switchMembership } from "@/app/(dashboard)/_actions/membership";
import { roleLabel } from "@/lib/auth/roles";
import type { Membership } from "@/lib/team";

const LINK = "flex w-full items-center gap-2 rounded-lg px-1 py-1 text-left text-sm font-medium text-muted-foreground transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-ring";

/** For people with more than one role: choose which one to work in. Staff who are also parents get a way to the parent portal. */
export function RoleSwitcher({ memberships, current, parentHere }: { memberships: Membership[]; current: string; parentHere: boolean }) {
  const several = memberships.length > 1;

  // Switched in another tab or on another device: this page still shows the old school, so start again rather than
  // let something be saved in the wrong one.
  useEffect(() => {
    if (!several) return;
    const check = async () => {
      if (document.visibilityState !== "visible") return;
      const res = await fetch("/api/membership", { cache: "no-store" }).catch(() => null);
      const now = res?.ok ? ((await res.json().catch(() => null)) as { current: string | null } | null) : null;
      if (now && now.current !== current) window.location.assign("/");
    };
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [several, current]);

  if (!several && !parentHere) return null;
  return (
    <div className="space-y-2">
      {several && (
        <form action={switchMembership}>
          <label className="block text-xs text-muted-foreground">Working as
            <select key={current} name="membership" defaultValue={current} onChange={(e) => e.currentTarget.form?.requestSubmit()}
              className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2 text-sm text-ink">
              {memberships.map((m) => <option key={`${m.schoolId}:${m.role}`} value={`${m.schoolId}:${m.role}`}>{roleLabel(m.role, m.kind, m.title)}, {m.schoolName}</option>)}
            </select>
          </label>
          <noscript><button type="submit" className={LINK}>Switch</button></noscript>
        </form>
      )}
      {parentHere && (
        <form action={openParentPortal}>
          <button type="submit" className={LINK} title="Signs you out here, then sends a code to your phone">
            <Baby className="size-4" aria-hidden /> My children
          </button>
        </form>
      )}
    </div>
  );
}
