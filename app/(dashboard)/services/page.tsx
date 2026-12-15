import type { Metadata } from "next";
import { Church, Trash2 } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createClient } from "@/lib/supabase/server";
import { clock, longDate, serviceDay } from "@/lib/church";
import { friendlyTime, localDate } from "@/lib/time";
import { EmptyState, PageHeader } from "@/components/dashboard/page-header";
import { StatusPill } from "@/components/dashboard/status-pill";
import { ConfirmAction } from "@/components/forms/confirm-action";
import { Button } from "@/components/ui/button";
import { ServiceDialog, type ServiceRow } from "./service-dialog";
import { closeSession, deleteService, openSession } from "./actions";

export const metadata: Metadata = { title: "Services" };

type Session = { id: string; service_id: string | null; name: string; date: string; starts_at: string; ends_at: string; status: "open" | "closed" };

export default async function ServicesPage() {
  const user = await requireSchoolArea("services");
  await requireFeature(user.schoolId, "church_checkin");
  const db = await createClient();
  const [{ data: church }, { data: rows }, { data: held }] = await Promise.all([
    db.from("schools").select("timezone").eq("id", user.schoolId).single(),
    db.from("services").select("id, name, weekday, on_date, checkin_opens_at, starts_at, ends_at, active").order("weekday", { nullsFirst: false }).order("on_date").order("starts_at"),
    db.from("service_sessions").select("id, service_id, name, date, starts_at, ends_at, status").order("starts_at", { ascending: false }).limit(20),
  ]);
  const tz = church?.timezone ?? "Africa/Lagos";
  const today = localDate(new Date(), tz);
  const services = (rows ?? []) as ServiceRow[];
  const sessions = (held ?? []) as Session[];
  const openOf = new Map(sessions.filter((s) => s.status === "open" && s.service_id).map((s) => [s.service_id!, s]));

  return (
    <>
      <PageHeader title="Services" description="Check-in opens by itself before each service, and closes two hours after it ends."><ServiceDialog /></PageHeader>
      {services.length === 0 ? (
        <EmptyState icon={<Church className="size-7" aria-hidden />} title="No services yet" body="Add each service with its day and times. Midweek and one-off services work the same way." action={<ServiceDialog />} />
      ) : (
        <ul className="surface divide-y divide-border rounded-xl">
          {services.map((s) => {
            const open = openOf.get(s.id);
            const past = !!s.on_date && s.on_date < today;
            return (
              <li key={s.id} className="flex flex-col gap-3 px-4 py-4 text-sm md:flex-row md:items-center">
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 font-medium text-ink">{s.name}
                    {open ? <StatusPill tone="teal">Check-in open</StatusPill> : !s.active ? <StatusPill tone="slate" dot={false}>Paused</StatusPill> : past ? <StatusPill tone="slate" dot={false}>Past</StatusPill> : null}</p>
                  <p className="mt-0.5 text-muted-foreground">{serviceDay(s)}, {clock(s.starts_at)} to {clock(s.ends_at)}{s.ends_at < s.starts_at ? " the next day" : ""}. Check-in from {clock(s.checkin_opens_at)}.</p>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  {open
                    ? <ConfirmAction action={closeSession} fields={{ id: open.id }} title={`Close ${s.name}?`} description="No more check-ins for today's service. You can open it again." confirmLabel="Close" trigger={<Button variant="outline" size="sm">Close now</Button>} />
                    : !past && <ConfirmAction action={openSession} fields={{ id: s.id }} destructive={false} title={`Open ${s.name} now?`} description="Check-in opens today for this service, whatever its usual day." confirmLabel="Open" trigger={<Button variant="outline" size="sm">Open now</Button>} />}
                  <ServiceDialog existing={s} />
                  <ConfirmAction action={deleteService} fields={{ id: s.id }} title={`Delete ${s.name}?`} description="It won't open any more. Past services stay on record." confirmLabel="Delete service"
                    trigger={<Button variant="ghost" size="sm" aria-label={`Delete ${s.name}`}><Trash2 className="size-4" aria-hidden /></Button>} />
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {sessions.length > 0 && (
        <section aria-labelledby="held-h" className="mt-10">
          <h2 id="held-h" className="text-lg font-semibold text-ink">Recent services</h2>
          <ul className="surface mt-3 divide-y divide-border rounded-xl text-sm">
            {sessions.map((s) => (
              <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                <span><span className="font-medium text-ink">{s.name}</span><span className="text-muted-foreground"> · {longDate(s.date)}, {friendlyTime(s.starts_at, tz)} to {friendlyTime(s.ends_at, tz)}</span></span>
                <span className="text-muted-foreground">{s.status === "open" ? "Open" : "Closed"}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
