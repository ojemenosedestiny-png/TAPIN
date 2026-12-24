import { Suspense } from "react";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { getSchoolAccess } from "@/lib/plans";
import { Sidebar } from "@/components/dashboard/sidebar";
import { safetyRoleOf } from "@/lib/safety-server";
import { myMemberships, isParentAtSchool, membershipKey } from "@/lib/team";
import { brandById, siteSchool } from "@/lib/brand-server";
import { BrandStyle } from "@/components/brand/school-brand";
import { WrongSchool } from "@/components/dashboard/wrong-school";
import { Skeleton } from "@/components/ui/skeleton";
import { PoweredBy } from "@/components/brand/powered-by";
import { TopBar } from "@/components/dashboard/top-bar";
import { unreadCount } from "@/lib/messages-server";
import { paySettings } from "@/lib/payroll-server";
import { seesPay } from "@/lib/payroll";
import { isGalleryEditor } from "@/lib/gallery-server";

/** Reads the session at request time, so it lives inside the Suspense boundary below. */
async function Shell({ children }: { children: React.ReactNode }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (user.needsMfa) redirect("/auth/mfa");
  const access = await getSchoolAccess(createAdminClient(), user.schoolId);
  const safety = user.schoolId && access.features.child_safety ? (await safetyRoleOf(createAdminClient(), user.schoolId, user.id)) !== null : false;
  const pay = user.schoolId && access.features.payroll
    ? seesPay(user.role, user.role === "school_admin" ? (await paySettings(createAdminClient(), user.schoolId)).admins_see_pay : false) : false;
  const gallery = user.schoolId && access.features.gallery ? await isGalleryEditor(createAdminClient(), { id: user.id, schoolId: user.schoolId, role: user.role }) : false;
  const [memberships, parentHere] = user.schoolId
    ? await Promise.all([myMemberships(createAdminClient(), user.id), access.features.parent_portal ? isParentAtSchool(createAdminClient(), user.id, user.schoolId) : Promise.resolve(false)])
    : [[], false];
  // The look always belongs to the school whose records are on screen.
  const [brand, site] = user.schoolId ? await Promise.all([brandById(user.schoolId), siteSchool()]) : [null, null];
  const unread = user.schoolId && access.features.parent_portal && ["school_admin", "director", "teacher"].includes(user.role)
    ? await unreadCount(createAdminClient(), { id: user.id, role: user.role, schoolId: user.schoolId }).catch(() => 0) : 0;
  const here = site ? memberships.filter((m) => m.schoolId === site.id) : memberships;
  if (site && site.id !== user.schoolId) return <WrongSchool site={site} working={user.schoolName} here={here} />;
  return (
    <div className="app-theme canvas min-h-dvh lg:flex">
      <BrandStyle brand={brand} />
      <Sidebar role={user.role} name={user.name} schoolName={user.schoolName} kind={user.schoolKind} features={access.features} safety={safety} pay={pay} gallery={gallery} brand={brand} memberships={here} current={membershipKey(user.schoolId, user.role)} parentHere={parentHere} suspended={user.suspended} badges={unread ? { "/messages": unread } : {}} />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar role={user.role} kind={user.schoolKind} title={here.find((m) => membershipKey(m.schoolId, m.role) === membershipKey(user.schoolId, user.role))?.title ?? null} />
        <main id="main" className="mx-auto w-full min-w-0 max-w-[1440px] flex-1 px-4 py-6 sm:px-6 lg:px-12 lg:py-10">
          {children}
          <footer className="mt-16 flex justify-center pb-2">
            <PoweredBy />
          </footer>
        </main>
      </div>
    </div>
  );
}

function ShellSkeleton() {
  return (
    <div className="app-theme min-h-dvh bg-background lg:flex" aria-busy="true" aria-label="Loading">
      <div className="hidden h-dvh w-64 shrink-0 flex-col gap-3 border-r border-border bg-card p-6 lg:flex">
        <Skeleton className="mb-4 h-8 w-28" />
        {Array.from({ length: 8 }, (_, i) => <Skeleton key={i} className="h-8 w-full" />)}
      </div>
      <div className="h-14 border-b border-border bg-card lg:hidden" />
      <div className="flex-1 px-4 py-6 sm:px-6 lg:px-10 lg:py-10">
        <Skeleton className="h-8 w-56" />
        <Skeleton className="mt-2 h-4 w-40" />
        <Skeleton className="mt-8 h-64 w-full rounded-xl" />
      </div>
    </div>
  );
}

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <Suspense fallback={<ShellSkeleton />}>
      <Shell>{children}</Shell>
    </Suspense>
  );
}
