import type { Metadata } from "next";
import Link from "next/link";
import { CalendarClock, ChevronRight, FilePlus2, FileText, Settings } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { STATUS_LABEL, TEST_LABEL, type AdmissionStatus } from "@/lib/admissions";
import { admissionSettings, applicationCounts, applicationList, schoolBase, type Show } from "@/lib/admissions-server";
import { formatKobo } from "@/lib/money";
import { cn } from "@/lib/utils";
import { EmptyState, PageHeader } from "@/components/dashboard/page-header";
import { StatusPill, type PillTone } from "@/components/dashboard/status-pill";
import { Button } from "@/components/ui/button";
import { CopyLink } from "./forms";

export const metadata: Metadata = { title: "Admissions" };

const TABS: Record<Show, string> = { open: "To review", unpaid: "Fee not paid", accepted: "Accepted", declined: "Declined" };
const TONE: Record<AdmissionStatus, PillTone> = { unpaid: "slate", new: "teal", test: "amber", accepted: "green", declined: "slate" };
const EMPTY: Record<Show, string> = {
  open: "Paid applications land here for you to review, book a test or interview, and decide.",
  unpaid: "Applications whose form fee isn't paid yet. They're removed after 7 days if nobody pays.",
  accepted: "Children you've accepted. Each one is already in Students with an admission number.",
  declined: "Applications you've declined. Their documents are deleted after 6 months.",
};

export default async function AdmissionsPage({ searchParams }: { searchParams: Promise<{ show?: string }> }) {
  const user = await requireSchoolArea("admissions");
  await requireFeature(user.schoolId, "admissions");
  const db = createAdminClient();
  const sp = await searchParams;
  const show: Show = sp.show && sp.show in TABS ? (sp.show as Show) : "open";
  const [{ data: school }, settings, counts, rows] = await Promise.all([
    db.from("schools").select("slug, timezone").eq("id", user.schoolId).single(),
    admissionSettings(db, user.schoolId), applicationCounts(db, user.schoolId), applicationList(db, user.schoolId, show),
  ]);
  const tz = (school?.timezone as string) ?? "Africa/Lagos";
  const link = `${schoolBase((school?.slug as string | null) ?? null)}/apply`;
  const day = (iso: string) => new Date(iso).toLocaleDateString("en-NG", { day: "numeric", month: "short", timeZone: tz });
  const when = (iso: string) => new Date(iso).toLocaleString("en-NG", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: tz });

  return (
    <>
      <PageHeader title="Admissions" description="Applications from new families: review, book a test or interview, and decide.">
        <Button asChild variant="outline"><Link href="/admissions/settings"><Settings className="size-4" aria-hidden /> Settings</Link></Button>
      </PageHeader>

      <section className="surface mb-6 flex flex-col gap-3 rounded-xl p-4 sm:flex-row sm:items-center" aria-label="Application form">
        <span aria-hidden className={cn("flex size-10 shrink-0 items-center justify-center rounded-lg", settings.open ? "bg-brand/10 text-brand" : "bg-muted text-muted-foreground")}><FilePlus2 className="size-5" /></span>
        <div className="min-w-0 flex-1">
          <p className="font-medium text-ink">{settings.open ? "Taking applications" : "Applications are closed"}
            {settings.open && <span className="font-normal text-muted-foreground"> · {settings.formFeeKobo ? `${formatKobo(settings.formFeeKobo)} form fee` : "free form"}</span>}</p>
          {settings.open
            ? <p className="truncate text-sm text-muted-foreground [overflow-wrap:anywhere]">{link}</p>
            : <p className="text-sm text-muted-foreground">Open them in Settings: choose the classes, the form fee and the documents to ask for.</p>}
        </div>
        {settings.open ? <CopyLink url={link} /> : <Button asChild size="sm"><Link href="/admissions/settings">Set up</Link></Button>}
      </section>

      <nav className="mb-4 flex flex-wrap gap-2 text-sm" aria-label="Show">
        {(Object.keys(TABS) as Show[]).map((t) => (
          <Link key={t} href={t === "open" ? "/admissions" : `/admissions?show=${t}`} aria-current={t === show ? "page" : undefined}
            className={cn("inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 ring-1 ring-inset", t === show ? "bg-brand-light text-brand-dark ring-brand/30" : "text-muted-foreground ring-border hover:text-ink")}>
            {TABS[t]}<span className="tabular-nums opacity-70">{counts[t]}</span>
          </Link>
        ))}
      </nav>

      {rows.length === 0 ? (
        <EmptyState icon={<FileText className="size-6" />} title={`Nothing in ${TABS[show].toLowerCase()}`} body={EMPTY[show]} />
      ) : (
        <ul className="surface divide-y divide-border overflow-hidden rounded-xl">
          {rows.map((r) => (
            <li key={r.id}>
              <Link href={`/admissions/${r.id}`} className="flex items-center gap-3 px-4 py-3.5 hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:outline-none sm:gap-4">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="font-medium text-ink [overflow-wrap:anywhere]">{r.child}</span>
                    <StatusPill tone={TONE[r.status]}>{r.status === "test" && r.testKind ? TEST_LABEL[r.testKind][0].toUpperCase() + TEST_LABEL[r.testKind].slice(1) : STATUS_LABEL[r.status]}</StatusPill>
                  </div>
                  <p className="mt-0.5 text-sm text-muted-foreground">
                    <span className="whitespace-nowrap">{r.className}</span>
                    <span aria-hidden> · </span><span className="[overflow-wrap:anywhere]">{r.parentName}</span>
                    <span aria-hidden> · </span><span className="whitespace-nowrap">Applied {day(r.createdAt)}</span>
                    <span aria-hidden> · </span><span className="whitespace-nowrap">{r.documents} {r.documents === 1 ? "document" : "documents"}</span>
                  </p>
                  {r.status === "test" && r.testAt && (
                    <p className="mt-1 flex items-center gap-1.5 text-sm text-ink"><CalendarClock aria-hidden className="size-3.5 shrink-0 text-brand" />{when(r.testAt)}</p>
                  )}
                </div>
                <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
