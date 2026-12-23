import type { Metadata } from "next";
import Link from "next/link";
import { ArrowLeft, Bus, MapPin, Route, Smartphone, UserRound } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { clockTime } from "@/lib/transport";
import { busList, routeList, staffOptions, transportSettings } from "@/lib/transport-server";
import { PageHeader } from "@/components/dashboard/page-header";
import { BusDialog, RemoveBus, RemoveRoute, RemoveStop, RouteDialog, SettingsForm, StopDialog, StopTools } from "../forms";

export const metadata: Metadata = { title: "Transport set-up" };

export default async function TransportSetupPage() {
  const user = await requireSchoolArea("transport");
  await requireFeature(user.schoolId, "transport");
  const db = createAdminClient();
  const [buses, routes, staff, settings] = await Promise.all([busList(db, user.schoolId), routeList(db, user.schoolId), staffOptions(db, user.schoolId), transportSettings(db, user.schoolId)]);
  const busOptions = buses.map((b) => ({ id: b.id, name: b.name }));

  return (
    <>
      <Link href="/transport" className="mb-3 inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-ink"><ArrowLeft className="size-4" aria-hidden /> Transport</Link>
      <PageHeader title="Transport set-up" description="Buses and their crew, routes with their stops, and the messages parents get." />

      <section className="mb-10" aria-labelledby="buses">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 id="buses" className="font-heading text-lg font-semibold text-ink">Buses</h2>
          <BusDialog staff={staff} />
        </div>
        {buses.length === 0 ? <p className="surface rounded-xl p-5 text-sm text-muted-foreground">No buses yet. Add each bus with its driver and escort.</p> : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {buses.map((b) => (
              <article key={b.id} className="surface min-w-0 rounded-xl p-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-light text-brand"><Bus className="size-5" aria-hidden /></span>
                    <div className="min-w-0">
                      <h3 className="truncate font-semibold text-ink">{b.name}</h3>
                      <p className="truncate text-sm text-muted-foreground">{[b.plate, b.seats ? `${b.seats} seats` : null].filter(Boolean).join(" · ") || "No plate set"}</p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1"><BusDialog bus={b} staff={staff} /><RemoveBus id={b.id} name={b.name} /></div>
                </div>
                <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
                  <div><dt className="text-muted-foreground">Driver</dt><dd className="flex items-center gap-1.5 font-medium text-ink"><UserRound className="size-3.5 text-muted-foreground" aria-hidden />{b.driver?.name ?? "Not set"}</dd></div>
                  <div><dt className="text-muted-foreground">Escort</dt><dd className="flex items-center gap-1.5 font-medium text-ink"><UserRound className="size-3.5 text-muted-foreground" aria-hidden />{b.escort?.name ?? "Not set"}</dd></div>
                  <div><dt className="text-muted-foreground">Routes</dt><dd className="font-medium text-ink">{b.routes.map((r) => r.name).join(", ") || "None yet"}</dd></div>
                  <div><dt className="text-muted-foreground">Children</dt><dd className="font-medium tabular-nums text-ink">{b.children}{b.seats && b.children > b.seats ? <span className="ml-1.5 text-xs font-normal text-amber-700">more than seats</span> : null}</dd></div>
                </dl>
                <p className="mt-4 flex items-center gap-1.5 border-t border-border pt-3 text-sm text-muted-foreground">
                  <Smartphone className="size-4" aria-hidden />
                  {b.readers ? `${b.readers} bus reader${b.readers === 1 ? "" : "s"}` : <>No bus reader. <Link href="/devices" className="font-medium text-brand hover:underline">Register one on Devices</Link></>}
                </p>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="mb-10" aria-labelledby="routes">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 id="routes" className="font-heading text-lg font-semibold text-ink">Routes and stops</h2>
          <RouteDialog buses={busOptions} />
        </div>
        {routes.length === 0 ? <p className="surface rounded-xl p-5 text-sm text-muted-foreground">No routes yet. A route is the way one bus goes, with its stops in order.</p> : (
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {routes.map((r) => (
              <article key={r.id} className="surface min-w-0 rounded-xl">
                <header className="flex items-start justify-between gap-3 border-b border-border p-4">
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-muted text-ink"><Route className="size-5" aria-hidden /></span>
                    <div className="min-w-0">
                      <h3 className="truncate font-semibold text-ink">{r.name}</h3>
                      <p className="truncate text-sm text-muted-foreground">{r.bus ? r.bus.name : <span className="text-amber-700">No bus yet</span>} · {r.children} {r.children === 1 ? "child" : "children"}</p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1"><RouteDialog route={r} buses={busOptions} /><RemoveRoute id={r.id} name={r.name} count={r.children} /></div>
                </header>
                {r.stops.length === 0 ? <p className="px-4 pt-4 text-sm text-muted-foreground">No stops yet.</p> : (
                  <ol className="px-2 pt-2">
                    {r.stops.map((s, i) => (
                      <li key={s.id} className="flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-muted/40">
                        <span className="grid size-7 shrink-0 place-items-center rounded-full bg-brand-light text-xs font-semibold tabular-nums text-brand">{i + 1}</span>
                        <span className="min-w-0 flex-1">
                          <span className="flex items-start gap-1.5 font-medium text-ink"><MapPin className="mt-1 size-3.5 shrink-0 text-muted-foreground" aria-hidden /><span className="break-words">{s.name}</span></span>
                          <span className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                            {s.morning_time && <span className="whitespace-nowrap">Pick-up {clockTime(s.morning_time)}</span>}
                            {s.afternoon_time && <span className="whitespace-nowrap">Drop-off {clockTime(s.afternoon_time)}</span>}
                            {!s.morning_time && !s.afternoon_time && <span>No times</span>}
                            <span className="whitespace-nowrap">{s.children} {s.children === 1 ? "child" : "children"}</span>
                          </span>
                        </span>
                        <StopTools stop={s} routeId={r.id} first={i === 0} last={i === r.stops.length - 1} />
                        <StopDialog routeId={r.id} stop={s} />
                        <RemoveStop id={s.id} name={s.name} count={s.children} />
                      </li>
                    ))}
                  </ol>
                )}
                <div className="p-2"><StopDialog routeId={r.id} /></div>
              </article>
            ))}
          </div>
        )}
      </section>

      <section className="surface max-w-2xl rounded-xl p-5" aria-labelledby="messages">
        <h2 id="messages" className="font-heading text-lg font-semibold text-ink">Messages to parents</h2>
        <p className="mb-4 mt-1 text-sm text-muted-foreground">Sent by WhatsApp from the bus reader&apos;s taps. If a trip ends with a child still tapped on, the Director is told at once, whatever these say.</p>
        <SettingsForm s={settings} />
      </section>
    </>
  );
}
