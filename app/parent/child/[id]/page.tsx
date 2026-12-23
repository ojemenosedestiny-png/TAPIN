import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Award, Bus, MapPin, MessageSquare, Receipt as ReceiptIcon } from "lucide-react";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { PHOTO_BUCKET } from "@/lib/photos";
import { schoolHas } from "@/lib/plans";
import { formatKobo } from "@/lib/money";
import { attendanceRate, formatRate } from "@/lib/reports";
import { loadTimelines, timelineRange } from "@/lib/timeline-server";
import { parentQuizScores } from "@/lib/quiz-server";
import { STATE_LABEL, STATE_TONE, markText } from "@/lib/assignments";
import { childAssignments, type StudentAssignment } from "@/lib/assignments-server";
import { CHILD_TABS, METHOD_LABEL, groupAttendance, isChildTab, receiptNo, type ChildTab } from "@/lib/parent-portal";
import { attendanceHistory, childFees, childPhotos, myFamily, type Kid } from "@/lib/parent-portal-server";
import { pickupFor, walletData } from "@/lib/parent-family-server";
import { childCards } from "@/lib/results-server";
import { childBus } from "@/lib/transport-server";
import { clockTime } from "@/lib/transport";
import { brandById } from "@/lib/brand-server";
import { localDate } from "@/lib/time";
import { ReportCard } from "@/components/results/report-card";
import { TermPicker } from "@/components/results/term-picker";
import { PrintButton } from "@/app/(dashboard)/reports/print-button";
import { PortalFrame } from "@/components/parent/portal-frame";
import { DayTimeline } from "@/components/parent/day-timeline";
import { WalletCard } from "@/components/parent/wallet-card";
import { MomentImage } from "@/components/parent/moment-image";
import { PersonAvatar } from "@/components/dashboard/person-avatar";
import { AttendancePill } from "@/components/dashboard/status-pill";
import { Badge } from "@/components/ui/badge";
import { ParentPickup } from "../../pickup";
import { cn } from "@/lib/utils";

export const metadata: Metadata = { title: "My child" };

const LABEL: Record<ChildTab, string> = { today: "Today", attendance: "Attendance", learning: "Learning", results: "Results", fees: "Fees", wallet: "Wallet", pickup: "Pickup", photos: "Photos" };
const day = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-NG", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

function Card({ title, children, note }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <section className="motion-rise rounded-2xl border border-border bg-card p-5" aria-label={title}>
      <h2 className="font-semibold text-ink">{title}</h2>
      {note && <p className="mt-0.5 text-sm text-muted-foreground">{note}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

/** Which tabs this child's school has switched on. */
async function tabsFor(kid: Kid): Promise<ChildTab[]> {
  const db = createAdminClient();
  const [fees, wallet, pickup, moments, quiz, teach, results] = await Promise.all(["fees", "wallet", "pickup", "moments", "daily_quiz", "teacher_portal", "results"].map((f) => schoolHas(db, kid.school_id, f as "fees")));
  const on: Record<ChildTab, boolean> = { today: true, attendance: true, learning: !!quiz || !!teach, results: !!results, fees: !!fees, wallet: !!wallet, pickup: !!pickup, photos: !!moments };
  return CHILD_TABS.filter((t) => on[t]);
}

async function TodayTab({ kid }: { kid: Kid }) {
  const db = createAdminClient();
  const range = await timelineRange(db, kid.school_id, kid.timezone);
  const [days, bus] = await Promise.all([
    loadTimelines(db, kid.student_id, range.from, range.today, new Date(), { guardianId: kid.guardian_id }),
    schoolHas(db, kid.school_id, "transport").then((on) => (on ? childBus(db, kid.student_id, kid.school_id, kid.timezone) : null)),
  ]);
  return (
    <div className="space-y-4">
      {bus && <BusCard bus={bus} first={kid.first_name} tz={kid.timezone} />}
      <DayTimeline days={days} first={kid.first_name} />
    </div>
  );
}

/** The child's school bus: their stop and times, and today's taps on and off. No staff phone numbers. */
function BusCard({ bus, first, tz }: { bus: NonNullable<Awaited<ReturnType<typeof childBus>>>; first: string; tz: string }) {
  const at = (iso: string) => new Date(iso).toLocaleTimeString("en-NG", { hour: "numeric", minute: "2-digit", timeZone: tz });
  const times = [bus.morning && `Pick-up ${clockTime(bus.morning)}`, bus.afternoon && `Drop-off ${clockTime(bus.afternoon)}`].filter(Boolean).join(" · ");
  return (
    <section className="motion-rise rounded-2xl border border-border bg-card p-5" aria-label="School bus">
      <div className="flex items-start gap-3">
        <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-brand-light text-brand"><Bus className="size-5" aria-hidden /></span>
        <div className="min-w-0">
          <h2 className="font-semibold text-ink">{bus.bus ?? "School bus"}{bus.plate && <span className="ml-2 font-mono text-xs font-normal text-muted-foreground">{bus.plate}</span>}</h2>
          <p className="flex items-center gap-1 text-sm text-muted-foreground"><MapPin className="size-3.5 shrink-0" aria-hidden />{bus.stop ?? bus.route}{times ? ` · ${times}` : ""}</p>
        </div>
      </div>
      {bus.today.length > 0 ? (
        <ul className="mt-4 space-y-1.5 border-t border-border pt-3 text-sm">
          {bus.today.map((t, i) => (
            <li key={i} className="flex justify-between gap-3"><span className="text-ink">{t.kind === "on" ? (t.direction === "home" ? "Left school on the bus" : "Got on the bus") : t.direction === "home" ? "Got off at their stop" : "Got off at school"}</span><span className="tabular-nums text-muted-foreground">{at(t.at)}</span></li>
          ))}
        </ul>
      ) : <p className="mt-3 border-t border-border pt-3 text-sm text-muted-foreground">{first} hasn&apos;t tapped on the bus today.</p>}
    </section>
  );
}

async function AttendanceTab({ kid }: { kid: Kid }) {
  const { days, terms } = await attendanceHistory(kid);
  const groups = groupAttendance(days, terms);
  if (!groups.length) return <Card title="Attendance"><p className="text-sm text-muted-foreground">No school days recorded yet.</p></Card>;
  return (
    <div className="space-y-4">
      {groups.map((g, i) => {
        const rate = attendanceRate({ school_days: g.schoolDays, present: g.present, late: g.late, excused: g.excused });
        return (
          <section key={g.label} className="motion-rise rounded-2xl border border-border bg-card p-5" aria-label={g.label}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="font-semibold text-ink">{g.label}</h2>
              <p className="font-heading text-2xl font-semibold tabular-nums text-ink">{formatRate(rate)}</p>
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">{g.schoolDays} school days · {g.present} on time · {g.late} late · {g.absent} absent · {g.excused} excused</p>
            <details className="mt-3" open={i === 0}>
              <summary className="cursor-pointer text-sm text-muted-foreground hover:text-ink">Every day</summary>
              <ul className="mt-2 divide-y divide-border text-sm">
                {g.days.map((d) => (
                  <li key={d.date} className="flex items-center justify-between gap-3 py-2"><span className="text-ink">{day(d.date)}</span><AttendancePill status={d.status} /></li>
                ))}
              </ul>
            </details>
          </section>
        );
      })}
    </div>
  );
}

async function LearningTab({ kid }: { kid: Kid }) {
  const db = createAdminClient();
  const [quizOn, work] = await Promise.all([
    schoolHas(db, kid.school_id, "daily_quiz"),
    childAssignments(db, { id: kid.student_id, schoolId: kid.school_id, classId: kid.class_id }, { limit: 20 }),
  ]);
  const teachOn = await schoolHas(db, kid.school_id, "teacher_portal");
  return (
    <div className="space-y-4">
      {teachOn && <ChildAssignments work={work} kid={kid} />}
      {quizOn && <QuizScores kid={kid} />}
    </div>
  );
}

function ChildAssignments({ work, kid }: { work: StudentAssignment[]; kid: Kid }) {
  return (
    <Card title="Assignments" note="Work set for the class, newest first.">
      {work.length === 0 ? <p className="text-sm text-muted-foreground">No assignments set yet.</p> : (
        <ul className="divide-y divide-border text-sm">
          {work.map((a) => (
            <li key={a.id} className="flex items-center justify-between gap-3 py-2.5">
              <span className="min-w-0">
                <span className="block truncate text-ink">{a.title}</span>
                <span className="block truncate text-xs text-muted-foreground">{a.subject} · due {new Date(a.due_at).toLocaleString("en-NG", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true, timeZone: kid.timezone })}</span>
              </span>
              <span className="flex shrink-0 items-center gap-2">
                {a.submission?.mark != null && <strong className="tabular-nums text-ink">{markText(a.submission.mark, a.max_mark)}</strong>}
                <span className={cn("rounded-full px-2 py-0.5 text-xs font-medium", STATE_TONE[a.state])}>{STATE_LABEL[a.state]}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

async function QuizScores({ kid }: { kid: Kid }) {
  const scores = (await parentQuizScores(createAdminClient(), kid.school_id, [kid.student_id])).get(kid.student_id);
  if (!scores) return <Card title="Quiz scores"><p className="text-sm text-muted-foreground">The school doesn&apos;t share quiz scores with parents.</p></Card>;
  return (
    <Card title="Quiz scores" note="The daily quizzes of the last two weeks.">
      {scores.length === 0 ? <p className="text-sm text-muted-foreground">No quizzes taken yet.</p> : (
        <ul className="divide-y divide-border text-sm">
          {scores.map((q, n) => (
            <li key={n} className="flex items-center justify-between gap-3 py-2.5">
              <span className="min-w-0"><span className="block truncate text-ink">{q.subject}</span>{q.topic && <span className="block truncate text-xs text-muted-foreground">{q.topic}</span>}</span>
              <span className="shrink-0 text-right">
                <strong className={cn("tabular-nums", q.total && q.score / q.total < 0.5 ? "text-amber-800" : "text-ink")}>{q.score}/{q.total}</strong>
                <span className="block text-xs text-muted-foreground">{new Date(q.at).toLocaleDateString("en-NG", { day: "numeric", month: "short", timeZone: kid.timezone })}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

async function FeesTab({ kid }: { kid: Kid }) {
  const bills = await childFees(createAdminClient(), kid.student_id, kid.school_id);
  if (!bills?.length) return <Card title="School fees"><p className="text-sm text-muted-foreground">No bills yet.</p></Card>;
  return (
    <div className="space-y-4">
      {bills.map((b) => (
        <section key={b.id} className="motion-rise rounded-2xl border border-border bg-card p-5" aria-label={b.term}>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="font-semibold text-ink">{b.term}</h2>
              {b.dueOn && <p className="text-xs text-muted-foreground">Due {day(b.dueOn)}</p>}
            </div>
            {b.owingKobo > 0 ? <Badge variant="destructive">{formatKobo(b.owingKobo)} to pay</Badge> : <Badge>Paid in full</Badge>}
          </div>
          <dl className="mt-4 grid grid-cols-3 gap-3 rounded-xl bg-muted/50 p-3 text-sm">
            <div><dt className="text-xs text-muted-foreground">Bill</dt><dd className="font-semibold tabular-nums text-ink">{formatKobo(b.totalKobo)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">Paid</dt><dd className="font-semibold tabular-nums text-ink">{formatKobo(b.paidKobo)}</dd></div>
            <div><dt className="text-xs text-muted-foreground">To pay</dt><dd className={cn("font-semibold tabular-nums", b.owingKobo ? "text-amber-800" : "text-ink")}>{formatKobo(b.owingKobo)}</dd></div>
          </dl>
          {b.payLink && <Link href={b.payLink} className="mt-4 inline-flex w-full items-center justify-center rounded-lg bg-brand px-4 py-2.5 text-sm font-semibold text-primary-foreground hover:opacity-90 sm:w-auto">Pay {formatKobo(b.owingKobo)} online</Link>}
          <details className="mt-4">
            <summary className="cursor-pointer text-sm text-muted-foreground hover:text-ink">What the bill is for</summary>
            <ul className="mt-2 divide-y divide-border text-sm">
              {b.lines.map((l, i) => <li key={i} className="flex justify-between gap-3 py-2"><span className="text-ink">{l.label}</span><span className="tabular-nums text-ink">{formatKobo(l.amountKobo)}</span></li>)}
            </ul>
          </details>
          {b.payments.length > 0 && (
            <div className="mt-4">
              <p className="text-sm font-medium text-ink">Payments and receipts</p>
              <ul className="mt-1 divide-y divide-border text-sm">
                {b.payments.map((p) => (
                  <li key={p.id} className="flex items-center justify-between gap-3 py-2.5">
                    <span className="min-w-0"><span className="block tabular-nums text-ink">{formatKobo(p.amountKobo)}</span><span className="block text-xs text-muted-foreground">{new Date(p.paidAt).toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric", timeZone: kid.timezone })} · {METHOD_LABEL[p.method] ?? p.method}</span></span>
                    <Link href={`/parent/receipt/${p.id}`} className="inline-flex shrink-0 items-center gap-1 text-sm font-medium text-brand hover:underline"><ReceiptIcon className="size-4" aria-hidden /> Receipt {receiptNo(p.reference)}</Link>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      ))}
    </div>
  );
}

async function WalletTab({ kid, guardianIds }: { kid: Kid; guardianIds: string[] }) {
  const w = (await walletData([{ id: kid.student_id, first: kid.first_name }], guardianIds)).get(kid.student_id);
  return w ? <section className="motion-rise rounded-2xl border border-border bg-card p-5"><WalletCard w={w} /></section> : <Card title="Wallet"><p className="text-sm text-muted-foreground">The tuck-shop wallet isn&apos;t on at this school.</p></Card>;
}

async function PickupTab({ kid }: { kid: Kid }) {
  const { pickupKids, pickupPeople } = await pickupFor([{ id: kid.student_id, first: kid.first_name }]);
  if (!pickupKids.size) return <Card title="Pickup"><p className="text-sm text-muted-foreground">Safe pickup isn&apos;t on at this school.</p></Card>;
  return <ParentPickup people={[...pickupPeople.values()]} kids={[{ id: kid.student_id, name: kid.first_name }]} />;
}

async function PhotosTab({ kid }: { kid: Kid }) {
  const photos = await childPhotos(createAdminClient(), kid);
  if (!photos?.length) return <Card title="Photos"><p className="text-sm text-muted-foreground">No photos of {kid.first_name} shared yet.</p></Card>;
  return (
    <Card title="Photos" note={`Moments the school shared of ${kid.first_name}. Only you and other parents of the children in a photo can see it.`}>
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {photos.map((p) => (
          <li key={p.momentId} className="min-w-0">
            <MomentImage src={p.image} momentId={p.momentId} />
            <p className="mt-1 truncate text-xs text-muted-foreground">{day(p.date)}{p.caption ? ` · ${p.caption}` : ""}</p>
          </li>
        ))}
      </ul>
    </Card>
  );
}

async function ResultsTab({ kid, term }: { kid: Kid; term?: string }) {
  const db = createAdminClient();
  const r = await childCards(db, { id: kid.student_id, schoolId: kid.school_id }, { termId: term, today: localDate(new Date(), kid.timezone) });
  if (!r) return null;
  if (r.held) return <Card title="Report card"><p className="text-sm text-ink">{kid.first_name}&apos;s report card is ready. Please see the school office to collect it.</p></Card>;
  if (!r.view) {
    return (
      <div className="flex flex-col items-center gap-2 rounded-2xl border border-border bg-card px-6 py-10 text-center">
        <span className="flex size-11 items-center justify-center rounded-full bg-muted text-muted-foreground"><Award className="size-5" aria-hidden /></span>
        <p className="font-medium text-ink">No report card yet</p>
        <p className="max-w-sm text-sm text-muted-foreground">{kid.first_name}&apos;s report card shows here as soon as the school publishes it.</p>
      </div>
    );
  }
  const [brand, { data: school }] = await Promise.all([brandById(kid.school_id), db.from("schools").select("address").eq("id", kid.school_id).single()]);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-end gap-3 print:hidden">
        <Suspense><TermPicker terms={r.terms} value={r.terms.some((t) => t.id === term) ? term! : r.terms[0]?.id ?? ""} /></Suspense>
        <PrintButton />
      </div>
      <ReportCard v={r.view} brand={brand} address={(school?.address as string) ?? null} />
    </div>
  );
}

async function Child({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string; term?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  if (!z.uuid().safeParse(id).success) notFound();
  const fam = await myFamily();
  if (!fam) redirect("/parent");
  const kid = fam.kids.find((k) => k.student_id === id);
  if (!kid) notFound();
  const tabs = await tabsFor(kid);
  const tab: ChildTab = isChildTab(sp.tab) && tabs.includes(sp.tab) ? sp.tab : "today";
  const db = createAdminClient();
  const { data: signed } = kid.photo_url ? await db.storage.from(PHOTO_BUCKET).createSignedUrl(kid.photo_url, 300) : { data: null };
  const name = `${kid.first_name} ${kid.last_name}`;
  return (
    <div className="space-y-5">
      <div className="flex items-center gap-4 print:hidden">
        <PersonAvatar name={name} src={signed?.signedUrl ?? null} size="md" />
        <div className="min-w-0 flex-1">
          <h1 className="truncate font-heading text-2xl font-semibold leading-tight text-ink sm:text-[28px]">{name}</h1>
          <p className="truncate text-sm text-muted-foreground">{kid.class_name ?? "No class"} · {kid.school_name}</p>
        </div>
        <Link href={`/parent/messages?new=1&child=${kid.student_id}`} className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-2 text-sm font-medium text-ink hover:bg-muted"><MessageSquare className="size-4" aria-hidden /><span className="hidden sm:inline">Message the school</span><span className="sm:hidden">Message</span></Link>
      </div>
      <nav aria-label={`${kid.first_name}'s pages`} className="-mx-4 overflow-x-auto px-4 print:hidden">
        <ul className="flex w-max gap-1 rounded-xl bg-muted p-1">
          {tabs.map((t) => (
            <li key={t}>
              <Link href={`/parent/child/${kid.student_id}${t === "today" ? "" : `?tab=${t}`}`} aria-current={t === tab ? "page" : undefined}
                className={cn("block whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium transition-colors", t === tab ? "bg-card text-ink shadow-sm" : "text-muted-foreground hover:text-ink")}>{LABEL[t]}</Link>
            </li>
          ))}
        </ul>
      </nav>
      {tab === "today" && <TodayTab kid={kid} />}
      {tab === "attendance" && <AttendanceTab kid={kid} />}
      {tab === "learning" && <LearningTab kid={kid} />}
      {tab === "results" && <ResultsTab kid={kid} term={sp.term} />}
      {tab === "fees" && <FeesTab kid={kid} />}
      {tab === "wallet" && <WalletTab kid={kid} guardianIds={fam.guardianIds} />}
      {tab === "pickup" && <PickupTab kid={kid} />}
      {tab === "photos" && <PhotosTab kid={kid} />}
    </div>
  );
}

export default function ChildPage(props: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string; term?: string }> }) {
  return <PortalFrame><Child {...props} /></PortalFrame>;
}
