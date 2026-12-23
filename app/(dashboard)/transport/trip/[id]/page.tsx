import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AlertTriangle, ArrowDownToLine, ArrowLeft, ArrowUpFromLine, CloudOff, MapPin } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { DIRECTION_LABEL } from "@/lib/transport";
import { tripDetail } from "@/lib/transport-server";
import { PageHeader } from "@/components/dashboard/page-header";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Bus trip" };

export default async function TripPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const user = await requireSchoolArea("transport");
  await requireFeature(user.schoolId, "transport");
  const db = createAdminClient();
  const [{ data: school }, trip] = await Promise.all([db.from("schools").select("timezone").eq("id", user.schoolId).single(), tripDetail(db, user.schoolId, id)]);
  if (!trip) notFound();
  const tz = (school?.timezone as string) ?? "Africa/Lagos";
  const time = (iso: string) => new Date(iso).toLocaleTimeString("en-NG", { hour: "numeric", minute: "2-digit", timeZone: tz });
  const date = new Date(`${trip.date}T12:00:00Z`).toLocaleDateString("en-NG", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" });
  const kids = new Set(trip.taps.map((t) => t.student)).size;
  const offWord = trip.direction === "home" ? "Got off" : "At school";

  return (
    <>
      <Link href="/transport" className="mb-3 inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-ink"><ArrowLeft className="size-4" aria-hidden /> Transport</Link>
      <PageHeader title={`${trip.bus}: ${DIRECTION_LABEL[trip.direction].split(": ")[1]}`}
        description={`${date} · ${time(trip.startedAt)}${trip.endedAt ? ` to ${time(trip.endedAt)}` : ", still running"}${trip.startedBy ? ` · started by ${trip.startedBy}` : ""}`} />

      {trip.stillNames.length > 0 && (
        <p role="alert" className="mb-5 flex items-start gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-red-950">
          <AlertTriangle className="mt-0.5 size-5 shrink-0 text-red-700" aria-hidden />
          <span><span className="block font-semibold">Ended with {trip.stillNames.length} still tapped on</span><span className="text-sm">{trip.stillNames.join(", ")}. The Director was told.</span></span>
        </p>
      )}

      <div className="mb-5 grid grid-cols-3 gap-3 sm:max-w-lg">
        {[["Children", kids], ["Taps", trip.taps.length], ["Saved offline", trip.taps.filter((t) => t.offline).length]].map(([l, n]) => (
          <div key={l} className="surface rounded-xl p-4"><p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{l}</p><p className="font-heading text-2xl font-semibold tabular-nums text-ink">{n}</p></div>
        ))}
      </div>

      {trip.taps.length === 0 ? <p className="surface rounded-xl p-5 text-sm text-muted-foreground">No taps on this trip.</p> : (
        <ol className="surface divide-y divide-border rounded-xl">
          {trip.taps.map((t) => (
            <li key={t.id} className="flex items-center gap-3 px-4 py-3 sm:gap-4">
              <span className="w-11 shrink-0 text-sm tabular-nums sm:w-16 text-muted-foreground">{time(t.at)}</span>
              <span className={cn("grid size-8 shrink-0 place-items-center rounded-full", t.kind === "on" ? "bg-brand-light text-brand" : "bg-muted text-ink")}>
                {t.kind === "on" ? <ArrowUpFromLine className="size-4" aria-hidden /> : <ArrowDownToLine className="size-4" aria-hidden />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium text-ink">{t.student}</span>
                <span className="block truncate text-sm text-muted-foreground">{t.kind === "on" ? "Got on" : offWord}{t.className ? ` · ${t.className}` : ""}</span>
                {t.stop && <span className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground sm:hidden"><MapPin className="size-3 shrink-0" aria-hidden /><span className="truncate">{t.stop}</span></span>}
              </span>
              <span className="flex shrink-0 flex-col items-end gap-1 text-sm">
                {t.stop && <span className="hidden items-center gap-1 text-muted-foreground sm:flex"><MapPin className="size-3.5" aria-hidden />{t.stop}</span>}
                <span className="flex gap-1.5">
                  {!t.onList && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-900">Not on this bus&apos;s list</span>}
                  {t.offline && <span className="flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground"><CloudOff className="size-3" aria-hidden />No signal</span>}
                </span>
              </span>
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
