import type { Metadata } from "next";
import Link from "next/link";
import { ChevronRight, Plus, Timer } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { canTeach } from "@/lib/assignments";
import { teachRights } from "@/lib/teach-server";
import { testWhen } from "@/lib/cbt";
import { testsFor } from "@/lib/cbt-server";
import { EmptyState, PageHeader } from "@/components/dashboard/page-header";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Tests" };

const when = (iso: string, tz: string) => new Date(iso).toLocaleString("en-NG", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: tz });

export default async function TestsPage() {
  const user = await requireSchoolArea("tests");
  await requireFeature(user.schoolId, "cbt");
  const db = createAdminClient();
  const [rights, { data: school }] = await Promise.all([teachRights(db, user), db.from("schools").select("timezone").eq("id", user.schoolId).single()]);
  const tz = school?.timezone ?? "Africa/Lagos";
  const classIds = rights.admin ? null : [...new Set([...rights.ownClasses, ...[...rights.pairs].map((p) => p.split(":")[0])])];
  const tests = await testsFor(db, user.schoolId, (c, s) => canTeach(rights, c, s), classIds);
  const now = new Date();
  const canCreate = rights.admin || rights.ownClasses.size > 0 || rights.pairs.size > 0;

  return (
    <>
      <PageHeader title="Tests" description="Timed tests students sit on a computer or phone, marked as soon as they finish.">
        {canCreate && <Button asChild><Link href="/tests/new"><Plus className="size-4" aria-hidden /> New test</Link></Button>}
      </PageHeader>
      {tests.length === 0 ? (
        <EmptyState icon={<Timer className="size-5" />} title="No tests yet"
          body={canCreate ? "Create a test, add questions (typed, from Excel or from the daily quiz), and publish it. Students see it in My Day when it opens." : "You aren't down to teach any class yet. Ask an admin to add you to your classes and subjects."}
          action={canCreate ? <Button asChild><Link href="/tests/new"><Plus className="size-4" aria-hidden /> New test</Link></Button> : undefined} />
      ) : (
        <ul className="surface divide-y divide-border rounded-xl">
          {tests.map((t) => {
            const w = testWhen(t, now);
            const badge = t.status === "draft" ? ["Draft", "bg-muted text-muted-foreground"] : w === "open" ? ["Open now", "bg-emerald-100 text-emerald-900"] : w === "upcoming" ? ["Scheduled", "bg-sky-100 text-sky-900"] : ["Closed", "bg-muted text-ink"];
            return (
              <li key={t.id}>
                <Link href={`/tests/${t.id}`} className="flex items-center gap-3 p-4 hover:bg-muted/40">
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium text-ink">{t.title}</span>
                    <span className="mt-0.5 block text-sm text-muted-foreground">{t.class_name} · {t.subject} · {t.minutes} min · {w === "upcoming" ? `opens ${when(t.opens_at, tz)}` : `closes ${when(t.closes_at, tz)}`}</span>
                  </span>
                  <span className="hidden shrink-0 text-sm tabular-nums text-muted-foreground sm:block">{t.questions} questions · {t.marked} done</span>
                  <span className={cn("shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium", badge[1])}>{badge[0]}</span>
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
