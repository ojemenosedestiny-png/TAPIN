import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { PoweredBy } from "@/components/brand/powered-by";
import { BrandStyle } from "@/components/brand/school-brand";
import { Skeleton } from "@/components/ui/skeleton";
import { brandById } from "@/lib/brand-server";
import { isStudentEmail } from "@/lib/family-invites";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { STATE_LABEL, STATE_TONE, markText } from "@/lib/assignments";
import { childAssignments, fileLinks } from "@/lib/assignments-server";
import { portalStudent } from "@/lib/teach-server";
import { FileList } from "@/components/assignments/file-list";
import { LaptopTimeout } from "../../laptop-timeout";
import { HandInForm } from "./hand-in-form";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Assignment", robots: { index: false, follow: false } };

const when = (iso: string, tz: string) => new Date(iso).toLocaleString("en-NG", { weekday: "long", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: tz });

async function Assignment({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user || !isStudentEmail(auth.user.email)) redirect("/student");
  const db = createAdminClient();
  const s = await portalStudent(db, auth.user.id);
  if (!s) notFound();
  const [a] = await childAssignments(db, s, { id, withFiles: true });
  if (!a) notFound();
  const [brand, links] = await Promise.all([
    brandById(s.schoolId),
    fileLinks(db, s.schoolId, [...a.files.map((f) => f.path), ...(a.submission?.files.map((f) => f.path) ?? [])]),
  ]);
  const sub = a.submission;
  return (
    <>
      <BrandStyle brand={brand} />
      <Link href="/my-day?tab=assignments" className="mb-4 inline-flex h-11 items-center gap-2 text-base font-medium text-brand"><ArrowLeft className="size-5" aria-hidden /> Assignments</Link>
      <header className="mb-5">
        <p className="text-base text-muted-foreground">{a.subject}{a.teacher ? ` · ${a.teacher}` : ""}</p>
        <h1 className="text-2xl font-semibold text-ink">{a.title}</h1>
        <p className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <span className={cn("rounded-full px-2.5 py-0.5 text-xs font-medium", STATE_TONE[a.state])}>{STATE_LABEL[a.state]}</span>
          Due {when(a.due_at, s.timezone)}{a.max_mark ? ` · out of ${a.max_mark}` : ""}
        </p>
      </header>
      <section className="surface rounded-2xl p-5">
        <h2 className="text-sm font-semibold text-muted-foreground">What to do</h2>
        <p className="mt-2 whitespace-pre-line text-base leading-7 text-ink">{a.instructions ?? "Your teacher didn't add written instructions."}</p>
        {a.files.length > 0 && <div className="mt-4"><FileList files={a.files} links={links} /></div>}
      </section>

      {sub?.marked_at && (
        <section className="mt-4 rounded-2xl border border-emerald-200 bg-emerald-50/70 p-5">
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="font-semibold text-emerald-900">Marked</h2>
            {sub.mark != null && <p className="text-2xl font-semibold tabular-nums text-emerald-900">{markText(sub.mark, a.max_mark)}</p>}
          </div>
          {sub.feedback && <p className="mt-2 whitespace-pre-line text-base text-ink">{sub.feedback}</p>}
        </section>
      )}

      {sub && (
        <section className="surface mt-4 rounded-2xl p-5">
          <h2 className="text-sm font-semibold text-muted-foreground">What you handed in · {when(sub.submitted_at, s.timezone)}</h2>
          {sub.body && <p className="mt-2 whitespace-pre-line text-base text-ink">{sub.body}</p>}
          {sub.files.length > 0 && <div className="mt-3"><FileList files={sub.files} links={links} /></div>}
        </section>
      )}

      {!sub?.marked_at && (
        <section className="surface mt-4 rounded-2xl p-5">
          <h2 className="mb-3 font-semibold text-ink">{sub ? "Hand in again" : "Hand in"}</h2>
          {sub && <p className="mb-3 text-sm text-muted-foreground">Handing in again replaces your answer. New files replace the ones you sent before.</p>}
          <HandInForm assignmentId={a.id} body={sub?.body ?? ""} late={new Date(a.due_at) < new Date()} />
        </section>
      )}
      <LaptopTimeout />
    </>
  );
}

export default function StudentAssignmentPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <main id="main" className="canvas min-h-dvh px-4 py-8">
      <div className="mx-auto w-full max-w-2xl">
        <Suspense fallback={<div className="space-y-4"><Skeleton className="h-16" /><Skeleton className="h-40" /><Skeleton className="h-60" /></div>}><Assignment params={params} /></Suspense>
        <div className="mt-10 flex justify-center"><PoweredBy /></div>
      </div>
    </main>
  );
}
