import { schoolTeam } from "@/lib/team";
import { inviteTemplateReady, linkStates, type LinkState } from "@/lib/invite-send";
import { NewTeamLinkDialog, SendLinksDialog } from "./team-links";
import { roleLabel, isAdminRole, mayManageRole } from "@/lib/auth/roles";
import type { Metadata } from "next";
import { smsEnabled } from "@/lib/termii";
import { CalendarOff, Trash2 } from "lucide-react";
import { requireSchoolArea } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { localDate } from "@/lib/time";
import { PageHeader } from "@/components/dashboard/page-header";
import { StatusPill } from "@/components/dashboard/status-pill";
import { ConfirmAction } from "@/components/forms/confirm-action";
import { Button } from "@/components/ui/button";
import { TeamForm } from "./team-form";
import { TeamMemberActions } from "./team-member";
import { BriefingForm, ChurchAlertsForm, ChurchDeskForm, HandoverForm, HolidayForm, PhotoSnapForm, RetentionForm, SchoolDayForm, StaffBreaksForm, StaffSecurityForm, WalletSettingsForm } from "./school-forms";
import { briefingSettings } from "@/lib/briefing-server";
import { createAdminClient } from "@/lib/supabase/admin";
import { schoolHas } from "@/lib/plans";
import { photoSettings } from "@/lib/tap-photos-server";
import { topupLimits, spendingDefaults } from "@/lib/topups-server";
import { LogoUpload } from "./logo";
import { PortalSection } from "./portal-section";
import { ParentLinksForm } from "./family-settings";
import { familyTemplateReady } from "@/lib/family-invites";
import { signPhotos } from "@/lib/photos";
import { monthLabel, naira } from "@/lib/billing";
import Link from "next/link";
import { removeHoliday } from "./school-actions";
import { SafetyPeopleForm } from "./safety-form";
import { MomentsSettingsForm } from "./moments-settings";
import { breakSettings } from "@/lib/staff-breaks-server";
import { churchAlertSettings } from "@/lib/church-alerts-server";
import { SITE_URL } from "@/lib/site";
import { FollowupForm, HallScreen } from "./church-forms";
import { momentsSettings } from "@/lib/moments-server";
import { safetyPeople } from "@/lib/safety-server";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage() {
  const user = await requireSchoolArea("settings");
  const supabase = await createClient();
  const { data: school } = await supabase
    .from("schools").select("name, timezone, resumption_time, absence_cutoff_time, closing_time, sms_sender_name, retention_months, logo_url, handover_enabled, late_pickup_minutes, staff_pin_required, staff_photo, staff_alerts, staff_from, staff_until").eq("id", user.schoolId).single();
  if (!school) throw new Error("School not found.");
  const today = localDate(new Date(), school.timezone);
  const [team, { data: holidays }, { data: invoices }, { data: staffList }, { data: mySub }, { data: pins }] = await Promise.all([
    schoolTeam(createAdminClient(), user.schoolId),
    supabase.from("school_calendar").select("date, note").eq("is_holiday", true).gte("date", today).order("date").limit(60),
    supabase.from("invoices").select("id, number, period, total, status").order("period", { ascending: false }).limit(12),
    supabase.from("staff").select("id, name").eq("status", "active").order("name"),
    supabase.rpc("my_subscription"), // plan name, renewal date and status only: never a price
    supabase.rpc("staff_pin_status"), // who has a PIN: never the PIN
  ]);
  // Who has signed in, and whose personal link is waiting or out of date.
  const links = await linkStates(createAdminClient(), user.schoolId, team.map((m) => m.id));
  const notIn = new Set(team.filter((m) => links.get(m.id)?.state !== "active" && mayManageRole(user.role, m.role)).map((m) => m.id)).size;
  const photosOn = await schoolHas(createAdminClient(), user.schoolId, "photo_snap");
  const portalOn = await schoolHas(createAdminClient(), user.schoolId, "portal_link");
  // The parent link switch (null before the sign-in update is on the database).
  const autoRow = await createAdminClient().from("schools").select("parent_links_auto").eq("id", user.schoolId).maybeSingle();
  const parentLinks = autoRow.error ? null : { on: !!autoRow.data?.parent_links_auto };
  const photos = photosOn ? await photoSettings(createAdminClient(), user.schoolId) : null;
  const walletLimits = (await schoolHas(createAdminClient(), user.schoolId, "wallet")) ? await topupLimits(createAdminClient(), user.schoolId) : null;
  const spending = walletLimits ? await spendingDefaults(createAdminClient(), user.schoolId) : null;
  const briefing = (await schoolHas(createAdminClient(), user.schoolId, "briefing")) ? await briefingSettings(createAdminClient(), user.schoolId) : null;
  const { data: lessonSet } = briefing ? await createAdminClient().from("lesson_settings").select("director_phone").eq("school_id", user.schoolId).maybeSingle() : { data: null };
  const safetyOn = isAdminRole(user.role) && (await schoolHas(createAdminClient(), user.schoolId, "child_safety"));
  const safety = safetyOn ? await (async () => {
    const db = createAdminClient();
    const [people, { data: s }] = await Promise.all([safetyPeople(db, user.schoolId), db.from("safety_settings").select("open_within_minutes, incident_affected_template, incident_involved_template, wellbeing_enabled, wellbeing_min_signs, wellbeing_drop_percent, wellbeing_note").eq("school_id", user.schoolId).maybeSingle()]);
    return {
      logins: [...new Map(team.map((m) => [m.id, { id: m.id, name: m.name, role: m.role as string }])).values()],
      principal: people.find((p) => p.role === "principal") ?? null,
      leads: people.filter((p) => p.role === "lead"),
      openWithin: (s?.open_within_minutes as number | undefined) ?? 30,
      wellbeing: {
        enabled: (s?.wellbeing_enabled as boolean | undefined) ?? true, minSigns: (s?.wellbeing_min_signs as number | undefined) ?? 2,
        dropPercent: (s?.wellbeing_drop_percent as number | undefined) ?? 50, note: (s?.wellbeing_note as string | undefined) ?? "{first_name}'s pattern has changed this week. Worth a check-in.",
      },
      affectedTemplate: (s?.incident_affected_template as string | undefined) ?? "There was an incident involving {first_name} at school today. Please contact the school office, or reply CALL and we'll ring you.",
      involvedTemplate: (s?.incident_involved_template as string | undefined) ?? "We'd like to talk with you about something that happened at school today involving {first_name}. Please contact the school office, or reply CALL and we'll ring you.",
    };
  })() : null;
  const moments = isAdminRole(user.role) && (await schoolHas(createAdminClient(), user.schoolId, "moments")) ? await momentsSettings(createAdminClient(), user.schoolId) : null;
  const desk = user.schoolKind === "church" && (await schoolHas(createAdminClient(), user.schoolId, "wristband_print"))
    ? { parentTag: (await supabase.from("church_desk_settings").select("parent_tag").eq("school_id", user.schoolId).maybeSingle()).data?.parent_tag === true } : null;
  const afterService = user.schoolKind === "church" && (await schoolHas(createAdminClient(), user.schoolId, "church_checkin"))
    ? { values: await churchAlertSettings(createAdminClient(), user.schoolId), reports: await schoolHas(createAdminClient(), user.schoolId, "church_reports") } : null;
  const followup = afterService && (await schoolHas(createAdminClient(), user.schoolId, "first_timer_followup")) ? afterService.values : null;
  const hall = afterService && (await schoolHas(createAdminClient(), user.schoolId, "hall_screen"))
    ? { code: ((await supabase.from("church_hall_settings").select("code").eq("school_id", user.schoolId).maybeSingle()).data?.code as string | undefined) ?? null } : null;
  const breaks = user.schoolKind === "organisation" && (await schoolHas(createAdminClient(), user.schoolId, "staff_breaks")) ? await breakSettings(createAdminClient(), user.schoolId) : null;
  const withPin = new Set(((pins ?? []) as { staff_id: string }[]).map((p) => p.staff_id));
  const staffWithoutPin = (staffList ?? []).filter((s) => !withPin.has(s.id)).length;
  const plan = ((mySub ?? []) as { plan_name: string; renews_on: string; status: string }[])[0] ?? null;
  const logo = school.logo_url ? (await signPhotos(supabase, [school.logo_url])).get(school.logo_url) ?? null : null;
  const fmt = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-NG", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

  const org = user.schoolKind !== "school";
  return (
    <>
      <PageHeader title="Settings" description={school.name} />
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <section className="surface rounded-xl p-6 shadow-sm" aria-labelledby="day">
          <h2 id="day" className="text-lg font-semibold text-ink">{org ? "Working day" : "School day"}</h2>
          <p className="mb-4 mt-1 text-sm text-muted-foreground">{org ? "Used to mark staff late, or leaving early." : "Used for late arrivals, sign-out and absence alerts."}</p>
          <div className="mb-6"><LogoUpload schoolId={user.schoolId} logoUrl={logo} /></div>
          <SchoolDayForm school={school} smsOn={smsEnabled()} />
        </section>

        {user.schoolKind !== "church" && <section className="surface rounded-xl p-6 shadow-sm" aria-labelledby="calendar">
          <h2 id="calendar" className="text-lg font-semibold text-ink">{org ? "Calendar" : "School calendar"}</h2>
          <p className="mb-4 mt-1 text-sm text-muted-foreground">Holidays and breaks: no absence alerts, and nobody is counted absent. Weekends are skipped automatically.</p>
          <HolidayForm />
          <h3 className="mb-2 mt-6 text-sm font-semibold text-ink">Upcoming holidays</h3>
          {(holidays ?? []).length === 0 ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground"><CalendarOff className="size-4" aria-hidden /> None added yet.</p>
          ) : (
            <ul className="divide-y divide-border rounded-xl border border-border text-sm">
              {(holidays ?? []).map((h) => (
                <li key={h.date} className="flex items-center justify-between gap-3 px-4 py-2">
                  <span><span className="font-medium tabular-nums text-ink">{fmt(h.date)}</span>{h.note && <span className="text-muted-foreground"> · {h.note}</span>}</span>
                  <ConfirmAction action={removeHoliday} fields={{ date: h.date }} title="Remove this holiday?" description={`${fmt(h.date)} becomes a normal school day again.`}
                    confirmLabel="Remove" trigger={<Button variant="ghost" size="sm" aria-label={`Remove ${fmt(h.date)}`}><Trash2 className="size-4" /></Button>} />
                </li>
              ))}
            </ul>
          )}
        </section>}

        {desk && <section className="surface rounded-xl p-6 shadow-sm" aria-labelledby="church-desk">
          <h2 id="church-desk" className="text-lg font-semibold text-ink">Children&apos;s check-in desk</h2>
          <p className="mb-4 mt-1 text-sm text-muted-foreground">Each child gets a wristband. Set up the printer on the tablet itself: Printer and settings.</p>
          <ChurchDeskForm parentTag={desk.parentTag} />
        </section>}

        {afterService && <section className="surface rounded-xl p-6 shadow-sm" aria-labelledby="after-service">
          <h2 id="after-service" className="text-lg font-semibold text-ink">After a service</h2>
          <p className="mb-4 mt-1 text-sm text-muted-foreground">{afterService.reports ? "Who hears about a child still waiting, and who gets the day's numbers. The summary has counts only, never children's names." : "Who hears about a child still waiting."}</p>
          <ChurchAlertsForm values={afterService.values} reports={afterService.reports} />
        </section>}

        {followup && <section id="follow-up" className="surface scroll-mt-6 rounded-xl p-6 shadow-sm" aria-labelledby="follow-up-h">
          <h2 id="follow-up-h" className="text-lg font-semibold text-ink">First-timer follow-up</h2>
          <p className="mb-4 mt-1 text-sm text-muted-foreground">Sent once on WhatsApp, from 9 am on the Monday after a family&apos;s first visit. Their replies show on Families, First-timers.</p>
          <FollowupForm church={school.name} enabled={followup.followupEnabled} message={followup.followupMessage} />
        </section>}

        {hall && <section className="surface rounded-xl p-6 shadow-sm" aria-labelledby="hall-h">
          <h2 id="hall-h" className="text-lg font-semibold text-ink">Hall screen</h2>
          <p className="mb-4 mt-1 text-sm text-muted-foreground">Open this link in the browser of the computer that runs your projector. When a room leader calls a parent, their pickup code shows there for 5 minutes. It never shows a name.</p>
          <HallScreen link={hall.code ? `${SITE_URL}/hall/${hall.code}` : null} />
        </section>}

        {!org && <section className="surface rounded-xl p-6 shadow-sm xl:col-span-2" aria-labelledby="handover">
          <h2 id="handover" className="text-lg font-semibold text-ink">Parent handover</h2>
          <p className="mb-4 mt-1 text-sm text-muted-foreground">Who brought each child, and who collected them, recorded at the gate. Parents get a message either way.</p>
          <HandoverForm enabled={!!school.handover_enabled} minutes={school.late_pickup_minutes ?? 30} />
        </section>}

        <section className="surface rounded-xl p-6 shadow-sm xl:col-span-2" aria-labelledby="staff-security">
          <h2 id="staff-security" className="text-lg font-semibold text-ink">Staff check-in security</h2>
          <p className="mb-4 mt-1 text-sm text-muted-foreground">Extra checks when staff tap in and out at the kiosk.</p>
          <StaffSecurityForm values={school} staffWithoutPin={staffWithoutPin} />
        </section>

        {breaks && <section className="surface rounded-xl p-6 shadow-sm xl:col-span-2" aria-labelledby="stepping-out">
          <h2 id="stepping-out" className="text-lg font-semibold text-ink">Stepping out</h2>
          <p className="mb-4 mt-1 text-sm text-muted-foreground">When staff tap out, the kiosk asks if they are going home or stepping out. Set how long each reason may take. Someone still out after that, plus the extra minutes, shows as a note on your Alerts page.</p>
          <StaffBreaksForm values={breaks} />
        </section>}

        {!org && photos && (
          <section className="surface rounded-xl p-6 shadow-sm xl:col-span-2" aria-labelledby="tap-photos">
            <h2 id="tap-photos" className="text-lg font-semibold text-ink">Photo at every tap</h2>
            <p className="mb-4 mt-1 text-sm text-muted-foreground">
              The kiosk snaps each child as they tap in and out, and the parent&apos;s WhatsApp alert includes the photo. Only children whose
              parents gave photo consent are snapped; the others get a text alert. Photos are private: only school staff and the child&apos;s
              parents see them. Check each kiosk&apos;s camera angle in its settings (Check camera).
            </p>
            <PhotoSnapForm days={photos.retentionDays} adults={photos.snapAdults} />
            <p className="mt-4 text-sm text-muted-foreground"><Link href="/today/gate" className="font-medium text-brand hover:underline">See today&apos;s gate photos</Link></p>
          </section>
        )}

        {!org && walletLimits && (
          <section className="surface rounded-xl p-6 shadow-sm xl:col-span-2" aria-labelledby="wallet">
            <h2 id="wallet" className="text-lg font-semibold text-ink">Cashless wallet</h2>
            <p className="mb-4 mt-1 text-sm text-muted-foreground">
              Parents top up their child&apos;s wallet on WhatsApp (reply 9) and pay through OPay by card, transfer or USSD. The money is
              added once OPay confirms it, and the parent gets a receipt with the new balance. The daily spend applies unless a
              parent sets their own. When a till loses the internet it can still sell, up to the offline limit per child; the
              money is taken when the till is back online.
            </p>
            <WalletSettingsForm minNaira={walletLimits.minKobo / 100} maxNaira={walletLimits.maxKobo / 100}
              dailyNaira={(spending?.dailyKobo ?? 200_000) / 100} offlineNaira={(spending?.offlineKobo ?? 50_000) / 100}
              refundMinutes={spending?.refundMinutes ?? 60} settlementWeekday={spending?.settlementWeekday ?? 5} />
          </section>
        )}

        {!org && briefing && (
          <section className="surface rounded-xl p-6 shadow-sm xl:col-span-2" aria-labelledby="briefing">
            <h2 id="briefing" className="text-lg font-semibold text-ink">Morning briefing</h2>
            <p className="mb-4 mt-1 text-sm text-muted-foreground">
              One WhatsApp message for the school&apos;s leaders each school day: children and staff in so far, alerts since the last
              school day, fees and tuck-shop money, and anything waiting for you. Counts only, never children&apos;s names.
            </p>
            <BriefingForm values={briefing} director={(lessonSet?.director_phone as string | null) ?? null} />
          </section>
        )}

        {!org && safety && (
          <section className="surface rounded-xl p-6 shadow-sm xl:col-span-2" aria-labelledby="safety">
            <h2 id="safety" className="text-lg font-semibold text-ink">Child safety</h2>
            <p className="mb-4 mt-1 text-sm text-muted-foreground">
              When a child presses &quot;I need to talk&quot;, the safety leads get a WhatsApp at once and the request is on their Safety page. Only the
              leads and the principal can see help requests (other admins can&apos;t), and every view is recorded. Agree this with the people you
              choose, and train them before switching it on.
            </p>
            <SafetyPeopleForm values={{ ...safety, principal: safety.principal ? { userId: safety.principal.userId, phone: safety.principal.phone } : null, leads: safety.leads.map((l) => ({ userId: l.userId, phone: l.phone })) }} />
          </section>
        )}

        {!org && moments && (
          <section className="surface rounded-xl p-6 shadow-sm xl:col-span-2" aria-labelledby="moments">
            <h2 id="moments" className="text-lg font-semibold text-ink">Moments</h2>
            <p className="mb-4 mt-1 text-sm text-muted-foreground">
              Photos teachers share with families. Each family sees only their own child clearly, and only with a parent&apos;s yes in the portal.
              Toilets, changing rooms and the sick bay are never allowed. The unblurred original is deleted after 24 hours.
            </p>
            <MomentsSettingsForm values={moments} />
          </section>
        )}

        {!org && parentLinks && (
          <section className="surface rounded-xl p-6 shadow-sm xl:col-span-2" aria-labelledby="parent-links">
            <h2 id="parent-links" className="text-lg font-semibold text-ink">Parent sign-in links</h2>
            <p className="mb-4 mt-1 max-w-3xl text-sm text-muted-foreground">
              Each parent gets their own link to the parent portal. It works once and lasts 7 days; a WhatsApp code to their number still proves it&apos;s them.
              Two parents of one child each get their own. You can always send a link by hand from a student&apos;s page.
            </p>
            <ParentLinksForm on={parentLinks.on} templateReady={familyTemplateReady("parent_invite")} />
          </section>
        )}

        {!org && portalOn && <PortalSection tz={school.timezone} />}

        {!org && <section className="surface rounded-xl p-6 shadow-sm xl:col-span-2" aria-labelledby="privacy">
          <h2 id="privacy" className="text-lg font-semibold text-ink">Privacy and data</h2>
          <p className="mb-4 mt-1 text-sm text-muted-foreground">
            When a student leaves (status Withdrawn, Graduated or Inactive), everything about them — attendance, card, photo, messages and
            parent details no other child uses — is deleted automatically after this period. Nigeria Data Protection Act 2023.
          </p>
          <RetentionForm months={school.retention_months} />
          <p className="mt-4 text-sm text-muted-foreground">
            <Link href="/privacy" className="font-medium text-brand hover:underline">Privacy notice for parents</Link>
            {" · "}
            <Link href="/help/consent-form" className="font-medium text-brand hover:underline">Printable consent form</Link>
          </p>
        </section>}

        {plan && (
          <section className="surface rounded-xl p-6 shadow-sm xl:col-span-2" aria-labelledby="your-plan">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 id="your-plan" className="text-lg font-semibold text-ink">Your plan</h2>
                <p className="mt-1 text-sm text-muted-foreground"><span className="font-medium text-ink">{plan.plan_name}</span> · renews {fmt(plan.renews_on)}</p>
              </div>
              {plan.status === "overdue" ? <StatusPill tone="red">Renewal overdue</StatusPill>
                : plan.status === "due" ? <StatusPill tone="amber">Renews soon</StatusPill>
                : plan.status === "suspended" ? <StatusPill tone="slate">Suspended</StatusPill>
                : <StatusPill tone="green">Active</StatusPill>}
            </div>
            {(plan.status === "overdue" || plan.status === "suspended") && <p className="mt-3 text-sm text-muted-foreground">Please contact TapIn to renew.</p>}
          </section>
        )}

        {(invoices ?? []).length > 0 && (
          <section className="surface rounded-xl p-6 shadow-sm xl:col-span-2" aria-labelledby="billing">
            <h2 id="billing" className="mb-3 text-lg font-semibold text-ink">Invoices</h2>
            <ul className="divide-y divide-border rounded-xl border border-border text-sm">
              {(invoices ?? []).map((i) => (
                <li key={i.id}>
                  <Link href={`/invoices/${i.id}`} className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-muted/40">
                    <span><span className="font-medium tabular-nums text-ink">{i.number}</span> <span className="text-muted-foreground">· {monthLabel(i.period)}</span></span>
                    <span className="flex items-center gap-3"><span className="tabular-nums">{naira(Number(i.total))}</span>
                      <StatusPill tone={i.status === "paid" ? "green" : i.status === "void" ? "slate" : "amber"}>{i.status === "paid" ? "Paid" : i.status === "void" ? "Void" : "Due"}</StatusPill></span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}

        <section className="surface rounded-xl p-6 shadow-sm xl:col-span-2" aria-labelledby="team">
          <h2 id="team" className="text-lg font-semibold text-ink">Team</h2>
          <p className="mt-1 text-sm text-muted-foreground">{user.schoolKind === "church" ? "Logins for your church. Admins see and manage everything. A room leader sees the children in their own rooms: choose their rooms on the Rooms page." : org ? "Dashboard logins for your organisation. Admins see and manage everything." : "Dashboard logins for your school. The Director and school admins see and manage everything; only a Director can add or change a Director. Teachers see attendance for their own classes only. One person can have several roles, here or at another school."}</p>
          {notIn > 0 && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl bg-muted/50 px-4 py-3 text-sm">
              <p className="text-muted-foreground">{notIn === 1 ? "1 person hasn't" : `${notIn} people haven't`} signed in yet.{inviteTemplateReady() ? "" : " Until TapIn can send links by WhatsApp, use New link to get each person's link and send it yourself."}</p>
              {inviteTemplateReady() && <SendLinksDialog count={notIn} />}
            </div>
          )}
          <ul className="mt-4 divide-y divide-border rounded-xl border border-border">
            {team.map((m) => (
              <li key={`${m.id}:${m.role}`} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                <div className="min-w-0">
                  <p className="truncate font-medium text-ink">{m.name}{m.id === user.id && <span className="text-muted-foreground"> (you)</span>}</p>
                  <p className="truncate text-muted-foreground">{m.email}</p>
                </div>
                <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                  <LinkStatus state={links.get(m.id)} tz={school.timezone} />
                  {links.get(m.id)?.state !== "active" && links.get(m.id) && mayManageRole(user.role, m.role) && m.id !== user.id
                    && <NewTeamLinkDialog member={{ key: `${m.id}:${m.role}`, name: m.name }} phone={links.get(m.id)?.phone ?? null} />}
                  <StatusPill tone={isAdminRole(m.role) ? "teal" : "slate"} dot={false}>{roleLabel(m.role, user.schoolKind, m.title)}</StatusPill>
                  <TeamMemberActions member={m} actor={user.role} isSelf={m.id === user.id} staff={staffList ?? []} kind={user.schoolKind ?? "school"} />
                </div>
              </li>
            ))}
          </ul>
          <h3 className="mb-3 mt-6 font-semibold text-ink">Add a login</h3>
          <TeamForm kind={user.schoolKind ?? "school"} actor={user.role} />
        </section>
      </div>
    </>
  );
}

/** Signed in (and when), link waiting, or link out of date. */
function LinkStatus({ state, tz }: { state: LinkState | undefined; tz: string }) {
  if (!state) return null;
  const day = (iso: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: tz }).format(new Date(iso));
  if (state.state === "active") return state.lastSignIn ? <span className="text-xs text-muted-foreground">Last signed in {day(state.lastSignIn)}</span> : null;
  if (state.state === "invited") return <StatusPill tone="amber">Invited{state.expires ? `, link until ${day(state.expires)}` : ""}</StatusPill>;
  if (state.state === "expired") return <StatusPill tone="red">Link expired</StatusPill>;
  return <StatusPill tone="slate">Not signed in yet</StatusPill>;
}
