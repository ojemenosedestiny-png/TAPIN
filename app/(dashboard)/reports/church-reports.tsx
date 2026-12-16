import Link from "next/link";
import { Download, FileBarChart } from "lucide-react";
import type { SchoolUser } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { cameBack, growthChange, growthWeeks, meetingDay, monthName, shortDay, workerRota, type ChurchParent } from "@/lib/church-reports";
import { churchReport } from "@/lib/church-reports-server";
import { formatNgPhone } from "@/lib/phone";
import { niceTicks } from "@/lib/today";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { EmptyState, PageHeader } from "@/components/dashboard/page-header";
import { KpiStrip } from "@/components/dashboard/today-blocks";
import { PrintButton } from "./print-button";

const SHOW = 50;

/** A church's Reports page. Read with the server key: the page guard has checked this is an admin of this church. */
export async function ChurchReports({ user }: { user: SchoolUser }) {
  await requireFeature(user.schoolId, "church_reports");
  const r = await churchReport(createAdminClient(), user.schoolId);
  const weeks = growthWeeks(r);
  const day = meetingDay(weeks);
  const change = growthChange(weeks);
  const back = r.first_timers.filter(cameBack).length;
  const rota = workerRota(r.served);
  const serviceDays = new Set(r.services.map((s) => s.date)).size;
  const last = weeks.at(-1);
  const month = r.months.at(-1)!;

  return (
    <>
      <PageHeader title="Reports" description={`${user.schoolName ?? "Your church"}, the last 12 weeks`}>
        <div className="flex flex-wrap gap-2 print:hidden">
          <PrintButton />
          <Button asChild className="motion-press"><a href="/api/reports/export" download><Download className="size-4" aria-hidden /> Excel</a></Button>
        </div>
      </PageHeader>

      {!weeks.length || !last ? (
        <EmptyState icon={<FileBarChart className="size-7" aria-hidden />} title="Nothing to report yet" body="Your numbers show here after the first service with children checked in." />
      ) : (
        <div className="space-y-6">
          <KpiStrip items={[
            { label: `Children on ${shortDay(last.day)}`, value: last.children, lead: true, caption: change === null ? "The latest week" : change === 0 ? "Steady over the last 4 weeks" : `Last 4 weeks: ${Math.abs(change)}% ${change > 0 ? "up on" : "down on"} the 4 before` },
            { label: "New families", value: month.families, caption: `Registered in ${monthName(month.month)}` },
            { label: "First-timers back", value: back, of: r.first_timers.length, caption: "Came again after their first visit" },
            { label: "Care list", value: r.care.length, tone: "warn", caption: "Regulars not seen for 4 weeks" },
          ]} />

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
            <section className="surface rounded-xl p-5 lg:col-span-2" aria-labelledby="growth-h">
              <h2 id="growth-h" className="text-base font-semibold text-ink">Children each {day}</h2>
              {day === "week" && <p className="mt-0.5 text-sm text-muted-foreground">The fullest day of each week.</p>}
              <Growth weeks={weeks} />
            </section>
            <section className="surface rounded-xl p-5" aria-labelledby="new-h">
              <h2 id="new-h" className="text-base font-semibold text-ink">New families each month</h2>
              <ul className="mt-4 space-y-3 text-sm">
                {r.months.map((m) => {
                  const most = Math.max(1, ...r.months.map((x) => x.families));
                  return (
                    <li key={m.month} className="flex items-center gap-3">
                      <span className="w-9 shrink-0 text-muted-foreground">{monthName(m.month)}</span>
                      <span className="h-4 min-w-0 flex-1" aria-hidden><span className="block h-full rounded-r-[3px] bg-brand" style={{ width: `${(m.families / most) * 100}%` }} /></span>
                      <span className="w-8 shrink-0 text-right font-medium tabular-nums text-ink">{m.families}</span>
                    </li>
                  );
                })}
              </ul>
            </section>
          </div>

          <section className="surface overflow-hidden rounded-xl" aria-labelledby="care-h">
            <div className="px-5 pb-3 pt-4">
              <h2 id="care-h" className="text-base font-semibold text-ink">Care list</h2>
              <p className="mt-0.5 text-sm text-muted-foreground">Families who came at least 3 times and have missed the last 4 weeks you met. Someone should call them.</p>
            </div>
            {r.care.length ? (
              <Table head={["Family", "Parents", "Last came", "Weeks missed"]} min="min-w-[620px]">
                {r.care.slice(0, SHOW).map((f) => (
                  <tr key={f.family_id} className="border-t border-border align-top">
                    <td className="px-5 py-3 font-medium text-ink"><Link href={`/families/${f.family_id}`} className="hover:underline">{f.family}</Link></td>
                    <td className="px-5 py-3"><Parents parents={f.parents} /></td>
                    <td className="whitespace-nowrap px-5 py-3 text-muted-foreground">{shortDay(f.last_day)}</td>
                    <td className="px-5 py-3 tabular-nums text-muted-foreground">{f.missed}</td>
                  </tr>
                ))}
              </Table>
            ) : <p className="border-t border-border px-5 py-5 text-sm text-muted-foreground">Nobody to follow up. Every regular family has been seen in the last 4 weeks.</p>}
            {r.care.length > SHOW && <p className="border-t border-border px-5 py-3 text-sm text-muted-foreground">Showing the {SHOW} seen most recently, of {r.care.length}. The Excel file has them all.</p>}
          </section>

          <section className="surface flex flex-wrap items-center justify-between gap-4 rounded-xl p-5" aria-labelledby="first-h">
            <div>
              <h2 id="first-h" className="text-base font-semibold text-ink">First-timers</h2>
              <p className="mt-0.5 text-sm text-muted-foreground">{r.first_timers.length ? `${r.first_timers.length} new ${r.first_timers.length === 1 ? "family" : "families"} visited, and ${back} came back.` : "No first-time families in the last 12 weeks."}</p>
            </div>
            <Button asChild variant="outline" className="print:hidden"><Link href="/families/first-timers">See first-timers</Link></Button>
          </section>

          <section className="surface overflow-hidden rounded-xl" aria-labelledby="workers-h">
            <div className="px-5 pb-3 pt-4">
              <h2 id="workers-h" className="text-base font-semibold text-ink">Workers</h2>
              <p className="mt-0.5 text-sm text-muted-foreground">Who signed in at the pickup desk, or tapped their staff card, on a service day.</p>
            </div>
            {rota.length ? (
              <Table head={["Name", "Days served", "Last served"]}>
                {rota.map((w) => (
                  <tr key={w.id} className="border-t border-border">
                    <td className="px-5 py-3 font-medium text-ink">{w.name}</td>
                    <td className="px-5 py-3 tabular-nums text-muted-foreground">{w.days.length} of {serviceDays}</td>
                    <td className="whitespace-nowrap px-5 py-3 text-muted-foreground">{shortDay(w.days.at(-1)!)}</td>
                  </tr>
                ))}
              </Table>
            ) : <p className="border-t border-border px-5 py-5 text-sm text-muted-foreground">No worker has signed in on a service day yet.</p>}
          </section>
        </div>
      )}
    </>
  );
}

function Table({ head, min, children }: { head: string[]; min?: string; children: React.ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className={cn("w-full text-sm", min)}>
        <thead className="text-left text-xs text-muted-foreground"><tr className="border-t border-border">{head.map((h) => <th key={h} scope="col" className="px-5 py-2 font-normal">{h}</th>)}</tr></thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

function Parents({ parents }: { parents: ChurchParent[] }) {
  return (
    <ul className="space-y-1">
      {parents.map((p) => <li key={p.phone}><span className="text-ink">{p.name}</span> <a href={`tel:${p.phone}`} className="whitespace-nowrap tabular-nums text-brand hover:underline">{formatNgPhone(p.phone)}</a></li>)}
    </ul>
  );
}

/** One bar a week, each with its number. */
function Growth({ weeks }: { weeks: { day: string; children: number }[] }) {
  const top = niceTicks(Math.max(0, ...weeks.map((w) => w.children))).at(-1)!;
  return (
    <ol className="mt-5 flex gap-1 sm:gap-2" aria-label="Children by week">
      {weeks.map((w, i) => (
        <li key={w.day} className="flex min-w-0 max-w-20 flex-1 flex-col text-center text-xs tabular-nums" aria-label={`${shortDay(w.day)}: ${w.children} children`}>
          <span className="flex h-48 flex-col justify-end border-b-2 border-border" aria-hidden>
            <span className="mb-1 font-medium text-ink">{w.children}</span>
            <span className="motion-grow-y block rounded-t-[3px] bg-brand" style={{ height: `${(w.children / top) * 85}%`, "--d": `${i * 28}ms` } as React.CSSProperties} />
          </span>
          {/* Every other date on a phone, counting back from the latest */}
          <span className={cn("mt-2 flex justify-center whitespace-nowrap text-[11px] text-muted-foreground", (weeks.length - 1 - i) % 2 === 1 && "invisible sm:visible")} aria-hidden>{shortDay(w.day)}</span>
        </li>
      ))}
    </ol>
  );
}
