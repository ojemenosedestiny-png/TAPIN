import type { SchoolBrand } from "@/lib/brand";
import type { CardView } from "@/lib/results-server";
import { ordinal, TRAIT_SCALE } from "@/lib/results";
import { SchoolLogo } from "@/components/brand/school-logo";
import { cn } from "@/lib/utils";

const dateText = (d: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${d}T12:00:00Z`));
const n1 = (v: number | null | undefined) => (v == null ? "—" : Number.isInteger(v) ? String(v) : v.toFixed(1));
const th = "border-b border-border px-1.5 py-1.5 sm:px-2 text-left text-[11px] font-semibold uppercase tracking-wide text-muted-foreground print:text-black";
const td = "border-b border-border px-1.5 py-1.5 tabular-nums sm:px-2";

/**
 * One student's report card: A4 portrait when printed (one card per page), a readable card on screen.
 * The school's own logo, name, motto and address head it.
 */
export function ReportCard({ v, brand, address, className }: { v: CardView; brand: Pick<SchoolBrand, "name" | "logo" | "motto"> | null; address?: string | null; className?: string }) {
  const c = v.card;
  return (
    <article className={cn("report-card surface rounded-2xl p-5 sm:p-7 print:rounded-none print:border-0 print:p-0 print:shadow-none", className)}>
      <header className="flex items-start gap-4 border-b-2 border-brand pb-4">
        {brand && <SchoolLogo brand={brand} className="size-14 sm:size-16" />}
        <div className="min-w-0 flex-1">
          <p className="font-heading text-lg font-semibold leading-tight text-ink sm:text-xl">{brand?.name ?? "School"}</p>
          {brand?.motto && <p className="text-sm italic text-muted-foreground">{brand.motto}</p>}
          {address && <p className="text-xs text-muted-foreground">{address}</p>}
        </div>
        <div className="shrink-0 text-right">
          <p className="text-xs font-semibold uppercase tracking-wide text-brand">Report card</p>
          <p className="text-sm font-medium text-ink">{v.termName}</p>
          {!v.published && <p className="mt-1 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-900 print:border print:border-black print:bg-transparent">Draft, not published</p>}
        </div>
      </header>

      <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-2 text-sm sm:grid-cols-4">
        <Item label="Student" value={v.name} wide />
        <Item label="Admission no." value={v.admissionNo ?? "—"} />
        <Item label="Class" value={v.className} />
        <Item label="Average" value={c.average == null ? "—" : `${n1(c.average)}%${c.grade ? ` (${c.grade})` : ""}`} />
        {v.showPosition && <Item label="Position" value={c.position ? `${ordinal(c.position)} of ${c.classSize}` : "—"} />}
        <Item label="Attendance" value={v.daysOpen ? `${v.daysPresent ?? 0} of ${v.daysOpen} days` : "—"} />
        <Item label="Total score" value={n1(c.totalScore)} />
      </dl>

      <div className="mt-5 overflow-x-auto">
        <table className="w-full border-collapse text-sm sm:min-w-[520px]">
          <thead>
            <tr>
              <th className={th}>Subject</th>
              {v.columns.map((p) => <th key={p.key} className={cn(th, "text-right")}>{p.name}<span className="block font-normal normal-case tracking-normal">/{p.max}</span></th>)}
              <th className={cn(th, "text-right")}>Total<span className="block font-normal normal-case tracking-normal">/100</span></th>
              <th className={th}>Grade</th>
              <th className={cn(th, "hidden text-right sm:table-cell print:table-cell")}>Class avg.</th>
              <th className={cn(th, "hidden sm:table-cell print:table-cell")}>Remark</th>
            </tr>
          </thead>
          <tbody>
            {c.subjects.map((s) => (
              <tr key={s.subject}>
                <td className="border-b border-border px-2 py-1.5 font-medium text-ink">{s.subject}</td>
                {v.columns.map((p) => <td key={p.key} className={cn(td, "text-right")}>{n1(s.scores[p.key])}</td>)}
                <td className={cn(td, "text-right font-semibold text-ink")}>{n1(s.total)}</td>
                <td className={cn(td, "font-semibold", s.grade && /^f/i.test(s.grade) && "text-red-700")}>{s.grade ?? "—"}</td>
                <td className={cn(td, "hidden text-right text-muted-foreground sm:table-cell print:table-cell")}>{n1(s.classAverage)}</td>
                <td className="hidden border-b border-border px-2 py-1.5 text-muted-foreground sm:table-cell print:table-cell">{s.remark ?? ""}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {v.traits.length > 0 && (
        <section className="mt-5 break-inside-avoid">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Behaviour and skills</h3>
          <ul className="mt-2 grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
            {v.traits.map((t) => (
              <li key={t.name} className="flex justify-between gap-3 border-b border-dashed border-border py-1">
                <span>{t.name}</span>
                <span className="font-medium text-ink">{t.rating ? `${t.rating} · ${TRAIT_SCALE[t.rating]}` : "—"}</span>
              </li>
            ))}
          </ul>
          <p className="mt-1 text-[11px] text-muted-foreground">5 Excellent · 4 Very good · 3 Good · 2 Fair · 1 Poor</p>
        </section>
      )}

      <section className="mt-5 grid gap-4 break-inside-avoid sm:grid-cols-2">
        <Comment title="Class teacher's comment" text={v.teacherComment} />
        <Comment title={`${v.headTitle}'s comment`} text={v.headComment} />
      </section>

      <footer className="mt-5 flex flex-wrap items-end justify-between gap-3 border-t border-border pt-3 text-xs text-muted-foreground">
        <span>{v.termName}: {dateText(v.termFrom)} to {dateText(v.termTo)}</span>
        {v.nextTermOn && <span className="font-medium text-ink">Next term begins {dateText(v.nextTermOn)}</span>}
      </footer>
    </article>
  );
}

function Item({ label, value, wide }: { label: string; value: string; wide?: boolean }) {
  return (
    <div className={cn(wide && "col-span-2 sm:col-span-1")}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-medium text-ink">{value}</dd>
    </div>
  );
}

function Comment({ title, text }: { title: string; text: string | null }) {
  return (
    <div className="rounded-xl border border-border p-3">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</p>
      <p className="mt-1 min-h-10 whitespace-pre-line text-sm text-ink">{text || "—"}</p>
    </div>
  );
}
