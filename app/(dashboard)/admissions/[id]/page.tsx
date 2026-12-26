import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, CalendarClock, ExternalLink, FileText, ImageIcon, MapPin } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { requireFeature } from "@/lib/feature-guard";
import { createAdminClient } from "@/lib/supabase/admin";
import { STATUS_LABEL, TEST_LABEL, childName, type AdmissionStatus } from "@/lib/admissions";
import { acceptOptions, applicationDetail } from "@/lib/admissions-server";
import { payUrl } from "@/lib/fees";
import { formatKobo } from "@/lib/money";
import { formatNgPhone } from "@/lib/phone";
import { StatusPill, type PillTone } from "@/components/dashboard/status-pill";
import { AcceptDialog, DeclineDialog, ScheduleDialog, WaiveButton } from "../forms";

export const metadata: Metadata = { title: "Application" };

const TONE: Record<AdmissionStatus, PillTone> = { unpaid: "slate", new: "teal", test: "amber", accepted: "green", declined: "slate" };
const PAY_LABEL: Record<string, string> = { pending: "Started", paid: "Paid", failed: "Failed", cancelled: "Cancelled", expired: "Expired" };

function Rows({ rows }: { rows: [string, React.ReactNode][] }) {
  return (
    <dl className="divide-y divide-border">
      {rows.filter(([, v]) => v !== null && v !== undefined && v !== "").map(([k, v]) => (
        <div key={k} className="grid gap-0.5 py-2.5 sm:grid-cols-[10rem_1fr] sm:gap-4">
          <dt className="text-sm text-muted-foreground">{k}</dt>
          <dd className="min-w-0 text-sm text-ink [overflow-wrap:anywhere]">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

const card = "surface min-w-0 rounded-xl p-5";
const kb = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export default async function ApplicationPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireSchoolArea("admissions");
  await requireFeature(user.schoolId, "admissions");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const db = createAdminClient();
  const a = await applicationDetail(db, user.schoolId, id);
  if (!a) notFound();
  const open = a.status === "new" || a.status === "test";
  const [options, { data: school }] = await Promise.all([
    open ? acceptOptions(db, user.schoolId) : Promise.resolve(null),
    db.from("schools").select("timezone").eq("id", user.schoolId).single(),
  ]);
  const tz = (school?.timezone as string) ?? "Africa/Lagos";
  const child = childName(a);
  const date = (iso: string) => new Date(iso).toLocaleDateString("en-NG", { day: "numeric", month: "long", year: "numeric", timeZone: tz });
  const stamp = (iso: string) => new Date(iso).toLocaleString("en-NG", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: tz });
  const dob = a.date_of_birth ? new Date(`${a.date_of_birth}T12:00:00Z`).toLocaleDateString("en-NG", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }) : null;
  const lagos = a.test_at ? new Date(new Date(a.test_at).getTime() + 60 * 60_000).toISOString() : null; // Lagos is UTC+1 all year
  const current = a.test_kind && lagos ? { kind: a.test_kind, date: lagos.slice(0, 10), time: lagos.slice(11, 16), place: a.test_place ?? "", note: a.test_note ?? "" } : undefined;
  const statusText = a.status === "test" && a.test_kind ? TEST_LABEL[a.test_kind][0].toUpperCase() + TEST_LABEL[a.test_kind].slice(1) : STATUS_LABEL[a.status];

  return (
    <>
      <Link href="/admissions" className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-ink"><ArrowLeft className="size-4" aria-hidden /> Admissions</Link>
      <div className="mb-6 flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-heading text-[28px] font-semibold leading-tight text-ink [overflow-wrap:anywhere] sm:text-[34px]">{child}</h1>
            <StatusPill tone={TONE[a.status]}>{statusText}</StatusPill>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">Applying for {a.class_name} · applied {date(a.created_at)}{a.waived_by ? " · form fee waived" : a.fee_kobo > 0 && a.paid_at ? ` · ${formatKobo(Number(a.fee_kobo))} form fee paid` : ""}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {a.status === "unpaid" && <WaiveButton id={a.id} feeText={formatKobo(Number(a.fee_kobo))} />}
          {open && options && (
            <>
              <ScheduleDialog id={a.id} child={a.child_first} current={current} />
              <AcceptDialog id={a.id} child={child} classId={a.class_id} options={options} />
              <DeclineDialog id={a.id} child={child} />
            </>
          )}
        </div>
      </div>

      {a.status === "unpaid" && (
        <p className="mb-6 rounded-xl bg-muted/60 px-4 py-3 text-sm text-ink">Waiting for the {formatKobo(Number(a.fee_kobo))} form fee. If nobody pays or waives it, the application is removed 7 days after it was sent.</p>
      )}

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-4">
          {a.status === "test" && a.test_at && a.test_kind && (
            <section className={`${card} border-l-4 border-l-amber-500`} aria-label="Test or interview">
              <p className="flex items-start gap-2 font-medium text-ink"><CalendarClock aria-hidden className="mt-0.5 size-4 shrink-0 text-amber-700" />
                {TEST_LABEL[a.test_kind][0].toUpperCase() + TEST_LABEL[a.test_kind].slice(1)} · {stamp(a.test_at)}</p>
              {a.test_place && <p className="mt-1 flex items-start gap-2 text-sm text-ink"><MapPin aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />{a.test_place}</p>}
              {a.test_note && <p className="mt-1 text-sm text-muted-foreground">{a.test_note}</p>}
            </section>
          )}
          {a.status === "accepted" && (
            <section className={`${card} border-l-4 border-l-emerald-600`} aria-label="Decision">
              <p className="font-medium text-ink">Accepted{a.decided_at ? ` on ${date(a.decided_at)}` : ""}. Admission number <span className="tabular-nums">{a.admission_no}</span>.</p>
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
                {a.student_id && <Link href={`/students?student=${a.student_id}`} className="font-medium text-brand hover:underline">Open in Students</Link>}
                {a.billCode && <a href={payUrl(a.billCode)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium text-brand hover:underline">First bill <ExternalLink className="size-3.5" aria-hidden /></a>}
              </div>
              {a.decision_note && <p className="mt-2 text-sm text-muted-foreground">Note sent: {a.decision_note}</p>}
            </section>
          )}
          {a.status === "declined" && (
            <section className={card} aria-label="Decision">
              <p className="font-medium text-ink">Declined{a.decided_at ? ` on ${date(a.decided_at)}` : ""}.</p>
              {a.decision_note && <p className="mt-1 text-sm text-muted-foreground">Note sent: {a.decision_note}</p>}
            </section>
          )}

          <section className={card}>
            <h2 className="mb-1 font-heading text-lg font-semibold text-ink">The child</h2>
            <Rows rows={[
              ["Full name", [a.child_first, a.child_other, a.child_last].filter(Boolean).join(" ")],
              ["Date of birth", dob],
              ["Boy or girl", a.gender === "male" ? "Boy" : a.gender === "female" ? "Girl" : null],
              ["Class applied for", a.class_name],
              ["Last school", a.previous_school],
              ["Health needs", a.health_note],
            ]} />
          </section>

          <section className={card}>
            <h2 className="mb-1 font-heading text-lg font-semibold text-ink">The parent</h2>
            <Rows rows={[
              ["Name", a.parent_name],
              ["Relationship", a.relationship],
              ["WhatsApp", <a key="p" href={`tel:${a.parent_phone}`} className="tabular-nums text-brand hover:underline">{formatNgPhone(a.parent_phone)}</a>],
              ["Email", a.parent_email],
              ["Address", a.address],
            ]} />
          </section>
        </div>

        <div className="min-w-0 space-y-4">
          <section className={card}>
            <h2 className="font-heading text-lg font-semibold text-ink">Documents</h2>
            {a.documents_removed_at ? (
              <p className="mt-2 text-sm text-muted-foreground">Deleted on {date(a.documents_removed_at)}, 6 months after the decision.</p>
            ) : a.documents.length === 0 ? (
              <p className="mt-2 text-sm text-muted-foreground">None uploaded yet. The parent can add them from their application link.</p>
            ) : (
              <ul className="mt-2 divide-y divide-border">
                {a.documents.map((d) => (
                  <li key={d.id} className="flex items-center gap-3 py-2.5">
                    <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                      {d.mime === "application/pdf" ? <FileText className="size-4" /> : <ImageIcon className="size-4" />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium text-ink">{d.label}</span>
                      <span className="block truncate text-xs text-muted-foreground">{d.name} · {kb(d.sizeBytes)}</span>
                    </span>
                    {d.url && <a href={d.url} target="_blank" rel="noreferrer" className="shrink-0 text-sm font-medium text-brand hover:underline">Open<span className="sr-only"> {d.label}</span></a>}
                  </li>
                ))}
              </ul>
            )}
          </section>

          {a.payments.length > 0 && (
            <section className={card}>
              <h2 className="font-heading text-lg font-semibold text-ink">Form fee payments</h2>
              <ul className="mt-2 divide-y divide-border text-sm">
                {a.payments.map((p) => (
                  <li key={p.reference} className="flex items-center justify-between gap-3 py-2.5">
                    <span className="min-w-0">
                      <span className="block tabular-nums text-ink">{formatKobo(p.amountKobo)}</span>
                      <span className="block text-xs text-muted-foreground">{stamp(p.paidAt ?? p.createdAt)} · Online</span>
                    </span>
                    <StatusPill tone={p.status === "paid" ? "green" : p.status === "pending" ? "amber" : "slate"}>{PAY_LABEL[p.status] ?? p.status}</StatusPill>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
    </>
  );
}
