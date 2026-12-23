import type { Metadata } from "next";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { LogOut } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { PHOTO_BUCKET } from "@/lib/photos";
import { attendanceRate, formatRate, type DayStatus } from "@/lib/reports";
import { friendlyTime, localDate } from "@/lib/time";
import { cn } from "@/lib/utils";
import { Wordmark } from "@/components/brand/logo";
import { PersonAvatar } from "@/components/dashboard/person-avatar";
import { AttendancePill } from "@/components/dashboard/status-pill";
import { Skeleton } from "@/components/ui/skeleton";
import { ChannelChoice } from "./channel-choice";
import { ClassUpdateChoice } from "./class-update-choice";
import { DayTimeline } from "@/components/parent/day-timeline";
import { PhotoConsent } from "./photo-consent";
import { loadTimelines, timelineRange } from "@/lib/timeline-server";
import { classUpdateModes } from "@/lib/class-updates-server";
import { AssistantCard } from "@/components/parent/assistant-card";
import { loadAssistantNumber } from "@/lib/assistant-number";
import { ParentPickup } from "./pickup";
import { pickupFor, walletData } from "@/lib/parent-family-server";
import { parentSignOut } from "./login/actions";
import { ParentPassword } from "./parent-password";
import { BrandStyle } from "@/components/brand/school-brand";
import { SchoolWordmark } from "@/components/brand/school-logo";
import { siteSchool } from "@/lib/brand-server";
import { PoweredBy } from "@/components/brand/powered-by";
import { ParentBank, WalletCard } from "@/components/parent/wallet-card";
import { BANKS } from "@/lib/bank";
import { schoolHas } from "@/lib/plans";
import { parentQuizScores } from "@/lib/quiz-server";
import Link from "next/link";
import { ChevronRight, Megaphone } from "lucide-react";
import { unreadForParent } from "@/lib/parent-portal";
import { announcementsFor, childTabs, parentThreads } from "@/lib/parent-portal-server";
import { TileGrid, type Tile } from "@/components/portal/tiles";
import { ChildrenCard, ParentHeader, childTiles, evenTiles, messagesTile, type KidToday } from "@/components/parent/parent-home";
import { Bell, KeyRound, ShieldCheck } from "lucide-react";

export const metadata: Metadata = { title: "My children" };

type Child = {
  student_id: string; first_name: string; last_name: string; class_name: string | null; school_name: string; timezone: string;
  photo_url: string | null; guardian_id: string; channel: "sms" | "whatsapp";
};
type Day = { date: string; status: DayStatus; sign_in_at: string | null; sign_out_at: string | null; early_release: boolean; excused_reason: string | null };

const DOT: Record<DayStatus, string> = { present: "bg-brand", late: "bg-warn", absent: "bg-red-400", excused: "bg-slate-400", pending: "bg-slate-200" };

async function Portal() {
  const supabase = await createClient();
  const { data: auth } = await supabase.auth.getUser();
  if (!auth.user) redirect("/parent/login");
  const [{ data: kids }, assistant] = await Promise.all([supabase.rpc("parent_children"), loadAssistantNumber()]);
  const children = (kids ?? []) as Child[];
  if (!children.length) {
    return (
      <div className="surface rounded-xl p-6 text-center">
        <p className="font-medium text-ink">No children found for this number.</p>
        <p className="mt-1 text-sm text-muted-foreground">Ask your child&apos;s school whether it uses the parent portal, and to check the phone number they have for you.</p>
      </div>
    );
  }

  // One row per child (a parent may be linked twice, e.g. as mother and emergency contact).
  const unique = [...new Map(children.map((c) => [c.student_id, c])).values()];
  const withDays = await Promise.all(unique.map(async (c) => {
    const today = localDate(new Date(), c.timezone);
    const from = new Date(`${today}T12:00:00Z`);
    from.setUTCDate(from.getUTCDate() - 29);
    const { data } = await supabase.rpc("parent_attendance", { p_student: c.student_id, p_from: from.toISOString().slice(0, 10), p_to: today });
    return { child: c, today, days: (data ?? []) as Day[] };
  }));

  // Photos: the database already confirmed this is the parent's own child; sign just those, briefly.
  const paths = withDays.map((w) => w.child.photo_url).filter((p): p is string => !!p);
  const { data: signed } = paths.length ? await createAdminClient().storage.from(PHOTO_BUCKET).createSignedUrls(paths, 300) : { data: [] };
  const photo = new Map((signed ?? []).filter((s) => s.path && s.signedUrl).map((s) => [s.path!, s.signedUrl]));

  // Pickup people for these children (the database already proved they are this parent's).
  const { pickupKids, pickupPeople } = await pickupFor(unique.map((c) => ({ id: c.student_id, first: c.first_name })));

  const guardianIds = [...new Set(children.map((c) => c.guardian_id))];
  const wallets = await walletData(unique.map((c) => ({ id: c.student_id, first: c.first_name })), guardianIds);
  const updates = await classUpdatesFor(unique.map((c) => c.student_id), guardianIds);
  const consents = await photoConsentsFor(unique.map((c) => c.student_id), guardianIds);
  const quizScores = await quizScoresFor(unique.map((c) => c.student_id));
  // The day timeline for children whose school has class updates (the same switch).
  const timelines = new Map(await Promise.all([...new Set([...updates.keys(), ...consents.keys()])].map(async (id) => {
    const db = createAdminClient();
    const { data: st } = await db.from("students").select("school_id, schools(timezone)").eq("id", id).single();
    const range = await timelineRange(db, st!.school_id as string, (st!.schools as unknown as { timezone: string }).timezone);
    const viewer = unique.find((c) => c.student_id === id)?.guardian_id;
    return [id, await loadTimelines(db, id, range.from, range.today, new Date(), viewer ? { guardianId: viewer } : null)] as const;
  })));
  // Announcements for these children's schools and classes, and the parent's conversations with the school.
  const { data: classOf } = await createAdminClient().from("students").select("id, school_id, class_id").in("id", unique.map((c) => c.student_id));
  const [notices, threads] = await Promise.all([
    announcementsFor(createAdminClient(), (classOf ?? []).map((r) => ({ school_id: r.school_id as string, class_id: (r.class_id as string | null) ?? null }))),
    parentThreads(createAdminClient(), guardianIds),
  ]);
  const unreadThreads = threads.filter(unreadForParent).length;
  const schoolOf = new Map((classOf ?? []).map((r) => [r.id as string, r.school_id as string]));
  const [brand, tabsBy, { data: me }] = await Promise.all([
    siteSchool(),
    Promise.all(unique.map(async (c) => [c.student_id, schoolOf.has(c.student_id) ? await childTabs(createAdminClient(), schoolOf.get(c.student_id)!) : []] as const)).then((e) => new Map(e)),
    createAdminClient().from("guardians").select("name").in("id", guardianIds).not("name", "is", null).limit(1).maybeSingle(),
  ]);
  const one = withDays.length === 1;
  const kidsToday: KidToday[] = withDays.map(({ child, today, days }) => ({
    id: child.student_id, name: `${child.first_name} ${child.last_name}`, className: child.class_name,
    photo: child.photo_url ? photo.get(child.photo_url) ?? null : null, status: days.find((d) => d.date === today)?.status ?? null,
  }));
  const schools = [...new Set(unique.map((c) => c.school_name))];
  const line = one ? todayLine(withDays[0]!.child, withDays[0]!.days.find((d) => d.date === withDays[0]!.today)) : `${unique.length} children · ${inSchoolCount(withDays)} in school right now`;
  const quick: Tile[] = one
    ? evenTiles([...childTiles(unique[0]!.student_id, tabsBy.get(unique[0]!.student_id) ?? []), messagesTile(unreadThreads)])
    : (() => {
      const t: Tile[] = [messagesTile(unreadThreads),
        ...(pickupKids.size ? [{ href: "#pickup-h", label: "Pick-up people", hint: "Who can collect", icon: ShieldCheck, tone: "teal" } as Tile] : []),
        { href: "#alerts-how", label: "Alerts", hint: "How we reach you", icon: Bell, tone: "amber" },
        { href: "#password-h", label: "Signing in", hint: "Your password", icon: KeyRound, tone: "violet" }];
      return t.length % 2 ? t.filter((x) => x.label !== "Signing in") : t;
    })();
  const bank = wallets.size ? (await createAdminClient().from("bank_accounts").select("bank_name, account_last4, account_name")
    .in("guardian_id", guardianIds).eq("status", "active").limit(1).maybeSingle()).data : null;

  return (
    <div className="space-y-6">
      <div>
        <ParentHeader brand={brand} school={schools.length === 1 ? schools[0]! : "Your family"} name={(me?.name as string | undefined) ?? null} line={line} />
        <ChildrenCard kids={kidsToday} />
      </div>
      <section aria-labelledby="quick-h">
        <h2 id="quick-h" className="mb-3 font-heading text-lg font-semibold text-ink">Quick access</h2>
        <TileGrid tiles={quick} cols="grid-cols-2 sm:grid-cols-4" />
      </section>
      {notices.length > 0 && (
        <section className="motion-rise rounded-2xl border border-border bg-card p-5" aria-labelledby="notices-h">
          <h2 id="notices-h" className="flex items-center gap-2 font-semibold text-ink"><Megaphone className="size-4 text-brand" aria-hidden /> From the school</h2>
          <ul className="mt-3 divide-y divide-border">
            {notices.slice(0, 5).map((a, n) => (
              <li key={a.id} className="py-3">
                <details open={n === 0}>
                  <summary className="flex cursor-pointer items-baseline justify-between gap-3">
                    <span className="min-w-0 truncate text-sm font-medium text-ink">{a.title}</span>
                    <span className="shrink-0 text-xs text-muted-foreground">{new Date(a.posted_at).toLocaleDateString("en-NG", { day: "numeric", month: "short", timeZone: "Africa/Lagos" })}</span>
                  </summary>
                  <p className="mt-2 whitespace-pre-line text-sm text-ink">{a.body}</p>
                </details>
              </li>
            ))}
          </ul>
        </section>
      )}
      {withDays.map(({ child, today, days }, i) => {
        const tz = child.timezone;
        const todayRow = days.find((d) => d.date === today);
        const counted = days.filter((d) => d.status !== "pending");
        const rate = attendanceRate({
          school_days: counted.length, present: counted.filter((d) => d.status === "present").length,
          late: counted.filter((d) => d.status === "late").length, excused: counted.filter((d) => d.status === "excused").length,
        });
        const name = `${child.first_name} ${child.last_name}`;
        return (
          <section key={child.student_id} className="motion-rise rounded-2xl border border-border bg-card p-5 sm:p-6" style={{ "--d": `${i * 80}ms` } as React.CSSProperties} aria-labelledby={`c-${child.student_id}`}>
            <div className="flex items-center gap-4">
              <PersonAvatar name={name} src={child.photo_url ? photo.get(child.photo_url) ?? null : null} size="md" />
              <div className="min-w-0">
                <h2 id={`c-${child.student_id}`} className="truncate text-lg font-semibold text-ink">{name}</h2>
                <p className="truncate text-sm text-muted-foreground">{child.class_name ?? "No class"} · {child.school_name}</p>
              </div>
              <Link href={`/parent/child/${child.student_id}`} className="ml-auto inline-flex shrink-0 items-center gap-0.5 text-sm font-medium text-brand hover:underline">View all<span className="sr-only"> for {child.first_name}</span> <ChevronRight className="size-4" aria-hidden /></Link>
            </div>

            {!one && (tabsBy.get(child.student_id)?.length ?? 0) > 2 && (
              <div className="mt-5"><TileGrid compact cols="grid-cols-2 sm:grid-cols-3" tiles={evenTiles(childTiles(child.student_id, tabsBy.get(child.student_id)!))} /></div>
            )}
            {timelines.has(child.student_id) && <DayTimeline days={timelines.get(child.student_id)!} first={child.first_name} />}
            <div className="mt-5 rounded-xl bg-muted/50 p-4">
              <p className="text-sm text-muted-foreground">Today</p>
              <div className="mt-1 flex flex-wrap items-center gap-3">
                {todayRow ? <AttendancePill status={todayRow.status} /> : <span className="text-sm text-muted-foreground">No school today</span>}
                {todayRow?.sign_in_at && <span className="text-sm text-ink">In at <strong className="tabular-nums">{friendlyTime(todayRow.sign_in_at, tz)}</strong></span>}
                {todayRow?.sign_out_at && <span className="text-sm text-ink">{todayRow.early_release ? "Left early" : "Out"} at <strong className="tabular-nums">{friendlyTime(todayRow.sign_out_at, tz)}</strong></span>}
                {todayRow?.excused_reason && <span className="text-sm text-muted-foreground">Excused: {todayRow.excused_reason}</span>}
              </div>
            </div>

            <div className="mt-5 grid grid-cols-2 gap-4">
              <div>
                <p className="text-sm text-muted-foreground">Last 30 days</p>
                <p className="mt-1 font-heading text-2xl font-semibold tabular-nums text-ink">{formatRate(rate)}</p>
                <p className="text-xs text-muted-foreground">{counted.filter((d) => d.status === "absent").length} absent · {counted.filter((d) => d.status === "late").length} late</p>
              </div>
              <div>
                <p className="text-sm text-muted-foreground">Recent school days</p>
                <div className="mt-2 flex flex-wrap gap-1" role="img" aria-label={`Last ${Math.min(days.length, 20)} school days`}>
                  {days.slice(0, 20).reverse().map((d) => (
                    <span key={d.date} title={`${d.date}: ${d.status}`} className={cn("size-3.5 rounded-[3px]", DOT[d.status])} />
                  ))}
                </div>
              </div>
            </div>

            <ul className="mt-5 divide-y divide-border text-sm">
              {days.filter((d) => d.status !== "pending").slice(0, 7).map((d) => (
                <li key={d.date} className="flex items-center justify-between gap-3 py-2">
                  <span className="text-ink">{new Date(`${d.date}T12:00:00Z`).toLocaleDateString("en-NG", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })}</span>
                  <span className="flex items-center gap-3 text-xs tabular-nums text-muted-foreground">
                    {d.sign_in_at && <span>{friendlyTime(d.sign_in_at, tz)}{d.sign_out_at ? ` – ${friendlyTime(d.sign_out_at, tz)}` : ""}</span>}
                    <AttendancePill status={d.status} />
                  </span>
                </li>
              ))}
            </ul>
            {consents.has(child.student_id) && <PhotoConsent studentId={child.student_id} first={child.first_name} current={consents.get(child.student_id)!} />}
            {updates.has(child.student_id) && <ClassUpdateChoice studentId={child.student_id} first={child.first_name} current={updates.get(child.student_id)!} />}
            {quizScores.has(child.student_id) && (
              <div className="mt-5">
                <p className="text-sm text-muted-foreground">Quiz scores, last 2 weeks</p>
                {quizScores.get(child.student_id)!.length === 0 ? <p className="mt-1 text-sm text-muted-foreground">No quizzes taken yet.</p> : (
                  <ul className="mt-1 divide-y divide-border text-sm">
                    {quizScores.get(child.student_id)!.map((q, n) => (
                      <li key={n} className="flex items-center justify-between gap-3 py-2">
                        <span className="min-w-0 truncate text-ink">{q.subject}{q.topic ? ` · ${q.topic}` : ""}</span>
                        <span className="shrink-0 tabular-nums text-muted-foreground">
                          {new Date(q.at).toLocaleDateString("en-NG", { day: "numeric", month: "short", timeZone: tz })} · <strong className="text-ink">{q.score}/{q.total}</strong>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {wallets.get(child.student_id) && <WalletCard w={wallets.get(child.student_id)!} />}
          </section>
        );
      })}

      {wallets.size > 0 && (
        <section className="motion-rise rounded-2xl border border-border bg-card p-5" aria-labelledby="bank-h">
          <h2 id="bank-h" className="mb-3 font-semibold text-ink">Bank account for withdrawals</h2>
          <ParentBank banks={BANKS.map(({ code, name }) => ({ code, name }))} current={bank ? { bank: bank.bank_name as string, last4: bank.account_last4 as string, name: bank.account_name as string } : null} />
        </section>
      )}

      {pickupKids.size > 0 && <ParentPickup people={[...pickupPeople.values()]} kids={unique.filter((c) => pickupKids.has(c.student_id)).map((c) => ({ id: c.student_id, name: c.first_name }))} />}

      <section className="motion-rise rounded-2xl border border-border bg-card p-5" aria-labelledby="alerts-how">
        <h2 id="alerts-how" className="font-semibold text-ink">How should the school reach you?</h2>
        <p className="mb-3 mt-1 text-sm text-muted-foreground">Arrival, departure, late and absence alerts.</p>
        <ChannelChoice current={unique[0]!.channel} />
      </section>

      <section className="motion-rise rounded-2xl border border-border bg-card p-5" aria-labelledby="password-h">
        <h2 id="password-h" className="mb-3 font-semibold text-ink">Signing in</h2>
        <ParentPassword hasPassword={!!auth.user.user_metadata?.password_set} />
      </section>

      {assistant && (
        <section className="motion-rise rounded-2xl border border-border bg-card p-5" aria-labelledby="assistant-h">
          <h2 id="assistant-h" className="mb-3 font-semibold text-ink">TapIn on WhatsApp</h2>
          <AssistantCard digits={assistant} />
        </section>
      )}
    </div>
  );
}

/** The line under the greeting for a one-child family: where the child is right now. */
function todayLine(c: Child, d: Day | undefined) {
  if (!d) return "No school today.";
  if (d.sign_out_at) return `${c.first_name} ${d.early_release ? "left early" : "went home"} at ${friendlyTime(d.sign_out_at, c.timezone)}.`;
  if (d.sign_in_at && (d.status === "present" || d.status === "late")) return `${c.first_name} arrived at ${friendlyTime(d.sign_in_at, c.timezone)}${d.status === "late" ? ", a little late" : ""}.`;
  if (d.status === "absent") return `${c.first_name} is marked absent today.`;
  if (d.status === "excused") return `${c.first_name} is excused today.`;
  return `${c.first_name} hasn't arrived yet today.`;
}

function inSchoolCount(rows: { today: string; days: Day[] }[]) {
  return rows.filter(({ today, days }) => { const d = days.find((x) => x.date === today); return !!d?.sign_in_at && !d.sign_out_at; }).length;
}

/** Photo consent for each child whose school has Moments: this parent's own answer (null: not answered). */
/** Quiz scores for children whose school shows them to parents (the database already proved these are the parent's). */
async function quizScoresFor(studentIds: string[]) {
  const db = createAdminClient();
  const { data } = await db.from("students").select("id, school_id").in("id", studentIds);
  const bySchool = new Map<string, string[]>();
  for (const s of data ?? []) bySchool.set(s.school_id as string, [...(bySchool.get(s.school_id as string) ?? []), s.id as string]);
  const out = new Map<string, { subject: string; topic: string | null; score: number; total: number; at: string }[]>();
  for (const [school, ids] of bySchool) for (const [k, v] of await parentQuizScores(db, school, ids)) out.set(k, v);
  return out;
}

async function photoConsentsFor(studentIds: string[], guardianIds: string[]) {
  const db = createAdminClient();
  const { data: rows } = await db.from("students").select("id, school_id").in("id", studentIds);
  const on = new Set<string>();
  for (const sc of new Set((rows ?? []).map((r) => r.school_id as string))) if (await schoolHas(db, sc, "moments")) on.add(sc);
  const { data: answers } = await db.from("media_consents").select("student_id, answer").in("guardian_id", guardianIds).in("student_id", studentIds);
  const mine = new Map((answers ?? []).map((a) => [a.student_id as string, a.answer as "yes" | "no"]));
  return new Map((rows ?? []).filter((r) => on.has(r.school_id as string)).map((r) => [r.id as string, mine.get(r.id as string) ?? null] as const));
}

/** Lesson-update choices for each child whose school sends class updates (children proven by parent_children). */
async function classUpdatesFor(studentIds: string[], guardianIds: string[]) {
  const db = createAdminClient();
  const { data: rows } = await db.from("students").select("id, school_id").in("id", studentIds);
  const on = new Set<string>();
  for (const sc of new Set((rows ?? []).map((r) => r.school_id as string))) {
    if ((await schoolHas(db, sc, "class_updates")) && (await schoolHas(db, sc, "class_mode"))) on.add(sc);
  }
  const modes = await classUpdateModes(db, guardianIds);
  return new Map((rows ?? []).filter((r) => on.has(r.school_id as string)).map((r) => [r.id as string, modes.get(r.id as string) ?? "off"] as const));
}

/** The school's name and colours on its own address, TapIn's otherwise (a parent may have children at two schools). */
async function PortalMark() {
  const brand = await siteSchool();
  return brand ? <><BrandStyle brand={brand} /><SchoolWordmark brand={brand} className="pr-3" /></> : <Wordmark className="text-sm" markClassName="size-8" />;
}

export default function ParentPage() {
  return (
    <div className="min-h-dvh bg-background">
      <header className="border-b border-border bg-card">
        <div className="mx-auto flex max-w-2xl items-center justify-between px-4 py-3">
          <Suspense fallback={<span className="h-8" />}><PortalMark /></Suspense>
          <form action={parentSignOut}>
            <button type="submit" className="flex shrink-0 items-center gap-1.5 text-sm text-muted-foreground hover:text-ink"><LogOut className="size-4" aria-hidden /> Sign out</button>
          </form>
        </div>
      </header>
      <main id="main" className="mx-auto max-w-2xl px-4 py-6">
        <Suspense fallback={<div className="space-y-4" aria-busy="true"><Skeleton className="h-64 w-full rounded-2xl" /><Skeleton className="h-40 w-full rounded-2xl" /></div>}>
          <Portal />
        </Suspense>
        <div className="mt-10 flex justify-center"><PoweredBy /></div>
      </main>
    </div>
  );
}
