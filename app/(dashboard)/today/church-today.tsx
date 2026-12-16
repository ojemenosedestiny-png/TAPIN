import Link from "next/link";
import { HousePlus } from "lucide-react";
import type { SchoolUser } from "@/lib/auth/session";
import type { createClient } from "@/lib/supabase/server";
import { clock, serviceDay } from "@/lib/church";
import type { ChurchNumbers } from "@/lib/church-alerts";
import { collectState } from "@/lib/church-room";
import { createAdminClient } from "@/lib/supabase/admin";
import { fetchAllPages } from "@/lib/reports";
import { localDate } from "@/lib/time";
import { Button } from "@/components/ui/button";
import { AutoRefresh } from "@/components/dashboard/auto-refresh";
import { KpiStrip } from "@/components/dashboard/today-blocks";
import { StatusPill } from "@/components/dashboard/status-pill";

type Db = Awaited<ReturnType<typeof createClient>>;
type Service = { id: string; name: string; weekday: number | null; on_date: string | null; checkin_opens_at: string; starts_at: string; ends_at: string };

/** A church's Today: today's services, who is registered, and families waiting to be approved. */
export async function ChurchToday({ user, supabase, school, now }: { user: SchoolUser; supabase: Db; school: { name: string; timezone: string }; now: Date }) {
  const tz = school.timezone;
  const today = localDate(now, tz);
  const weekday = new Date(`${today}T12:00:00Z`).getUTCDay() || 7;
  const head = { count: "exact" as const, head: true };
  const [{ data: rows }, { data: sessions }, families, children, firstTimers, waiting, rooms] = await Promise.all([
    supabase.from("services").select("id, name, weekday, on_date, checkin_opens_at, starts_at, ends_at").eq("active", true).order("starts_at"),
    supabase.from("service_sessions").select("id, service_id, name, status, ends_at").or(`date.eq.${today},status.eq.open`),
    supabase.from("families").select("id", head),
    supabase.from("students").select("id", head).eq("status", "active"),
    supabase.from("families").select("id", head).eq("first_timer", true),
    supabase.from("family_signups").select("id", head),
    supabase.from("rooms").select("id, name, capacity").order("min_age_months").order("name"),
  ]);
  const services = (rows ?? []) as Service[];
  const state = new Map((sessions ?? []).map((s) => [s.service_id as string, s.status as string]));
  const todays = services.filter((s) => s.on_date === today || s.weekday === weekday || state.get(s.id) === "open");
  // The next one, when there's nothing today.
  const daysAway = (s: Service) => (s.weekday ? (s.weekday - weekday + 7) % 7 : s.on_date! > today ? (Date.parse(s.on_date!) - Date.parse(today)) / 86_400_000 : Infinity);
  const next = [...services].filter((s) => daysAway(s) !== Infinity).sort((a, b) => daysAway(a) - daysAway(b) || a.starts_at.localeCompare(b.starts_at))[0];
  const dateLine = new Intl.DateTimeFormat("en-NG", { weekday: "long", day: "numeric", month: "long", timeZone: tz }).format(now);
  const forms = waiting.count ?? 0;
  // Who is in each room now, for every service with check-in open, or finished with children still waiting.
  const came = sessions?.length
    ? await fetchAllPages<{ session_id: string; room_id: string | null; released_at: string | null }>((from, to) => supabase.from("church_checkins").select("session_id, room_id, released_at")
      .in("session_id", sessions.map((s) => s.id as string)).order("id").range(from, to))
    : [];
  const inside = came.filter((c) => !c.released_at);
  const showNow = (sessions ?? []).filter((s) => s.status === "open" || inside.some((c) => c.session_id === s.id));

  // Today's numbers once check-in has opened. The function is the server's, so it is asked for this user's own church.
  const { data: numbers } = sessions?.length
    ? await createAdminClient().rpc("church_summary", { p_school: user.schoolId, p_day: today, p_now: now.toISOString() }) : { data: null };
  const n = numbers as ChurchNumbers | null;

  return (
    <>
      <AutoRefresh />
      <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="motion-rise">
          <h1 className="font-heading text-[28px] font-semibold leading-tight text-ink sm:text-[34px]">Today</h1>
          <p className="mt-1 text-sm text-muted-foreground">{dateLine} · {school.name}</p>
        </div>
        <Button asChild className="motion-press"><Link href="/families/new"><HousePlus className="size-4" aria-hidden /> Register a family</Link></Button>
      </div>

      {forms > 0 && (
        <p className="mb-6 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-950 ring-1 ring-amber-200">
          {forms === 1 ? "1 family is" : `${forms} families are`} waiting to be registered. <Link href="/families" className="font-medium underline">Check {forms === 1 ? "it" : "them"}</Link>
        </p>
      )}

      {n && (
        <section aria-label="Today so far" className="mb-8">
          <KpiStrip items={[
            { label: "Children today", value: n.children, caption: `From ${n.families} ${n.families === 1 ? "family" : "families"}`, lead: true },
            { label: "First-timers", value: n.first_timers, caption: "Families on their first visit" },
            { label: "Workers", value: n.workers ?? 0, caption: "Signed in today" },
            { label: "Refused pickups", value: n.refused, caption: "Red Do not release screens", tone: "negative" },
          ]} />
        </section>
      )}

      <section aria-labelledby="services-h" className="mb-8">
        <h2 id="services-h" className="mb-3 text-lg font-semibold text-ink">Today&apos;s services</h2>
        {todays.length ? (
          <ul className="surface divide-y divide-border rounded-xl">
            {todays.map((s) => {
              const st = state.get(s.id);
              return (
                <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-4">
                  <div>
                    <p className="font-medium text-ink">{s.name}</p>
                    <p className="text-sm text-muted-foreground">{clock(s.starts_at)} to {clock(s.ends_at)}</p>
                  </div>
                  <StatusPill tone={st === "open" ? "teal" : "slate"} dot={st === "open"}>{st === "open" ? "Check-in open" : st === "closed" ? "Finished" : `Check-in from ${clock(s.checkin_opens_at)}`}</StatusPill>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="surface rounded-xl px-4 py-5 text-sm text-muted-foreground">
            {next ? <>No service today. Next: <span className="font-medium text-ink">{next.name}</span>, {serviceDay(next).replace(/^Every /, "")}, {clock(next.starts_at)}.</> : <>No services yet. <Link href="/services" className="font-medium text-brand hover:underline">Add your services</Link></>}
          </p>
        )}
      </section>

      {showNow.map((s) => {
        const here = inside.filter((r) => r.session_id === s.id);
        const without = here.filter((r) => !r.room_id).length;
        const collected = came.filter((r) => r.session_id === s.id && r.released_at).length;
        return (
          <section key={s.id as string} aria-label={`Rooms, ${s.name}`} className="mb-8">
            <div className="mb-3 flex items-baseline justify-between gap-3">
              <h2 className="text-lg font-semibold text-ink">Children in now: {s.name}</h2>
              <p className="text-sm tabular-nums text-muted-foreground"><span className="font-medium text-ink">{here.length}</span> in now, <span className="font-medium text-ink">{collected}</span> collected</p>
            </div>
            {here.length > 0 && collectState(s.ends_at as string, now) === "late" && (
              <p role="alert" className="mb-3 rounded-xl bg-red-50 px-4 py-3 text-sm font-medium text-red-900 ring-1 ring-red-200">
                This service is over and {here.length === 1 ? "1 child has" : `${here.length} children have`} not been collected.
              </p>
            )}
            <ul className="surface divide-y divide-border rounded-xl">
              {(rooms.data ?? []).map((r) => {
                const n = here.filter((x) => x.room_id === r.id).length;
                return (
                  <li key={r.id as string} className="flex items-center justify-between gap-3 px-4 py-3">
                    <Link href={`/room?room=${r.id}`} className="min-w-0 truncate font-medium text-ink hover:underline">{r.name}</Link>
                    <p className="flex shrink-0 items-center gap-3 text-sm tabular-nums">
                      {n >= r.capacity && <StatusPill tone="amber">Full</StatusPill>}
                      <span className={n >= r.capacity ? "font-medium text-amber-800" : "text-muted-foreground"}>{n} of {r.capacity}</span>
                    </p>
                  </li>
                );
              })}
              {without > 0 && (
                <li className="flex items-center justify-between gap-3 px-4 py-3 text-sm text-amber-800">
                  <p className="font-medium">No room for their age</p><p className="tabular-nums">{without}</p>
                </li>
              )}
            </ul>
          </section>
        );
      })}

      <KpiStrip items={[
        { label: "Families", value: families.count ?? 0, caption: "registered", lead: true },
        { label: "Children", value: children.count ?? 0, caption: "registered" },
        { label: "First-timers", value: firstTimers.count ?? 0, caption: "families marked as new" },
        { label: "Rooms", value: rooms.data?.length ?? 0, caption: "for check-in" },
      ]} />
    </>
  );
}
