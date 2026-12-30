import type { Metadata } from "next";
import Link from "next/link";
import { AlertTriangle, Bus, ChevronRight, MapPin, Settings, Smartphone, Users } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { DIRECTION_SHORT } from "@/lib/transport";
import { recentTrips, routeList, todayBoard, type BoardBus } from "@/lib/transport-server";
import { PageHeader } from "@/components/dashboard/page-header";
import { AutoRefresh } from "@/components/dashboard/auto-refresh";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "Transport" };

const time = (iso: string, tz: string) => new Date(iso).toLocaleTimeString("en-NG", { hour: "numeric", minute: "2-digit", timeZone: tz });
const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-NG", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

export default async function TransportPage() {
  const user = await requireSchoolArea("transport");
  await requireFeature(user.schoolId, "transport");
  const db = createAdminClient();
  const { data: school } = await db.from("schools").select("timezone").eq("id", user.schoolId).single();
  const tz = (school?.timezone as string) ?? "Africa/Lagos";
  const [board, trips, routes] = await Promise.all([todayBoard(db, user.schoolId, tz), recentTrips(db, user.schoolId, 15), routeList(db, user.schoolId)]);
  const placed = routes.reduce((n, r) => n + r.children, 0);
  const steps = [
    { done: board.buses.length > 0, label: "Buses", body: board.buses.length ? `${board.buses.length} with driver and escort` : "Add each bus, its driver and escort", href: "/transport/setup" },
    { done: routes.some((r) => r.stops.length > 0), label: "Routes and stops", body: routes.length ? `${routes.length} ${routes.length === 1 ? "route" : "routes"}, ${routes.reduce((n, r) => n + r.stops.length, 0)} stops` : "The way each bus goes, stop by stop", href: "/transport/setup" },
    { done: placed > 0, label: "Children per bus", body: placed ? `${placed} ${placed === 1 ? "child" : "children"} placed` : "Each child's route and stop", href: "/transport/children" },
    { done: board.buses.some((b) => b.readers > 0), label: "Bus readers", body: board.buses.some((b) => b.readers > 0) ? "Registered" : "An Android phone that can read smart cards on each bus", href: "/devices" },
  ];
  const ready = steps.every((s) => s.done);

  return (
    <>
      <AutoRefresh seconds={30} />
      <PageHeader title="Transport" description="Today's buses: who is on board, who has got off, and who hasn't tapped on yet.">
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button asChild variant="outline"><Link href="/transport/children"><Users className="size-4" aria-hidden /> Children</Link></Button>
          <Button asChild variant="outline"><Link href="/transport/setup"><Settings className="size-4" aria-hidden /> Set-up</Link></Button>
        </div>
      </PageHeader>

      {board.alerts.map((a) => (
        <Link key={a.id} href={`/transport/trip/${a.id}`} role="alert"
          className="mb-4 flex items-center gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-red-950 hover:bg-red-100/70">
          <AlertTriangle className="size-5 shrink-0 text-red-700" aria-hidden />
          <span className="min-w-0 flex-1"><span className="block font-semibold">{a.bus} ended its trip with {a.count} {a.count === 1 ? "child" : "children"} still tapped on</span>
            <span className="text-sm">At {time(a.at, tz)}. The Director was told. Check the bus and call the parents.</span></span>
          <ChevronRight className="size-4 shrink-0" aria-hidden />
        </Link>
      ))}

      {!ready && (
        <section className="mb-6 grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Getting set up">
          {steps.map((s) => (
            <Link key={s.label} href={s.href} className="surface flex items-start gap-3 rounded-xl p-4 hover:bg-muted/40">
              <span className={cn("mt-0.5 grid size-6 shrink-0 place-items-center rounded-full text-xs font-bold", s.done ? "bg-emerald-100 text-emerald-800" : "bg-muted text-muted-foreground")}>{s.done ? "✓" : ""}</span>
              <span className="min-w-0"><span className="block font-medium text-ink">{s.label}</span><span className="block text-sm text-muted-foreground">{s.body}</span></span>
            </Link>
          ))}
        </section>
      )}

      {board.buses.length === 0 ? (
        <section className="surface rounded-xl border-dashed p-10 text-center">
          <span className="mx-auto grid size-14 place-items-center rounded-full bg-brand-light text-brand"><Bus className="size-6" aria-hidden /></span>
          <h2 className="mt-4 font-semibold text-ink">No buses yet</h2>
          <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">Add your buses, their routes and stops, then place each child on their bus.</p>
          <Button asChild className="mt-5"><Link href="/transport/setup">Set up transport</Link></Button>
        </section>
      ) : (
        <section className="grid grid-cols-1 gap-4 lg:grid-cols-2" aria-label="Today's buses">
          {board.buses.map((b) => <BusCard key={b.id} b={b} tz={tz} />)}
        </section>
      )}

      <section className="mt-8" aria-labelledby="trips">
        <h2 id="trips" className="mb-3 font-heading text-lg font-semibold text-ink">Recent trips</h2>
        {trips.length === 0 ? <p className="surface rounded-xl p-5 text-sm text-muted-foreground">No trips yet. A trip starts when the driver or escort taps their card on the bus reader.</p> : (
          <ul className="surface divide-y divide-border rounded-xl">
            {trips.map((t) => (
              <li key={t.id}>
                <Link href={`/transport/trip/${t.id}`} className="flex items-center gap-4 p-4 hover:bg-muted/40">
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="font-medium text-ink">{t.bus}</span>
                      <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium text-ink">{DIRECTION_SHORT[t.direction]}</span>
                      {t.stillOn ? <span className="rounded-full bg-red-100 px-2.5 py-0.5 text-xs font-medium text-red-800">{t.stillOn} left on</span> : !t.endedAt ? <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-medium text-emerald-800">Running</span> : null}
                    </span>
                    <span className="mt-0.5 block text-sm text-muted-foreground">{day(t.date)} · {time(t.startedAt, tz)}{t.endedAt ? `–${time(t.endedAt, tz)}` : ""}{t.startedBy ? ` · ${t.startedBy}` : ""}</span>
                  </span>
                  <span className="shrink-0 text-sm tabular-nums text-muted-foreground">{t.tapCount} taps</span>
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

function BusCard({ b, tz }: { b: BoardBus; tz: string }) {
  const t = b.trip;
  const status = !t ? "No trip today" : t.endedAt ? `${DIRECTION_SHORT[t.direction]} · ended ${time(t.endedAt, tz)}` : `${DIRECTION_SHORT[t.direction]} · since ${time(t.startedAt, tz)}`;
  return (
    <article className="surface flex min-w-0 flex-col rounded-xl" aria-label={b.name}>
      <header className="flex items-start justify-between gap-3 border-b border-border p-4">
        <div className="flex min-w-0 items-center gap-3">
          <span className={cn("grid size-10 shrink-0 place-items-center rounded-xl", t && !t.endedAt ? "bg-brand text-white" : "bg-muted text-ink")}><Bus className="size-5" aria-hidden /></span>
          <div className="min-w-0">
            <h3 className="truncate font-semibold text-ink">{b.name}{b.plate && <span className="ml-2 font-mono text-xs font-normal text-muted-foreground">{b.plate}</span>}</h3>
            <p className="text-sm text-muted-foreground">{status}{t?.startedBy ? ` · ${t.startedBy}` : ""}</p>
          </div>
        </div>
        {t && <Link href={`/transport/trip/${t.id}`} className="shrink-0 text-sm font-medium text-brand hover:underline">See trip</Link>}
      </header>
      {!t ? (
        <div className="flex flex-1 items-center gap-2 p-4 text-sm text-muted-foreground">
          {b.readers ? <>{b.children} {b.children === 1 ? "child" : "children"} on this bus.</> : <><Smartphone className="size-4" aria-hidden /> No bus reader yet. <Link href="/devices" className="font-medium text-brand hover:underline">Register one</Link></>}
        </div>
      ) : (
        <div className="grid flex-1 grid-cols-3 content-start gap-4 p-4">
          <Count label="On board" n={b.onBoard.length} tone={t.endedAt && b.onBoard.length ? "bad" : "on"} />
          <Count label={t.direction === "home" ? "Got off" : "At school"} n={b.offCount} tone="off" />
          <Count label="Not on yet" n={b.notYet.length} tone="wait" />
          {(b.onBoard.length > 0 || b.notYet.length > 0) && (
            <div className="col-span-3 space-y-3">
              {b.onBoard.length > 0 && <Names title={t.endedAt ? "Still tapped on" : "On board"} rows={b.onBoard} tone={t.endedAt ? "bad" : "on"} />}
              {b.notYet.length > 0 && !t.endedAt && <Names title={t.direction === "home" ? "In school, not on yet" : "Not on yet"} rows={b.notYet} tone="wait" />}
            </div>
          )}
        </div>
      )}
    </article>
  );
}

function Count({ label, n, tone }: { label: string; n: number; tone: "on" | "off" | "wait" | "bad" }) {
  return (
    <div>
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className={cn("font-heading text-2xl font-semibold tabular-nums", tone === "on" ? "text-brand" : tone === "bad" ? "text-red-700" : tone === "wait" ? "text-amber-700" : "text-ink")}>{n}</p>
    </div>
  );
}

function Names({ title, rows, tone }: { title: string; rows: { id: string; name: string; stop: string | null }[]; tone: "on" | "wait" | "bad" }) {
  return (
    <div>
      <p className="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">{title}</p>
      <ul className="flex flex-wrap gap-1.5">
        {rows.slice(0, 24).map((r) => (
          <li key={r.id} className={cn("flex items-center gap-1 rounded-full px-2.5 py-1 text-sm", tone === "on" ? "bg-brand-light text-ink" : tone === "bad" ? "bg-red-100 text-red-900" : "bg-amber-50 text-amber-950")}>
            {r.name}{r.stop && <span className="flex items-center gap-0.5 text-xs opacity-70"><MapPin className="size-3" aria-hidden />{r.stop}</span>}
          </li>
        ))}
        {rows.length > 24 && <li className="px-2 py-1 text-sm text-muted-foreground">+{rows.length - 24} more</li>}
      </ul>
    </div>
  );
}
