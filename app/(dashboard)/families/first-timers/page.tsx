import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, Sparkles } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { churchAlertSettings } from "@/lib/church-alerts-server";
import { cameBack, FOLLOWUP_LABEL, followupState, shortDay, type FollowupState } from "@/lib/church-reports";
import { churchReport } from "@/lib/church-reports-server";
import { formatNgPhone } from "@/lib/phone";
import { schoolHas } from "@/lib/plans";
import { EmptyState, PageHeader } from "@/components/dashboard/page-header";
import { StatusPill, type PillTone } from "@/components/dashboard/status-pill";
import { Button } from "@/components/ui/button";
import { MarkRegular } from "../forms";

export const metadata: Metadata = { title: "First-timers" };

const TONE: Record<FollowupState, PillTone> = { none: "slate", waiting: "slate", sent: "teal", failed: "red", replied: "green", stopped: "amber" };

/** For the welcome team: who visited for the first time, who came back, and what they answered on WhatsApp. */
export default async function FirstTimersPage() {
  const user = await requireSchoolArea("families");
  await requireFeature(user.schoolId, "church_checkin");
  const db = createAdminClient(); // this church only: the guard above decided which
  const [report, followup, settings] = await Promise.all([churchReport(db, user.schoolId), schoolHas(db, user.schoolId, "first_timer_followup"), churchAlertSettings(db, user.schoolId)]);
  const list = report.first_timers;
  const on = settings.followupEnabled && !!settings.followupMessage;
  return (
    <>
      <Link href="/families" className="mb-4 inline-flex items-center gap-1.5 text-sm font-medium text-brand hover:underline"><ArrowLeft className="size-4" aria-hidden /> Families</Link>
      <PageHeader title="First-timers" description={list.length ? `${list.length} ${list.length === 1 ? "family" : "families"} in the last 12 weeks, ${list.filter(cameBack).length} came back` : "New families from the last 12 weeks"} />
      {followup && !on && (
        <p role="status" className="mb-6 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-950 ring-1 ring-amber-200">
          The Monday message to first-timers is off. <Link href="/settings#follow-up" className="font-medium underline">Write it and switch it on</Link>
        </p>
      )}
      {!list.length ? (
        <EmptyState icon={<Sparkles className="size-7" aria-hidden />} title="No first-timers yet" body="Tick First-time visitors when you register a family. They show here after their first service." />
      ) : (
        <ul className="space-y-3">
          {list.map((f) => {
            const state = followupState(f.parents);
            const replies = f.parents.filter((p) => p.reply);
            return (
              <li key={f.family_id} className="surface rounded-xl p-5">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 text-base font-semibold text-ink">
                      <Link href={`/families/${f.family_id}`} className="hover:underline">{f.family} family</Link>
                      {cameBack(f) && <StatusPill tone="green">Came back</StatusPill>}
                      {followup && <StatusPill tone={TONE[state]} dot={false}>Message: {FOLLOWUP_LABEL[state].toLowerCase()}</StatusPill>}
                    </p>
                    <p className="mt-1 text-sm text-muted-foreground">First came {shortDay(f.first_day)}{cameBack(f) ? `, last came ${shortDay(f.last_day)}, ${f.days} days in all` : ""}</p>
                    <ul className="mt-2 space-y-1 text-sm">
                      {f.parents.map((p) => <li key={p.phone}><span className="text-ink">{p.name}</span> <a href={`tel:${p.phone}`} className="whitespace-nowrap tabular-nums text-brand hover:underline">{formatNgPhone(p.phone)}</a>{p.stopped && <span className="text-amber-800"> asked for no more messages</span>}</li>)}
                    </ul>
                  </div>
                  {f.marked && cameBack(f) && (
                    <div className="flex shrink-0 flex-wrap gap-2">
                      <Button asChild variant="outline"><Link href={`/families/${f.family_id}`}>Offer a family card</Link></Button>
                      <MarkRegular id={f.family_id} family={f.family} />
                    </div>
                  )}
                </div>
                {replies.map((p) => (
                  <blockquote key={p.phone} className="mt-3 rounded-lg bg-muted/60 px-4 py-3 text-sm text-ink">
                    <p className="whitespace-pre-wrap break-words">{p.reply}</p>
                    <footer className="mt-1 text-xs text-muted-foreground">{p.name}, on WhatsApp</footer>
                  </blockquote>
                ))}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
