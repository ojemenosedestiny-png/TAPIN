import Link from "next/link";
import { Users } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { attendanceRate, formatRate } from "@/lib/reports";
import { cn } from "@/lib/utils";
import { EmptyState } from "@/components/dashboard/page-header";
import { KpiStrip } from "@/components/dashboard/today-blocks";

export type StaffRow = {
  staff_id: string; school_days: number; present: number; late: number; absent: number;
  early_leaves: number; avg_arrival: string | null; avg_minutes_on_site: number | null;
};

export type BreakRow = { staff_id: string; work_minutes: number; break_minutes: number; breaks: number; over_limit: number; not_returned: number };

export function hoursLabel(minutes: number | null): string {
  if (minutes === null || minutes === undefined) return "—";
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} m`;
}

export function clockLabel(t: string | null): string {
  if (!t) return "—";
  const [h, m] = t.split(":").map(Number);
  return `${((h! + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h! < 12 ? "AM" : "PM"}`;
}

/** Staff tab of Reports (school admins only — teachers can't see staff attendance). */
export async function StaffReport({ from, to, breaks = false }: { from: string; to: string; breaks?: boolean }) {
  const supabase = await createClient();
  const [{ data, error }, { data: staff }, { data: away, error: awayError }] = await Promise.all([
    supabase.rpc("staff_summary", { p_from: from, p_to: to }),
    supabase.from("staff").select("id, name").eq("status", "active"),
    breaks ? supabase.rpc("staff_break_summary", { p_from: from, p_to: to }) : Promise.resolve({ data: [], error: null }),
  ]);
  if (error || awayError) throw new Error("Could not load the staff report.");
  const name = new Map((staff ?? []).map((s) => [s.id, s.name]));
  const rows = ((data ?? []) as StaffRow[]).filter((r) => name.has(r.staff_id))
    .sort((a, b) => (attendanceRate({ ...a, excused: 0 }) ?? 101) - (attendanceRate({ ...b, excused: 0 }) ?? 101) || b.late - a.late);

  const awayOf = new Map(((away ?? []) as BreakRow[]).map((r) => [r.staff_id, r]));

  if (!rows.length) {
    return <EmptyState icon={<Users className="size-7" aria-hidden />} title="No staff attendance in these dates"
      body="Add staff and give them cards; their taps at the gate show up here." action={<Link href="/staff" className="text-sm font-medium text-brand hover:underline">Go to staff</Link>} />;
  }
  const t = rows.reduce((a, r) => ({ school_days: a.school_days + r.school_days, present: a.present + r.present, late: a.late + r.late, early: a.early + r.early_leaves }),
    { school_days: 0, present: 0, late: 0, early: 0 });
  const rate = attendanceRate({ school_days: t.school_days, present: t.present - t.late, late: t.late, excused: 0 });

  return (
    <>
      <KpiStrip items={[
        { label: "Staff attendance", value: Math.round(rate ?? 0), suffix: "%", lead: true, caption: `Of ${t.school_days.toLocaleString()} staff-days` },
        { label: "Late arrivals", value: t.late, tone: "warn", caption: `${rows.filter((r) => r.late > 0).length} staff` },
        { label: "Left early", value: t.early, caption: "Released before closing" },
      ]} />
      <section className="motion-rise mt-6 overflow-x-auto surface rounded-xl" aria-labelledby="by-staff">
        <div className="flex flex-wrap items-baseline justify-between gap-2 px-5 pb-1 pt-4">
          <h2 id="by-staff" className="text-base font-semibold text-ink">By staff member</h2>
          <p className="text-xs text-muted-foreground">{rows.length} staff · lowest attendance first</p>
        </div>
        <table className={cn("w-full text-sm", breaks ? "min-w-[860px] [&_td]:px-2 [&_th]:px-2 [&_td:first-child]:pl-5 [&_th:first-child]:pl-5 [&_td:last-child]:pr-5 [&_th:last-child]:pr-5" : "min-w-[760px]")}>
          <thead className="text-left text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="px-5 py-2 font-normal">Name</th>
              <th scope="col" className="px-3 py-2 text-right font-normal">Days</th>
              <th scope="col" className="px-3 py-2 text-right font-normal">Present</th>
              <th scope="col" className="px-3 py-2 text-right font-normal">Late</th>
              <th scope="col" className="px-3 py-2 text-right font-normal">Absent</th>
              <th scope="col" className="px-3 py-2 text-right font-normal">Usually arrives</th>
              <th scope="col" className="px-3 py-2 text-right font-normal">Average on site</th>
              {breaks && <>
                <th scope="col" className="px-3 py-2 text-right font-normal">Hours at work</th>
                <th scope="col" className="px-3 py-2 text-right font-normal">On breaks</th>
                <th scope="col" className="px-3 py-2 text-right font-normal">Over limit</th>
              </>}
              <th scope="col" className="px-5 py-2 text-right font-normal">Attendance</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const b = awayOf.get(r.staff_id);
              const rRate = attendanceRate({ school_days: r.school_days, present: r.present - r.late, late: r.late, excused: 0 });
              return (
                <tr key={r.staff_id} className="border-t border-border">
                  <td className="px-5 py-2.5"><Link href={`/staff?person=${r.staff_id}`} className="font-medium text-ink hover:text-brand">{name.get(r.staff_id)}</Link></td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">{r.school_days}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-ink">{r.present}</td>
                  <td className={cn("px-3 py-2.5 text-right tabular-nums", r.late ? "text-amber-800" : "text-muted-foreground")}>{r.late}</td>
                  <td className={cn("px-3 py-2.5 text-right tabular-nums", r.absent ? "font-medium text-red-700" : "text-muted-foreground")}>{r.absent}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-ink">{clockLabel(r.avg_arrival)}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums text-ink">{hoursLabel(r.avg_minutes_on_site)}{r.early_leaves ? <span className="block text-xs text-muted-foreground">{r.early_leaves} left early</span> : null}</td>
                  {breaks && <>
                    <td className="px-3 py-2.5 text-right tabular-nums text-ink">{hoursLabel(b?.work_minutes ?? 0)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums text-ink">{hoursLabel(b?.break_minutes ?? 0)}{b?.breaks ? <span className="block text-xs text-muted-foreground">{b.breaks} {b.breaks === 1 ? "break" : "breaks"}</span> : null}</td>
                    <td className={cn("px-3 py-2.5 text-right tabular-nums", b?.over_limit || b?.not_returned ? "text-amber-800" : "text-muted-foreground")}>{b?.over_limit ?? 0}{b?.not_returned ? <span className="block text-xs">{b.not_returned} didn&apos;t come back</span> : null}</td>
                  </>}
                  <td className={cn("px-5 py-2.5 text-right tabular-nums", rRate !== null && rRate < 80 ? "font-medium text-red-700" : "text-ink")}>{formatRate(rRate)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </section>
      <p className="mt-3 text-xs text-muted-foreground">Late = arrived after {breaks ? "the start time" : <>the school&apos;s resumption time</>}. Average on site counts days with both a sign-in and a sign-out.{breaks && " Hours at work are the same days, weekends included, less the breaks. Someone who stepped out and didn't come back is counted as gone home when they left."}</p>
    </>
  );
}
